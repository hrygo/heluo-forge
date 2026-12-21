import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  CONTEXT_MENU_FOLDER_LABEL, CONTEXT_MENU_LABEL, KYLIN_FILE_ACTION, KYLIN_FOLDER_ACTION, MAC_FILE_WORKFLOW, MAC_FOLDER_WORKFLOW,
  UOS_FILE_MENU, UOS_FOLDER_MENU, WINDOWS_FILE_KEY, WINDOWS_FOLDER_BACKGROUND_KEY, WINDOWS_FOLDER_KEY,
  createDesktopIntegration, detectLinuxFlavor, integrationMarkerPath, macBundlePathOf, planIntegration, quoteDesktopExec,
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

test('Windows plans file, folder and folder-background registry menus and removes them on uninstall', (t) => {
  const root = tempRoot(t);
  const calls = [];
  let brokenQueryKey = null;
  const exec = (command, args) => {
    calls.push({ command, args });
    if (args[0] === 'query' && args[1] === brokenQueryKey) return { status: 1 };
    return { status: 0 };
  };
  const addCalls = () => calls.filter(({ args }) => args[0] === 'add').length;
  const queryCalls = () => calls.filter(({ args }) => args[0] === 'query').length;
  const integration = createDesktopIntegration({
    platform: 'win32',
    execPath: 'C:\\Program Files\\小原 Work\\小原 Work.exe',
    userDataDir: join(root, 'userData'),
    homeDir: join(root, 'home'),
    exec,
  });
  const plan = planIntegration({ platform: 'win32', execPath: 'C:\\Program Files\\小原 Work\\小原 Work.exe' });
  assert.equal(plan.files.length, 0);
  assert.equal(plan.commands.length, 9);
  assert.deepEqual(plan.commands[0], {
    command: 'reg.exe',
    args: ['add', WINDOWS_FILE_KEY, '/ve', '/d', CONTEXT_MENU_LABEL, '/f'],
  });
  assert.deepEqual(plan.commands[2], {
    command: 'reg.exe',
    args: ['add', `${WINDOWS_FILE_KEY}\\command`, '/ve', '/d', '"C:\\Program Files\\小原 Work\\小原 Work.exe" --heluo-action file "%1"', '/f'],
  });
  assert.deepEqual(plan.commands[3], {
    command: 'reg.exe',
    args: ['add', WINDOWS_FOLDER_KEY, '/ve', '/d', CONTEXT_MENU_FOLDER_LABEL, '/f'],
  });
  assert.deepEqual(plan.commands[5], {
    command: 'reg.exe',
    args: ['add', `${WINDOWS_FOLDER_KEY}\\command`, '/ve', '/d', '"C:\\Program Files\\小原 Work\\小原 Work.exe" --heluo-action folder "%1"', '/f'],
  });
  assert.deepEqual(plan.commands[6], {
    command: 'reg.exe',
    args: ['add', WINDOWS_FOLDER_BACKGROUND_KEY, '/ve', '/d', CONTEXT_MENU_FOLDER_LABEL, '/f'],
  });
  assert.deepEqual(plan.commands[8], {
    command: 'reg.exe',
    args: ['add', `${WINDOWS_FOLDER_BACKGROUND_KEY}\\command`, '/ve', '/d', '"C:\\Program Files\\小原 Work\\小原 Work.exe" --heluo-action folder "%V"', '/f'],
  });
  assert.deepEqual(plan.verifyCommands, [
    { command: 'reg.exe', args: ['query', WINDOWS_FILE_KEY] },
    { command: 'reg.exe', args: ['query', WINDOWS_FOLDER_KEY] },
    { command: 'reg.exe', args: ['query', WINDOWS_FOLDER_BACKGROUND_KEY] },
  ]);

  assert.deepEqual(integration.ensure(), { changed: true, status: 'installed', failures: [] });
  assert.equal(addCalls(), 9);
  assert.equal(queryCalls(), 0);
  assert.equal(existsSync(integrationMarkerPath(join(root, 'userData'))), true);
  assert.deepEqual(integration.ensure(), { changed: false, status: 'current' });
  assert.equal(addCalls(), 9, 'a current marker performs no registry write');
  assert.equal(queryCalls(), 3, 'a current marker verifies the registry keys exist');

  // A key removed by a cleanup tool is repaired without waiting for the marker to change.
  brokenQueryKey = WINDOWS_FOLDER_BACKGROUND_KEY;
  assert.deepEqual(integration.ensure(), { changed: true, status: 'installed', failures: [] });
  assert.equal(addCalls(), 18);
  assert.equal(queryCalls(), 6);
  brokenQueryKey = null;

  // A moved executable invalidates the marker and writes the new place.
  const moved = createDesktopIntegration({
    platform: 'win32',
    execPath: 'C:\\Apps\\小原 Work\\小原 Work.exe',
    userDataDir: join(root, 'userData'),
    exec,
  });
  const beforeMoved = calls.length;
  assert.deepEqual(moved.ensure(), { changed: true, status: 'installed', failures: [] });
  assert.equal(addCalls(), 27);
  assert.match(JSON.stringify(calls.slice(beforeMoved)), /C:\\\\Apps/u);

  assert.deepEqual(integration.remove(), { changed: true, status: 'removed', failures: [] });
  assert.equal(calls.at(-1).args[0], 'delete');
  assert.deepEqual(plan.removalCommands.map(({ args }) => args[1]), [WINDOWS_FILE_KEY, WINDOWS_FOLDER_KEY, WINDOWS_FOLDER_BACKGROUND_KEY]);
  assert.equal(existsSync(integrationMarkerPath(join(root, 'userData'))), false);
});

