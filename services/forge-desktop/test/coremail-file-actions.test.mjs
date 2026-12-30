import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  COREMAIL_FILE_CODES,
  executeCoremailFileAction,
  isDangerousExtension,
  resolveAnchoredAttachmentPath,
  writeWindowsMotw,
} from '../src/coremail-file-actions.mjs';

const HASH = '0123456789abcdef';

test('coremail-file-actions: blocks traversal, absolute paths, backslashes, wrong prefix, and symlinks', async () => {
  const profileDir = mkdtempSync(join(tmpdir(), 'heluo-fa-'));
  const outsideFile = join(profileDir, 'outside.txt');
  writeFileSync(outsideFile, 'secret');
  const filesDir = join(profileDir, 'mail-attachments', `acc_${HASH}`, 'files', 'ab');
  mkdirSync(filesDir, { recursive: true });
  const goodFile = join(filesDir, 'report.pdf');
  writeFileSync(goodFile, '%PDF-1.7');
  const linkPath = join(filesDir, 'escape.pdf');
  symlinkSync(outsideFile, linkPath);

  try {
    const badRelPaths = [
      '../outside.txt',
      'files/../../outside.txt',
      '/etc/passwd',
      'files\\ab\\report.pdf',
      'files/ab/report.pdf\0.png',
      '.tmp/x.part',
      'files/ab/escape.pdf',
    ];
    for (const relPath of badRelPaths) {
      const res = await resolveAnchoredAttachmentPath({ profileDir, accountHash: HASH, relPath, allowTemp: false });
      assert.equal(res.ok, false, `must reject ${relPath}`);
      assert.equal(res.code, COREMAIL_FILE_CODES.PATH_INVALID, relPath);
    }

    const okFile = await resolveAnchoredAttachmentPath({ profileDir, accountHash: HASH, relPath: 'files/ab/report.pdf' });
    assert.equal(okFile.ok, true);
    const missing = await resolveAnchoredAttachmentPath({ profileDir, accountHash: HASH, relPath: 'files/ab/missing.pdf' });
    assert.equal(missing.code, COREMAIL_FILE_CODES.NOT_FOUND);
    const okTemp = await resolveAnchoredAttachmentPath({ profileDir, accountHash: HASH, relPath: '.tmp/dl.part', allowTemp: true, mustExist: false });
    assert.equal(okTemp.ok, true);
    const badTemp = await resolveAnchoredAttachmentPath({ profileDir, accountHash: HASH, relPath: 'files/ab/report.pdf', allowTemp: true, mustExist: false });
    assert.equal(badTemp.code, COREMAIL_FILE_CODES.PATH_INVALID);
  } finally {
    rmSync(profileDir, { recursive: true, force: true });
  }
});

