import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  ensureUpgradeState,
  inspectUpgradeState,
  restoreSnapshot,
  STATE_BACKUP_SCHEMA,
  STATE_CURRENT_SCHEMA,
  verifySnapshot,
} from '../src/dsh-upgrade-state.mjs';
import { ShellError } from '../src/errors.mjs';

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'heluo-dsh-upgrade-state-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeStorageDoc(dshHome, unit, version, extra = {}) {
  const storagesDir = join(dshHome, 'storages');
  mkdirSync(storagesDir, { recursive: true });
  const content = `${JSON.stringify({
    unit: { name: unit, version },
    records: { sample: `${unit}-v${version}`, ...extra },
  }, null, 2)}\n`;
  const filePath = join(storagesDir, `${unit}.json`);
  writeFileSync(filePath, content, 'utf8');
  return { filePath, content };
}

test('no state files or already v3 state files return no-op without creating snapshot directory', (t) => {
  const dshHome = makeTempDir(t);
  const absent = ensureUpgradeState({ dshHome, targetDshVersion: '0.4.0-rc.2', appVersion: '0.4.0' });
  assert.equal(absent.status, 'no-op');
  assert.equal(absent.snapshotDir, null);
  assert.equal(existsSync(join(dshHome, 'enterprise-archives')), false);

  writeStorageDoc(dshHome, 'workspace', 3);
  writeStorageDoc(dshHome, 'schedule', 3);
  const alreadyV3 = ensureUpgradeState({ dshHome, targetDshVersion: '0.4.0-rc.2', appVersion: '0.4.0' });
  assert.equal(alreadyV3.status, 'no-op');
  assert.equal(alreadyV3.snapshotDir, null);
  assert.deepEqual(alreadyV3.stateVersions, { workspace: 3, schedule: 3 });
  assert.equal(existsSync(join(dshHome, 'enterprise-archives')), false);
});

