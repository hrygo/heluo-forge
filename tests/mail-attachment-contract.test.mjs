import assert from 'node:assert/strict';
import test from 'node:test';

import { DANGEROUS_OPEN_EXTENSIONS as PLUGIN_DANGEROUS_EXTS } from '../packages/forge-plugin-mail/src/domain/attachment-store.mjs';
import { DANGEROUS_OPEN_EXTENSIONS as DESKTOP_DANGEROUS_EXTS } from '../services/forge-desktop/src/coremail-file-actions.mjs';

test('DANGEROUS_OPEN_EXTENSIONS stays identical between forge-plugin-mail and forge-desktop', () => {
  const desktopSet = new Set(DESKTOP_DANGEROUS_EXTS);
  const pluginSet = new Set(PLUGIN_DANGEROUS_EXTS);
  assert.equal(DESKTOP_DANGEROUS_EXTS.length, desktopSet.size, 'desktop list must not contain duplicates');
  assert.equal(PLUGIN_DANGEROUS_EXTS.length, pluginSet.size, 'plugin list must not contain duplicates');
  assert.deepEqual([...DESKTOP_DANGEROUS_EXTS], [...PLUGIN_DANGEROUS_EXTS]);

  for (const required of [
    '.exe', '.msi', '.bat', '.cmd', '.ps1', '.ps1xml', '.ws', '.sct',
    '.scf', '.msc', '.inf', '.chm', '.jnlp', '.website', '.search-ms',
    '.application', '.gadget', '.vhd', '.vhdx', '.iso', '.img',
    '.xll', '.iqy', '.dotm', '.xlam', '.docm', '.xlsm', '.pptm',
    '.app', '.dmg', '.pkg', '.sh', '.py',
  ]) {
    assert.ok(pluginSet.has(required), `missing required dangerous extension: ${required}`);
  }
});
