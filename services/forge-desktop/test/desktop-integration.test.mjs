import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  CONTEXT_MENU_LABEL, KYLIN_FILE_ACTION, KYLIN_FOLDER_ACTION, MAC_FILE_WORKFLOW, MAC_FOLDER_WORKFLOW,
  UOS_FILE_MENU, UOS_FOLDER_MENU, WINDOWS_FILE_KEY, WINDOWS_FOLDER_KEY, createDesktopIntegration, detectLinuxFlavor,
  integrationMarkerPath, macBundlePathOf, planIntegration, quoteDesktopExec,
} from '../src/desktop-integration.mjs';

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'forge-desktop-integration-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('macBundlePathOf derives the bundle root and gives null elsewhere', () => {
  assert.equal(macBundlePathOf('/Applications/小原 Work.app/Contents/MacOS/小原 Work'), '/Applications/小原 Work.app');
  assert.equal(macBundlePathOf('/opt/app/app'), null);
});

test('quoteDesktopExec quotes only paths the Exec grammar cannot take bare', () => {
  assert.equal(quoteDesktopExec('/opt/xiaoyuan/xiaoyuan-work'), '/opt/xiaoyuan/xiaoyuan-work');
  assert.equal(quoteDesktopExec('/opt/小原 Work/app'), '"/opt/小原 Work/app"');
  assert.equal(quoteDesktopExec('/opt/a"b'), '"/opt/a\\"b"');
});

test('Windows plans both registry menus and removes them on uninstall', (t) => {
  const root = tempRoot(t);
  const calls = [];
  const integration = createDesktopIntegration({
    platform: 'win32',
    execPath: 'C:\\Program Files\\小原 Work\\小原 Work.exe',
    userDataDir: join(root, 'userData'),
    homeDir: join(root, 'home'),
    exec: (command, args) => { calls.push({ command, args }); return { status: 0 }; },
  });
  const plan = planIntegration({ platform: 'win32', execPath: 'C:\\Program Files\\小原 Work\\小原 Work.exe' });
  assert.equal(plan.files.length, 0);
  assert.equal(plan.commands.length, 6);
  assert.deepEqual(plan.commands[0], {
    command: 'reg.exe',
    args: ['add', WINDOWS_FILE_KEY, '/ve', '/d', CONTEXT_MENU_LABEL, '/f'],
  });
  assert.deepEqual(plan.commands[2], {
    command: 'reg.exe',
    args: ['add', `${WINDOWS_FILE_KEY}\\command`, '/ve', '/d', '"C:\\Program Files\\小原 Work\\小原 Work.exe" --heluo-action file "%1"', '/f'],
  });
  assert.equal(plan.commands.filter(({ args }) => args.includes(WINDOWS_FOLDER_KEY)).length, 2);
  assert.equal(plan.commands[5].args.some((arg) => arg.includes('--heluo-action folder "%1"')), true);

  assert.deepEqual(integration.ensure(), { changed: true, status: 'installed', failures: [] });
  assert.equal(calls.length, 6);
  assert.equal(existsSync(integrationMarkerPath(join(root, 'userData'))), true);
  assert.deepEqual(integration.ensure(), { changed: false, status: 'current' });
  assert.equal(calls.length, 6, 'a current marker performs no registry write');

  // A moved executable invalidates the marker and writes the new place.
  const moved = createDesktopIntegration({
    platform: 'win32',
    execPath: 'C:\\Apps\\小原 Work\\小原 Work.exe',
    userDataDir: join(root, 'userData'),
    exec: (command, args) => { calls.push({ command, args }); return { status: 0 }; },
  });
  assert.deepEqual(moved.ensure(), { changed: true, status: 'installed', failures: [] });
  assert.equal(calls.length, 12);
  assert.match(JSON.stringify(calls.slice(6)), /C:\\\\Apps/u);

  assert.deepEqual(integration.remove(), { changed: true, status: 'removed', failures: [] });
  assert.equal(calls.at(-1).args[0], 'delete');
  assert.deepEqual(plan.removalCommands.map(({ args }) => args[1]), [WINDOWS_FILE_KEY, WINDOWS_FOLDER_KEY]);
  assert.equal(existsSync(integrationMarkerPath(join(root, 'userData'))), false);
});