test('v2 state creates verified snapshot with strict modes and reuses idempotently on repeat calls', (t) => {
  const dshHome = makeTempDir(t);
  const ws = writeStorageDoc(dshHome, 'workspace', 2, { id: 'ws-1' });
  const sc = writeStorageDoc(dshHome, 'schedule', 2, { id: 'job-1' });

  const fixedNow = () => new Date('2026-12-30T08:00:00.123Z');
  const created = ensureUpgradeState({
    dshHome,
    targetDshVersion: '0.4.0-rc.2',
    appVersion: '0.4.0',
    now: fixedNow,
  });

  assert.equal(created.status, 'created');
  assert.ok(created.snapshotDir.includes('snap-20261230T080000123Z-'));
  assert.equal(created.manifest.schema, STATE_BACKUP_SCHEMA);
  assert.equal(created.manifest.source.profile, 'heluo-desktop');
  assert.equal(created.manifest.source.appVersion, '0.4.0');
  assert.deepEqual(created.manifest.source.stateVersions, { workspace: 2, schedule: 2 });
  assert.equal(created.manifest.target.dshVersion, '0.4.0-rc.2');

  const verified = verifySnapshot(created.snapshotDir, { expectedTargetDshVersion: '0.4.0-rc.2' });
  assert.equal(verified.manifest.sourceDigest, created.manifest.sourceDigest);
  assert.equal(readFileSync(join(created.snapshotDir, 'storages', 'workspace.json'), 'utf8'), ws.content);
  assert.equal(readFileSync(join(created.snapshotDir, 'storages', 'schedule.json'), 'utf8'), sc.content);

  if (process.platform !== 'win32') {
    const stateRoot = join(dshHome, 'enterprise-archives', 'dsh-state');
    assert.equal(lstatSync(stateRoot).mode & 0o777, 0o700);
    assert.equal(lstatSync(created.snapshotDir).mode & 0o777, 0o700);
    assert.equal(lstatSync(join(created.snapshotDir, 'manifest.json')).mode & 0o777, 0o600);
    assert.equal(lstatSync(join(created.snapshotDir, 'storages', 'workspace.json')).mode & 0o777, 0o600);
  }

  const pointer = JSON.parse(readFileSync(join(dshHome, 'enterprise-archives', 'dsh-state', 'current.json'), 'utf8'));
  assert.equal(pointer.schema, STATE_CURRENT_SCHEMA);
  assert.equal(pointer.snapshotDir, created.snapshotDir);
  assert.equal(pointer.targetDshVersion, '0.4.0-rc.2');

  // Repeat invocation with identical state reuses existing snapshot without copying again.
  const reused = ensureUpgradeState({
    dshHome,
    targetDshVersion: '0.4.0-rc.2',
    appVersion: '0.4.0',
    now: () => new Date('2026-12-30T09:00:00.000Z'),
  });
  assert.equal(reused.status, 'reused');
  assert.equal(reused.snapshotDir, created.snapshotDir);
  const entries = readdirSync(join(dshHome, 'enterprise-archives', 'dsh-state')).filter((name) => name.startsWith('snap-'));
  assert.equal(entries.length, 1);

  // Lazy schedule migration (`workspace` migrated to v3 on startup while `schedule` remains v2
  // until mutated) must reuse the pure pre-0.4 snapshot across repeated launches rather than
  // overwriting `current.json` or pruning the v2 backup with mixed `{ workspace: 3, schedule: 2 }` snapshots.
  for (let launch = 1; launch <= 4; launch += 1) {
    writeStorageDoc(dshHome, 'workspace', 3, { id: 'ws-1', launch });
    const mixedReuse = ensureUpgradeState({
      dshHome,
      targetDshVersion: '0.4.0-rc.2',
      appVersion: '0.4.0',
      now: () => new Date(Date.UTC(2026, 11, 30, 10, launch, 0)),
    });
    assert.equal(mixedReuse.status, 'reused');
    assert.equal(mixedReuse.snapshotDir, created.snapshotDir);
  }
  const entriesAfterMixedLaunches = readdirSync(join(dshHome, 'enterprise-archives', 'dsh-state')).filter((name) => name.startsWith('snap-'));
  assert.equal(entriesAfterMixedLaunches.length, 1);
  assert.deepEqual(
    JSON.parse(readFileSync(join(created.snapshotDir, 'manifest.json'), 'utf8')).source.stateVersions,
    { workspace: 2, schedule: 2 },
  );
});

test('malformed JSON, wrong unit.name, non-integer version, and symbolic links fail closed without writing', (t) => {
  for (const [label, setup] of [
    ['malformed-json', (home) => {
      mkdirSync(join(home, 'storages'), { recursive: true });
      writeFileSync(join(home, 'storages', 'workspace.json'), '{bad json');
    }],
    ['wrong-unit-name', (home) => {
      mkdirSync(join(home, 'storages'), { recursive: true });
      writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({ unit: { name: 'schedule', version: 2 } }));
    }],
    ['non-integer-version', (home) => {
      mkdirSync(join(home, 'storages'), { recursive: true });
      writeFileSync(join(home, 'storages', 'schedule.json'), JSON.stringify({ unit: { name: 'schedule', version: '2' } }));
    }],
    ['symlink-file', (home) => {
      if (process.platform === 'win32') return 'skip';
      mkdirSync(join(home, 'storages'), { recursive: true });
      const external = join(home, 'external-workspace.json');
      writeFileSync(external, JSON.stringify({ unit: { name: 'workspace', version: 2 } }));
      symlinkSync(external, join(home, 'storages', 'workspace.json'));
      return 'ok';
    }],
    ['symlink-storages-dir', (home) => {
      if (process.platform === 'win32') return 'skip';
      const externalDir = join(home, 'external-storages');
      mkdirSync(externalDir, { recursive: true });
      writeFileSync(join(externalDir, 'workspace.json'), JSON.stringify({ unit: { name: 'workspace', version: 2 } }));
      symlinkSync(externalDir, join(home, 'storages'), 'dir');
      return 'ok';
    }],
  ]) {
    const home = makeTempDir(t);
    if (setup(home) === 'skip') continue;
    assert.throws(
      () => ensureUpgradeState({ dshHome: home, targetDshVersion: '0.4.0-rc.2' }),
      (error) => error instanceof ShellError && error.code === 'UPGRADE_STATE_UNREADABLE',
      label,
    );
    assert.equal(existsSync(join(home, 'enterprise-archives')), false, `${label} must not write snapshot dir`);
  }
});