test('Windows asynchronous registration uses execAsync and never the blocking runner', async (t) => {
  const root = tempRoot(t);
  const calls = [];
  let brokenQueryKey = null;
  const execAsync = async (command, args) => {
    calls.push({ command, args });
    if (args[0] === 'query' && args[1] === brokenQueryKey) return { status: 1 };
    return { status: 0 };
  };
  const integration = createDesktopIntegration({
    platform: 'win32',
    execPath: 'C:\\app.exe',
    userDataDir: join(root, 'data'),
    execAsync,
    exec: () => { throw new Error('the synchronous runner must not be used'); },
  });
  assert.deepEqual(await integration.ensureAsync(), { changed: true, status: 'installed', failures: [] });
  assert.equal(calls.filter(({ args }) => args[0] === 'add').length, 9);
  assert.deepEqual(await integration.ensureAsync(), { changed: false, status: 'current' });
  assert.equal(calls.filter(({ args }) => args[0] === 'query').length, 3);
  brokenQueryKey = WINDOWS_FOLDER_KEY;
  assert.deepEqual(await integration.ensureAsync(), { changed: true, status: 'installed', failures: [] });
  assert.equal(calls.filter(({ args }) => args[0] === 'add').length, 18);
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
  assert.match(fileInfo, /public\.data/u);
  assert.doesNotMatch(fileInfo, /public\.item/u);
  assert.match(folderInfo, /public\.folder/u);
  assert.match(fileInfo, /小原 Work：打开并对话/u);
  assert.match(folderInfo, /小原 Work：作为工作区打开/u);
  const uuidOf = (doc, key) => doc.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`, 'u'))?.[1];
  const fileIds = ['InputUUID', 'OutputUUID', 'UUID'].map((key) => uuidOf(fileDoc, key));
  const folderIds = ['InputUUID', 'OutputUUID', 'UUID'].map((key) => uuidOf(folderDoc, key));
  assert.ok(fileIds.every(Boolean) && folderIds.every(Boolean));
  assert.equal(new Set([...fileIds, ...folderIds]).size, 6, 'file and folder workflows keep separate UUIDs');
  assert.deepEqual(calls, [{ command: '/System/Library/CoreServices/pbs', args: ['-update'] }]);

  assert.deepEqual(integration.ensure(), { changed: false, status: 'current' });
  assert.equal(calls.length, 1, 'an unchanged install does not refresh Services again');

  assert.deepEqual(integration.remove(), { changed: true, status: 'removed', failures: [] });
  assert.equal(existsSync(join(services, MAC_FILE_WORKFLOW)), false);
  assert.equal(existsSync(join(services, MAC_FOLDER_WORKFLOW)), false);
  assert.equal(calls.length, 2);
});

test('macOS workflow script single-quotes bundle paths instead of double-quote expansion', (t) => {
  const root = tempRoot(t);
  const bundlePath = "/Applications/O'Brien $HOME `app`.app";
  const plan = planIntegration({
    platform: 'darwin',
    execPath: `${bundlePath}/Contents/MacOS/app`,
    appBundlePath: bundlePath,
    homeDir: join(root, 'home'),
  });
  const fileDoc = plan.files.find(({ path }) => path.includes(MAC_FILE_WORKFLOW) && path.endsWith('document.wflow'))?.content ?? '';
  const folderDoc = plan.files.find(({ path }) => path.includes(MAC_FOLDER_WORKFLOW) && path.endsWith('document.wflow'))?.content ?? '';
  assert.match(fileDoc, /\/usr\/bin\/open -n '\/Applications\/O'\\''Brien \$HOME `app`\.app' --args --heluo-action file "\$@"/u);
  assert.doesNotMatch(fileDoc, /open -n "/u);
  assert.match(folderDoc, /--heluo-action folder "\$@"/u);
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
  assert.match(fileAction, /^Name=小原 Work 打开并对话$/mu);
  assert.match(folderAction, /^Name=小原 Work 作为工作区打开$/mu);
  assert.match(fileAction, /Exec="\/opt\/小原 Work\/xiaoyuan-work" --heluo-action file %F$/mu);
  assert.match(fileAction, /^Profiles=file;$/mu);
  assert.match(fileAction, /^Icon=xiaoyuan-work$/mu);
  assert.match(folderAction, /Exec="\/opt\/小原 Work\/xiaoyuan-work" --heluo-action folder %F$/mu);
  assert.match(folderAction, /^Profiles=directory;$/mu);
  assert.match(folderAction, /^Icon=xiaoyuan-work$/mu);
  assert.deepEqual(kylin.ensure(), { changed: false, status: 'current' });

  const uos = createDesktopIntegration({
    platform: 'linux', flavor: 'uos', execPath: '/opt/xiaoyuan/xiaoyuan-work', homeDir, userDataDir: join(root, 'userData2'),
  });
  assert.deepEqual(uos.ensure(), { changed: true, status: 'installed', failures: [] });
  const menuDir = join(homeDir, '.local', 'share', 'deepin', 'dde-file-manager', 'oem-menuextensions');
  assert.match(readFileSync(join(menuDir, UOS_FILE_MENU), 'utf8'), /X-DFM-MenuTypes=SingleFile;/u);
  assert.match(readFileSync(join(menuDir, UOS_FOLDER_MENU), 'utf8'), /X-DFM-MenuTypes=SingleDir;/u);
  assert.match(readFileSync(join(menuDir, UOS_FILE_MENU), 'utf8'), /^Name=小原 Work 打开并对话$/mu);
  assert.match(readFileSync(join(menuDir, UOS_FOLDER_MENU), 'utf8'), /^Name=小原 Work 作为工作区打开$/mu);
  assert.match(readFileSync(join(menuDir, UOS_FILE_MENU), 'utf8'), /^Icon=xiaoyuan-work$/mu);
  assert.match(readFileSync(join(menuDir, UOS_FOLDER_MENU), 'utf8'), /^Icon=xiaoyuan-work$/mu);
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
  assert.equal(outcome.failures.length, 9);
  assert.equal(existsSync(integrationMarkerPath(join(root, 'data2'))), false, 'a failed write is retried next start');
});