test('macOS Quick Actions write unsigned workflows and refresh Services without a signature', (t) => {
  const root = tempRoot(t);
  const calls = [];
  const homeDir = join(root, 'home');
  const userDataDir = join(root, 'userData');
  const integration = createDesktopIntegration({
    platform: 'darwin',
    execPath: '/Applications/小原 Work.app/Contents/MacOS/小原 Work',
    appBundlePath: '/Applications/小原 Work.app',
    homeDir,
    userDataDir,
    exec: (command, args) => { calls.push({ command, args }); return { status: 0 }; },
  });
  assert.deepEqual(integration.ensure(), { changed: true, status: 'installed', failures: [] });
  const services = join(homeDir, 'Library', 'Services');
  const fileDoc = readFileSync(join(services, MAC_FILE_WORKFLOW, 'Contents', 'document.wflow'), 'utf8');
  const folderDoc = readFileSync(join(services, MAC_FOLDER_WORKFLOW, 'Contents', 'document.wflow'), 'utf8');
  const fileInfo = readFileSync(join(services, MAC_FILE_WORKFLOW, 'Contents', 'Info.plist'), 'utf8');
  const folderInfo = readFileSync(join(services, MAC_FOLDER_WORKFLOW, 'Contents', 'Info.plist'), 'utf8');
  assert.match(fileDoc, /--heluo-action file "\$@"/u);
  assert.match(fileDoc, /\/Applications\/小原 Work\.app/u);
  assert.match(folderDoc, /--heluo-action folder "\$@"/u);
  assert.match(fileInfo, /public\.item/u);
  assert.match(folderInfo, /public\.folder/u);
  assert.match(fileInfo, /小原 Work：打开并对话/u);
  assert.deepEqual(calls, [{ command: '/System/Library/CoreServices/pbs', args: ['-update'] }]);

  assert.deepEqual(integration.ensure(), { changed: false, status: 'current' });
  assert.equal(calls.length, 1, 'an unchanged install does not refresh Services again');

  assert.deepEqual(integration.remove(), { changed: true, status: 'removed', failures: [] });
  assert.equal(existsSync(join(services, MAC_FILE_WORKFLOW)), false);
  assert.equal(existsSync(join(services, MAC_FOLDER_WORKFLOW)), false);
  assert.equal(calls.length, 2);
});

test('Kylin Peony action files and UOS menus carry the Exec form for their file manager', (t) => {
  assert.equal(detectLinuxFlavor({ XDG_CURRENT_DESKTOP: 'UKUI' }), 'kylin');
  assert.equal(detectLinuxFlavor({ XDG_CURRENT_DESKTOP: 'Deepin' }), 'uos');
  assert.equal(detectLinuxFlavor({ XDG_CURRENT_DESKTOP: 'KDE' }), null);

  const root = tempRoot(t);
  const homeDir = join(root, 'home');
  const userDataDir = join(root, 'userData');
  const kylin = createDesktopIntegration({
    platform: 'linux', flavor: 'kylin', execPath: '/opt/小原 Work/xiaoyuan-work', homeDir, userDataDir,
  });
  assert.deepEqual(kylin.ensure(), { changed: true, status: 'installed', failures: [] });
  const actions = join(homeDir, '.local', 'share', 'file-manager', 'actions');
  const fileAction = readFileSync(join(actions, KYLIN_FILE_ACTION), 'utf8');
  const folderAction = readFileSync(join(actions, KYLIN_FOLDER_ACTION), 'utf8');
  assert.match(fileAction, /^Type=Action$/mu);
  assert.match(fileAction, /Exec="\/opt\/小原 Work\/xiaoyuan-work" --heluo-action file %F$/mu);
  assert.match(fileAction, /^Profiles=file;$/mu);
  assert.match(folderAction, /Exec="\/opt\/小原 Work\/xiaoyuan-work" --heluo-action folder %F$/mu);
  assert.match(folderAction, /^Profiles=directory;$/mu);
  assert.deepEqual(kylin.ensure(), { changed: false, status: 'current' });

  const uos = createDesktopIntegration({
    platform: 'linux', flavor: 'uos', execPath: '/opt/xiaoyuan/xiaoyuan-work', homeDir, userDataDir: join(root, 'userData2'),
  });
  assert.deepEqual(uos.ensure(), { changed: true, status: 'installed', failures: [] });
  const menuDir = join(homeDir, '.local', 'share', 'deepin', 'dde-file-manager', 'oem-menuextensions');
  assert.match(readFileSync(join(menuDir, UOS_FILE_MENU), 'utf8'), /X-DFM-MenuTypes=SingleFile;/u);
  assert.match(readFileSync(join(menuDir, UOS_FOLDER_MENU), 'utf8'), /X-DFM-MenuTypes=SingleDir;/u);
  assert.match(readFileSync(join(menuDir, UOS_FILE_MENU), 'utf8'), /--heluo-action file %F$/mu);
  assert.match(readFileSync(join(menuDir, UOS_FOLDER_MENU), 'utf8'), /--heluo-action folder %F$/mu);

  // Removal clears both file managers' entries so a desktop switch leaves no stale menu.
  assert.deepEqual(kylin.remove(), { changed: true, status: 'removed', failures: [] });
  for (const path of [join(actions, KYLIN_FILE_ACTION), join(actions, KYLIN_FOLDER_ACTION), join(menuDir, UOS_FILE_MENU), join(menuDir, UOS_FOLDER_MENU)]) {
    assert.equal(existsSync(path), false, path);
  }
});

test('an unknown Linux desktop writes nothing; a failed registry command leaves no marker', (t) => {
  const root = tempRoot(t);
  const unknown = createDesktopIntegration({
    platform: 'linux', env: { XDG_CURRENT_DESKTOP: 'KDE' }, execPath: '/opt/app', homeDir: join(root, 'home'), userDataDir: join(root, 'data'),
  });
  assert.deepEqual(unknown.ensure(), { changed: false, status: 'unsupported' });

  const failing = createDesktopIntegration({
    platform: 'win32', execPath: 'C:\\app.exe', userDataDir: join(root, 'data2'),
    exec: () => ({ status: 1 }),
  });
  const outcome = failing.ensure();
  assert.equal(outcome.status, 'partial');
  assert.equal(outcome.failures.length, 6);
  assert.equal(existsSync(integrationMarkerPath(join(root, 'data2'))), false, 'a failed write is retried next start');
});