test('statfs disk space guard requires 2 * presentBytes + 1 MiB and leaves no partial files', (t) => {
  const dshHome = makeTempDir(t);
  writeStorageDoc(dshHome, 'workspace', 2, { payload: 'x'.repeat(2048) });
  const inspected = inspectUpgradeState(dshHome);
  const minimumBytes = 2 * inspected.presentBytes + 1024 * 1024;

  assert.throws(
    () => ensureUpgradeState({
      dshHome,
      targetDshVersion: '0.4.0-rc.2',
      statfs: () => ({ bsize: 1, bavail: minimumBytes - 1 }),
    }),
    (error) => error instanceof ShellError && error.code === 'UPGRADE_STATE_SNAPSHOT_NO_SPACE',
  );
  const stateRoot = join(dshHome, 'enterprise-archives', 'dsh-state');
  assert.deepEqual(readdirSync(stateRoot), []);

  const ok = ensureUpgradeState({
    dshHome,
    targetDshVersion: '0.4.0-rc.2',
    statfs: () => ({ bsize: 1, bavail: minimumBytes }),
  });
  assert.equal(ok.status, 'created');
});

test('mid-write failure cleans temporary files, preserves previous snapshot and current.json pointer', (t) => {
  const dshHome = makeTempDir(t);
  writeStorageDoc(dshHome, 'workspace', 2, { rev: 1 });
  const first = ensureUpgradeState({
    dshHome,
    targetDshVersion: '0.4.0-rc.2',
    now: () => new Date('2026-12-30T08:00:00.000Z'),
  });
  const stateRoot = join(dshHome, 'enterprise-archives', 'dsh-state');
  const originalPointer = readFileSync(join(stateRoot, 'current.json'), 'utf8');

  // Mutate source v2 state so a new snapshot must be created, then fail at each stage.
  writeStorageDoc(dshHome, 'workspace', 2, { rev: 2 });
  for (const step of ['after-files', 'before-publish', 'before-pointer']) {
    assert.throws(
      () => ensureUpgradeState({
        dshHome,
        targetDshVersion: '0.4.0-rc.2',
        now: () => new Date('2026-12-30T08:05:00.000Z'),
        onWriteStep: (currentStep) => {
          if (currentStep === step) throw Object.assign(new Error(`injected-${step}`), { code: 'EIO' });
        },
      }),
      (error) => error instanceof ShellError && error.code === 'UPGRADE_STATE_SNAPSHOT_WRITE_FAILED',
      step,
    );
    assert.equal(readFileSync(join(stateRoot, 'current.json'), 'utf8'), originalPointer, `${step} must not advance current.json`);
    const remaining = readdirSync(stateRoot).sort();
    assert.deepEqual(remaining, [
      'current.json',
      first.snapshotDir.slice(stateRoot.length + 1),
    ].sort(), `${step} must clean temporary directories`);
    assert.doesNotThrow(() => verifySnapshot(first.snapshotDir, { expectedTargetDshVersion: '0.4.0-rc.2' }));
  }
});