test('coremail-file-actions: open enforces dangerous confirmation, reveal invokes showItemInFolder, save-as hides host path', async () => {
  const profileDir = mkdtempSync(join(tmpdir(), 'heluo-fa-exec-'));
  const filesDir = join(profileDir, 'mail-attachments', `acc_${HASH}`, 'files', 'cd');
  const saveDir = join(profileDir, 'saved');
  mkdirSync(filesDir, { recursive: true });
  mkdirSync(saveDir, { recursive: true });
  const pdfPath = join(filesDir, 'memo.pdf');
  const shPath = join(filesDir, 'run.sh');
  const saveTarget = join(saveDir, 'memo-copy.pdf');
  writeFileSync(pdfPath, 'memo-data');
  writeFileSync(shPath, '#!/bin/sh\necho hi\n');

  const opened = [];
  const revealed = [];
  let cancelSave = false;
  let openErr = '';

  const electron = {
    shell: {
      openPath: async (p) => { opened.push(p); return openErr; },
      showItemInFolder: (p) => { revealed.push(p); },
    },
    dialog: {
      showSaveDialog: async (_owner, opts) => ({
        canceled: cancelSave,
        filePath: cancelSave ? '' : saveTarget,
        defaultPath: opts.defaultPath,
      }),
    },
  };

  try {
    assert.equal(isDangerousExtension('tool.sh'), true);
    assert.equal(isDangerousExtension('INSTALL.EXE. '), true);
    for (const name of ['a.scf', 'b.msc', 'c.inf', 'd.chm', 'e.ws', 'f.sct', 'g.ps1xml', 'h.jnlp', 'i.vhdx', 'j.iso', 'k.img', 'l.website', 'm.search-ms', 'n.application', 'o.gadget', 'p.xll', 'q.iqy', 'r.dotm', 's.xlam', 't.docm', 'u.xlsm', 'v.pptm']) {
      assert.equal(isDangerousExtension(name), true, `expected dangerous: ${name}`);
    }
    assert.equal(isDangerousExtension('notes.pdf'), false);

    // Safe open succeeds.
    assert.deepEqual(
      await executeCoremailFileAction({ accountHash: HASH, action: 'open', relPath: 'files/cd/memo.pdf' }, { electron, getProfileDir: () => profileDir }),
      { ok: true },
    );
    assert.equal(opened.length, 1);

    // openPath failure maps cleanly.
    openErr = 'No application';
    assert.deepEqual(
      await executeCoremailFileAction({ accountHash: HASH, action: 'open', relPath: 'files/cd/memo.pdf' }, { electron, getProfileDir: () => profileDir }),
      { ok: false, code: COREMAIL_FILE_CODES.ACTION_FAILED },
    );
    openErr = '';

    // Dangerous open blocked without confirmDangerous, allowed with confirmDangerous: true.
    assert.deepEqual(
      await executeCoremailFileAction({ accountHash: HASH, action: 'open', relPath: 'files/cd/run.sh' }, { electron, getProfileDir: () => profileDir }),
      { ok: false, code: COREMAIL_FILE_CODES.CONFIRM_REQUIRED },
    );
    assert.deepEqual(
      await executeCoremailFileAction({ accountHash: HASH, action: 'open', relPath: 'files/cd/run.sh', confirmDangerous: true }, { electron, getProfileDir: () => profileDir }),
      { ok: true },
    );

    // Reveal succeeds.
    assert.deepEqual(
      await executeCoremailFileAction({ accountHash: HASH, action: 'reveal', relPath: 'files/cd/memo.pdf' }, { electron, getProfileDir: () => profileDir }),
      { ok: true },
    );
    assert.deepEqual(revealed, [pdfPath]);

    // Save-as copies file without returning host path.
    const saved = await executeCoremailFileAction(
      { accountHash: HASH, action: 'save-as', relPath: 'files/cd/memo.pdf', suggestedName: '../memo.pdf' },
      { electron, getProfileDir: () => profileDir },
    );
    assert.deepEqual(saved, { ok: true, cancelled: false });
    assert.equal(Object.hasOwn(saved, 'filePath'), false);
    assert.equal(readFileSync(saveTarget, 'utf8'), 'memo-data');

    cancelSave = true;
    assert.deepEqual(
      await executeCoremailFileAction(
        { accountHash: HASH, action: 'save-as', relPath: 'files/cd/memo.pdf', suggestedName: 'memo.pdf' },
        { electron, getProfileDir: () => profileDir },
      ),
      { ok: true, cancelled: true },
    );

    // Save-as invokes writeMotw with user-chosen path.
    cancelSave = false;
    const motwTargets = [];
    await executeCoremailFileAction(
      { accountHash: HASH, action: 'save-as', relPath: 'files/cd/memo.pdf', suggestedName: 'memo.pdf' },
      { electron, getProfileDir: () => profileDir, writeMotw: async (p) => { motwTargets.push(p); return true; } },
    );
    assert.deepEqual(motwTargets, [saveTarget]);

    // writeWindowsMotw writes Zone.Identifier only on win32, ignores ENOTSUP, rethrows TypeError.
    const written = [];
    assert.equal(await writeWindowsMotw('C:\\dl\\a.pdf', { platform: 'darwin', writeFileFn: async (...a) => { written.push(a); } }), false);
    assert.equal(written.length, 0);
    assert.equal(await writeWindowsMotw('C:\\dl\\a.pdf', { platform: 'win32', writeFileFn: async (...a) => { written.push(a); } }), true);
    assert.deepEqual(written, [['C:\\dl\\a.pdf:Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n', 'utf8']]);
    assert.equal(
      await writeWindowsMotw('C:\\dl\\a.pdf', { platform: 'win32', writeFileFn: async () => { throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' }); } }),
      false,
    );
    await assert.rejects(
      () => writeWindowsMotw('C:\\dl\\a.pdf', { platform: 'win32', writeFileFn: async () => { throw new TypeError('bug'); } }),
      (err) => err instanceof TypeError,
    );
  } finally {
    rmSync(profileDir, { recursive: true, force: true });
  }
});