test('retention keeps at most 3 valid snapshots, never deletes current pointer target or unknown directories', (t) => {
  const dshHome = makeTempDir(t);
  const stateRoot = join(dshHome, 'enterprise-archives', 'dsh-state');
  mkdirSync(join(stateRoot, 'unknown-operator-note'), { recursive: true });
  writeFileSync(join(stateRoot, 'unknown-operator-note', 'readme.txt'), 'keep me');
  mkdirSync(join(stateRoot, 'snap-unmanaged-custom'), { recursive: true });
  writeFileSync(join(stateRoot, 'snap-unmanaged-custom', 'manifest.json'), JSON.stringify({ schema: 'custom/1' }));

  const createdDirs = [];
  for (let i = 1; i <= 5; i += 1) {
    writeStorageDoc(dshHome, 'workspace', 2, { seq: i });
    const res = ensureUpgradeState({
      dshHome,
      targetDshVersion: '0.4.0-rc.2',
      now: () => new Date(Date.UTC(2026, 11, 30, 8, i, 0)),
    });
    assert.equal(res.status, 'created');
    createdDirs.push(res.snapshotDir);
  }

  assert.equal(existsSync(createdDirs[0]), false);
  assert.equal(existsSync(createdDirs[1]), false);
  assert.equal(existsSync(createdDirs[2]), true);
  assert.equal(existsSync(createdDirs[3]), true);
  assert.equal(existsSync(createdDirs[4]), true);
  assert.equal(existsSync(join(stateRoot, 'unknown-operator-note', 'readme.txt')), true);
  assert.equal(existsSync(join(stateRoot, 'snap-unmanaged-custom', 'manifest.json')), true);
});

test('restoreSnapshot verifies digest, moves v3 active files aside, restores present=true and clears present=false', (t) => {
  const dshHome = makeTempDir(t);
  const v2Workspace = writeStorageDoc(dshHome, 'workspace', 2, { title: 'legacy-ws' });
  // Leave schedule.json absent (present=false) at snapshot time!
  const snap = ensureUpgradeState({
    dshHome,
    targetDshVersion: '0.4.0-rc.2',
    now: () => new Date('2026-12-30T08:10:00.000Z'),
  });
  assert.equal(snap.status, 'created');
  assert.equal(existsSync(join(snap.snapshotDir, 'storages', 'schedule.json')), false);

  // Simulate DSH 0.4 migrating workspace.json to v3 AND creating schedule.json v3.
  const v3Workspace = writeStorageDoc(dshHome, 'workspace', 3, { title: 'migrated-ws' });
  const v3Schedule = writeStorageDoc(dshHome, 'schedule', 3, { rule: 'new-v3-job' });

  const restored = restoreSnapshot({
    dshHome,
    snapshotDir: snap.snapshotDir,
    targetDshVersion: '0.4.0-rc.2',
    now: () => new Date('2026-12-30T08:20:00.000Z'),
  });

  assert.equal(restored.status, 'dsh-state-restored');
  assert.equal(restored.snapshot, snap.snapshotDir);
  assert.deepEqual(restored.restored, ['storages/workspace.json']);
  assert.equal(readFileSync(join(dshHome, 'storages', 'workspace.json'), 'utf8'), v2Workspace.content);
  assert.equal(existsSync(join(dshHome, 'storages', 'schedule.json')), false, 'present=false unit must be removed from active storages');
  assert.equal(readFileSync(join(restored.backup, 'storages', 'workspace.json'), 'utf8'), v3Workspace.content);
  assert.equal(readFileSync(join(restored.backup, 'storages', 'schedule.json'), 'utf8'), v3Schedule.content);
});

test('verifySnapshot and restoreSnapshot reject tampered files, target version mismatch, and path traversal', (t) => {
  const dshHome = makeTempDir(t);
  writeStorageDoc(dshHome, 'workspace', 2, { title: 'ws' });
  writeStorageDoc(dshHome, 'schedule', 2, { title: 'sc' });
  const snap = ensureUpgradeState({ dshHome, targetDshVersion: '0.4.0-rc.2' });

  // Target DSH version mismatch.
  assert.throws(
    () => restoreSnapshot({ dshHome, snapshotDir: snap.snapshotDir, targetDshVersion: '0.4.0-rc.1' }),
    (error) => error instanceof ShellError && error.code === 'UPGRADE_STATE_INVALID_SNAPSHOT',
  );

  // Tamper backed-up file bytes.
  const backedWs = join(snap.snapshotDir, 'storages', 'workspace.json');
  const savedBytes = readFileSync(backedWs);
  writeFileSync(backedWs, `${savedBytes.toString('utf8')} `);
  assert.throws(
    () => verifySnapshot(snap.snapshotDir, { expectedTargetDshVersion: '0.4.0-rc.2' }),
    (error) => error instanceof ShellError && error.code === 'UPGRADE_STATE_INVALID_SNAPSHOT',
  );
  writeFileSync(backedWs, savedBytes);

  // Path traversal in manifest.files[].relativePath.
  const manifestPath = join(snap.snapshotDir, 'manifest.json');
  const savedManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const escaped = structuredClone(savedManifest);
  escaped.files[0].relativePath = '../outside.json';
  writeFileSync(manifestPath, JSON.stringify(escaped));
  assert.throws(
    () => verifySnapshot(snap.snapshotDir),
    (error) => error instanceof ShellError && error.code === 'UPGRADE_STATE_INVALID_SNAPSHOT',
  );

  // Read-only permission tightening helper restoration for cleanup.
  chmodSync(snap.snapshotDir, 0o700);
});

test('inspectUpgradeState and restoreSnapshot follow symlinked DSH_HOME and preserve backupDir on ShellError', (t) => {
  const scratch = makeTempDir(t);
  const realHome = join(scratch, 'real-dsh-home');
  mkdirSync(realHome, { recursive: true });
  writeStorageDoc(realHome, 'workspace', 2, { title: 'ws-v2' });

  // Valid directory symlink for DSH_HOME works end-to-end.
  const dirLink = join(scratch, 'dir-link');
  symlinkSync(realHome, dirLink);
  const inspectedViaLink = inspectUpgradeState(dirLink);
  assert.equal(inspectedViaLink.needsSnapshot, true);
  const snap = ensureUpgradeState({ dshHome: dirLink, targetDshVersion: '0.4.0-rc.2' });
  assert.equal(snap.status, 'created');

  // Dangling symlink and file symlink for DSH_HOME fail closed.
  const danglingLink = join(scratch, 'dangling-link');
  symlinkSync(join(scratch, 'nonexistent-target'), danglingLink);
  assert.throws(
    () => inspectUpgradeState(danglingLink),
    (error) => error instanceof ShellError && error.code === 'UPGRADE_STATE_UNREADABLE',
  );
  assert.throws(
    () => restoreSnapshot({ dshHome: danglingLink, snapshotDir: snap.snapshotDir, targetDshVersion: '0.4.0-rc.2' }),
    (error) => error instanceof ShellError && error.code === 'UPGRADE_STATE_RESTORE_FAILED',
  );

  const regularFile = join(scratch, 'plain-file');
  writeFileSync(regularFile, 'not-a-dir');
  const fileLink = join(scratch, 'file-link');
  symlinkSync(regularFile, fileLink);
  assert.throws(
    () => inspectUpgradeState(fileLink),
    (error) => error instanceof ShellError && error.code === 'UPGRADE_STATE_UNREADABLE',
  );
  assert.throws(
    () => restoreSnapshot({ dshHome: fileLink, snapshotDir: snap.snapshotDir, targetDshVersion: '0.4.0-rc.2' }),
    (error) => error instanceof ShellError && error.code === 'UPGRADE_STATE_RESTORE_FAILED',
  );

  // When onRestoreStep throws a ShellError after moving active files aside, error.details.backup is preserved.
  const v3Ws = writeStorageDoc(realHome, 'workspace', 3, { title: 'ws-v3' });
  assert.throws(
    () => restoreSnapshot({
      dshHome: realHome,
      snapshotDir: snap.snapshotDir,
      targetDshVersion: '0.4.0-rc.2',
      onRestoreStep: (step) => {
        if (step === 'after-move-aside') {
          throw new ShellError('UPGRADE_STATE_RESTORE_FAILED', 'injected shell failure');
        }
      },
    }),
    (error) => {
      assert.ok(error instanceof ShellError);
      assert.equal(error.code, 'UPGRADE_STATE_RESTORE_FAILED');
      assert.equal(typeof error.details?.backup, 'string');
      assert.equal(error.details.rollback, 'completed');
      assert.equal(readFileSync(join(realHome, 'storages', 'workspace.json'), 'utf8'), v3Ws.content);
      const receipt = JSON.parse(readFileSync(join(error.details.backup, 'restore-receipt.json'), 'utf8'));
      assert.equal(receipt.status, 'failed');
      assert.deepEqual(receipt.movedAside, ['storages/workspace.json']);
      assert.deepEqual(receipt.rolledBack, ['storages/workspace.json']);
      assert.deepEqual(receipt.rollbackFailures, []);
      assert.equal(existsSync(join(error.details.backup, 'storages', 'workspace.json')), false);
      return true;
    },
  );
});

test('mid-restore failure rolls restored files back to the original active state with receipt evidence', (t) => {
  const dshHome = makeTempDir(t);
  writeStorageDoc(dshHome, 'workspace', 2, { id: 'pre-ws' });
  writeStorageDoc(dshHome, 'schedule', 2, { id: 'pre-sc' });
  const snap = ensureUpgradeState({ dshHome, targetDshVersion: '0.4.0-rc.2', appVersion: '0.4.0' });
  assert.equal(snap.status, 'created');
  const wsV3 = writeStorageDoc(dshHome, 'workspace', 3, { id: 'post-ws' });
  const scV3 = writeStorageDoc(dshHome, 'schedule', 3, { id: 'post-sc' });

  assert.throws(
    () => restoreSnapshot({
      dshHome,
      snapshotDir: snap.snapshotDir,
      targetDshVersion: '0.4.0-rc.2',
      onRestoreStep: (step, context) => {
        if (step === 'after-restore-file' && context.relativePath === 'storages/schedule.json') {
          throw Object.assign(new Error('disk error'), { code: 'EIO' });
        }
      },
    }),
    (error) => {
      assert.ok(error instanceof ShellError);
      assert.equal(error.code, 'UPGRADE_STATE_RESTORE_FAILED');
      assert.equal(error.details.rollback, 'completed');
      assert.equal(readFileSync(join(dshHome, 'storages', 'workspace.json'), 'utf8'), wsV3.content);
      assert.equal(readFileSync(join(dshHome, 'storages', 'schedule.json'), 'utf8'), scV3.content);
      const receipt = JSON.parse(readFileSync(join(error.details.backup, 'restore-receipt.json'), 'utf8'));
      assert.equal(receipt.status, 'failed');
      assert.deepEqual(receipt.restored.sort(), ['storages/schedule.json', 'storages/workspace.json']);
      assert.deepEqual(receipt.rolledBack.sort(), ['storages/schedule.json', 'storages/workspace.json']);
      assert.deepEqual(receipt.rollbackFailures, []);
      assert.equal(readdirSync(join(dshHome, 'storages')).some((name) => name.startsWith('.tmp-restore-')), false);
      return true;
    },
  );
});

test('mid-restore failure also removes snapshot files that did not exist before the restore', (t) => {
  const dshHome = makeTempDir(t);
  writeStorageDoc(dshHome, 'workspace', 2, { id: 'pre-ws' });
  writeStorageDoc(dshHome, 'schedule', 2, { id: 'pre-sc' });
  const snap = ensureUpgradeState({ dshHome, targetDshVersion: '0.4.0-rc.2', appVersion: '0.4.0' });
  assert.equal(snap.status, 'created');
  const wsV3 = writeStorageDoc(dshHome, 'workspace', 3, { id: 'post-ws' });
  // The schedule file is absent before the restore (simulating an active tree where it was cleared).
  rmSync(join(dshHome, 'storages', 'schedule.json'));

  assert.throws(
    () => restoreSnapshot({
      dshHome,
      snapshotDir: snap.snapshotDir,
      targetDshVersion: '0.4.0-rc.2',
      onRestoreStep: (step, context) => {
        if (step === 'after-restore-file' && context.relativePath === 'storages/schedule.json') {
          throw Object.assign(new Error('disk error'), { code: 'EIO' });
        }
      },
    }),
    (error) => {
      assert.ok(error instanceof ShellError);
      assert.equal(error.code, 'UPGRADE_STATE_RESTORE_FAILED');
      assert.equal(error.details.rollback, 'completed');
      assert.equal(readFileSync(join(dshHome, 'storages', 'workspace.json'), 'utf8'), wsV3.content);
      assert.equal(existsSync(join(dshHome, 'storages', 'schedule.json')), false);
      assert.deepEqual(readdirSync(join(dshHome, 'storages')), ['workspace.json']);
      const receipt = JSON.parse(readFileSync(join(error.details.backup, 'restore-receipt.json'), 'utf8'));
      assert.equal(receipt.status, 'failed');
      assert.deepEqual(receipt.movedAside, ['storages/workspace.json']);
      assert.deepEqual(receipt.restored, ['storages/workspace.json', 'storages/schedule.json']);
      assert.deepEqual(receipt.rolledBack.sort(), ['storages/schedule.json', 'storages/workspace.json']);
      assert.deepEqual(receipt.rollbackFailures, []);
      return true;
    },
  );
});

test('failure rollback also runs when no active file had to be moved aside', (t) => {
  const dshHome = makeTempDir(t);
  writeStorageDoc(dshHome, 'workspace', 2, { id: 'pre-ws' });
  writeStorageDoc(dshHome, 'schedule', 2, { id: 'pre-sc' });
  const snap = ensureUpgradeState({ dshHome, targetDshVersion: '0.4.0-rc.2', appVersion: '0.4.0' });
  assert.equal(snap.status, 'created');
  // Active state files are absent before the restore, so movedAside stays empty.
  rmSync(join(dshHome, 'storages'), { recursive: true, force: true });

  assert.throws(
    () => restoreSnapshot({
      dshHome,
      snapshotDir: snap.snapshotDir,
      targetDshVersion: '0.4.0-rc.2',
      onRestoreStep: (step, context) => {
        if (step === 'after-restore-file' && context.relativePath === 'storages/workspace.json') {
          throw Object.assign(new Error('disk error'), { code: 'EIO' });
        }
      },
    }),
    (error) => {
      assert.ok(error instanceof ShellError);
      assert.equal(error.code, 'UPGRADE_STATE_RESTORE_FAILED');
      assert.equal(error.details.rollback, 'completed');
      assert.equal(existsSync(join(dshHome, 'storages', 'workspace.json')), false);
      assert.equal(existsSync(join(dshHome, 'storages', 'schedule.json')), false);
      const receipt = JSON.parse(readFileSync(join(error.details.backup, 'restore-receipt.json'), 'utf8'));
      assert.equal(receipt.status, 'failed');
      assert.deepEqual(receipt.movedAside, []);
      assert.deepEqual(receipt.restored, ['storages/workspace.json']);
      assert.deepEqual(receipt.rolledBack, ['storages/workspace.json']);
      assert.deepEqual(receipt.rollbackFailures, []);
      assert.equal(receipt.error, 'EIO');
      return true;
    },
  );
});

test('unreadable DSH_HOME is classified as UPGRADE_STATE_UNREADABLE instead of raw EACCES', (t) => {
  if (process.platform === 'win32' || (typeof process.getuid === 'function' && process.getuid() === 0)) {
    t.skip('POSIX non-root permissions are required');
    return;
  }
  const scratch = makeTempDir(t);
  const dshHome = join(scratch, 'dsh-home');
  writeStorageDoc(dshHome, 'workspace', 2);
  chmodSync(dshHome, 0o000);
  try {
    assert.throws(
      () => ensureUpgradeState({ dshHome, targetDshVersion: '0.4.0-rc.2' }),
      (error) => {
        assert.ok(error instanceof ShellError);
        assert.equal(error.code, 'UPGRADE_STATE_UNREADABLE');
        assert.doesNotMatch(error.message, /permission denied|EACCES: permission/iu);
        return true;
      },
    );
  } finally {
    chmodSync(dshHome, 0o700);
  }
});

