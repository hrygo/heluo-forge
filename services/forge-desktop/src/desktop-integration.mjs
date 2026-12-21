/**
 * The operating system's file-manager context-menu entries that hand an action
 * to this shell:
 *
 *   Windows   HKCU\Software\Classes\*\shell\..., Directory\shell\... and Directory\Background\shell\...
 *   macOS     Quick Action workflows under ~/Library/Services (no signature)
 *   Kylin     Peony action .desktop files under ~/.local/share/file-manager/actions
 *   UOS       dde-file-manager extension menus under ~/.local/share/deepin/dde-file-manager/oem-menuextensions
 *
 * Every entry runs this executable with the same arguments:
 * `<小原 Work> --heluo-action file|folder <path>`. No shell string is built
 * from a path; the file manager passes the selected item as its own argument.
 *
 * The entries are user-level and need no administrator rights. `ensure` is
 * idempotent: a marker under the user data records what was written last, so a
 * normal start writes nothing; `remove` clears every entry and the marker.
 * All external effects (file system root, commands) are injected so the rules
 * can be tested offline.
 */
import { createHash } from 'node:crypto';
import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export const INTEGRATION_SCHEMA = 'heluo-desktop-integration/1';
export const INTEGRATION_MARKER = 'desktop-integration.json';

export const WINDOWS_FILE_KEY = 'HKCU\\Software\\Classes\\*\\shell\\HeluoWorkContextAction';
export const WINDOWS_FOLDER_KEY = 'HKCU\\Software\\Classes\\Directory\\shell\\HeluoWorkContextAction';
export const WINDOWS_FOLDER_BACKGROUND_KEY = 'HKCU\\Software\\Classes\\Directory\\Background\\shell\\HeluoWorkContextAction';
export const CONTEXT_MENU_LABEL = '小原 Work 打开并对话';
export const CONTEXT_MENU_FOLDER_LABEL = '小原 Work 作为工作区打开';
export const MAC_FILE_WORKFLOW = 'XiaoYuanWorkOpenFile.workflow';
export const MAC_FOLDER_WORKFLOW = 'XiaoYuanWorkOpenFolder.workflow';
export const KYLIN_FILE_ACTION = 'heluo-work-file.desktop';
export const KYLIN_FOLDER_ACTION = 'heluo-work-folder.desktop';
export const UOS_FILE_MENU = 'heluo-work-file.desktop';
export const UOS_FOLDER_MENU = 'heluo-work-folder.desktop';

/** The default external command runner: argv array, no shell. */
export const defaultExec = (command, args) => {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true });
  return { status: typeof result.status === 'number' ? result.status : 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
};

/** The asynchronous runner used on the app start path so registry commands do not block a frame. */
export const defaultExecAsync = (command, args) => new Promise((resolve) => {
  execFile(command, args, { encoding: 'utf8', windowsHide: true }, (error, stdout, stderr) => {
    resolve({
      status: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
      stdout: stdout ?? '',
      stderr: stderr ?? '',
    });
  });
});

/** Which Linux file manager the session runs under, or null when unknown. */
export function detectLinuxFlavor(env = process.env) {
  const desktops = String(env?.XDG_CURRENT_DESKTOP ?? '').toUpperCase().split(/[:;]/u).filter(Boolean);
  const session = String(env?.DESKTOP_SESSION ?? '').toUpperCase();
  const all = [...desktops, session];
  if (all.some((name) => name.includes('UKUI') || name.includes('KYLIN') || name.includes('PEONY'))) return 'kylin';
  if (all.some((name) => name.includes('DEEPIN') || name.includes('DDE') || name.includes('UOS'))) return 'uos';
  return null;
}

/** The app bundle that contains `execPath` on macOS. */
export function macBundlePathOf(execPath) {
  const marker = '/Contents/MacOS/';
  const index = typeof execPath === 'string' ? execPath.lastIndexOf(marker) : -1;
  return index > 0 ? execPath.slice(0, index) : null;
}

/** Quote one executable path for a desktop entry's Exec line. */
export function quoteDesktopExec(path) {
  const text = String(path ?? '');
  if (!/[\s"'\\$`<>~|&;*?#()]/u.test(text)) return text;
  return `"${text.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"').replace(/`/gu, '\\`').replace(/\$/gu, '\\$')}"`;
}

function xmlEscape(text) {
  return String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function fingerprintOf({ platform, flavor, execPath, appBundlePath }) {
  const material = JSON.stringify({ schema: INTEGRATION_SCHEMA, platform, flavor: flavor ?? null, execPath, appBundlePath: appBundlePath ?? null });
  return createHash('sha256').update(material).digest('hex');
}

function emitWindowsEntries({ action, key, execPath, label = CONTEXT_MENU_LABEL, placeholder = '%1' }) {
  const command = `"${execPath}" --heluo-action ${action} "${placeholder}"`;
  return [
    { command: 'reg.exe', args: ['add', key, '/ve', '/d', label, '/f'] },
    { command: 'reg.exe', args: ['add', key, '/v', 'Icon', '/d', execPath, '/f'] },
    { command: 'reg.exe', args: ['add', `${key}\\command`, '/ve', '/d', command, '/f'] },
  ];
}

function emitWindowsRemoval(key) {
  return [
    { command: 'reg.exe', args: ['delete', key, '/f'] },
  ];
}

function shellSingleQuote(text) {
  return `'${String(text).replaceAll("'", "'\\''")}'`;
}

const WORKFLOW_UUIDS = Object.freeze({
  file: Object.freeze({
    input: '6E2D0A1E-6C55-4E83-9A50-0D6FEE52B101',
    output: '6E2D0A1E-6C55-4E83-9A50-0D6FEE52B102',
    action: '6E2D0A1E-6C55-4E83-9A50-0D6FEE52B103',
  }),
  folder: Object.freeze({
    input: '6E2D0A1E-6C55-4E83-9A50-0D6FEE52C101',
    output: '6E2D0A1E-6C55-4E83-9A50-0D6FEE52C102',
    action: '6E2D0A1E-6C55-4E83-9A50-0D6FEE52C103',
  }),
});

function workflowInfoPlist({ identifier, label, kind }) {
  // public.folder inherits from public.item, so public.item would also offer the
  // file action on folders; public.data keeps the file action on files only.
  const fileTypes = kind === 'folder'
    ? '<string>public.folder</string>'
    : '<string>public.data</string>';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>${identifier}</string>
  <key>CFBundleName</key>
  <string>${xmlEscape(label)}</string>
  <key>NSServices</key>
  <array>
    <dict>
      <key>NSMenuItem</key>
      <dict>
        <key>default</key>
        <string>${xmlEscape(label)}</string>
      </dict>
      <key>NSMessage</key>
      <string>runWorkflowAsService</string>
      <key>NSRequiredContext</key>
      <dict>
        <key>NSApplicationIdentifier</key>
        <string>com.apple.finder</string>
      </dict>
      <key>NSSendFileTypes</key>
      <array>
        ${fileTypes}
      </array>
    </dict>
  </array>
</dict>
</plist>
`;
}

function workflowDocument({ kind, bundlePath }) {
  const uuids = WORKFLOW_UUIDS[kind] ?? WORKFLOW_UUIDS.file;
  const script = `/usr/bin/open -n ${shellSingleQuote(bundlePath)} --args --heluo-action ${kind} "$@"`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>AMApplicationBuild</key>
  <string>524</string>
  <key>AMApplicationVersion</key>
  <string>2.10</string>
  <key>AMDocumentVersion</key>
  <string>2</string>
  <key>actions</key>
  <array>
    <dict>
      <key>action</key>
      <dict>
        <key>AMAccepts</key>
        <dict>
          <key>Container</key>
          <string>AMAcceptWoneself_File</string>
          <key>OptionalData</key>
          <false/>
          <key>Types</key>
          <array>
            <string>com.apple.cocoa.string</string>
          </array>
        </dict>
        <key>AMActionVersion</key>
        <string>1.0.2</string>
        <key>AMApplication</key>
        <array>
          <string>Automator</string>
        </array>
        <key>AMParameterProperties</key>
        <dict/>
        <key>AMProvides</key>
        <dict>
          <key>Container</key>
          <string>AMProvideNone</string>
          <key>Types</key>
          <array>
            <string>com.apple.cocoa.string</string>
          </array>
        </dict>
        <key>ActionBundlePath</key>
        <string>/System/Library/Automator/Run Shell Script.action</string>
        <key>ActionName</key>
        <string>Run Shell Script</string>
        <key>ActionParameters</key>
        <dict>
          <key>COMMAND_STRING</key>
          <string>${xmlEscape(script)}</string>
          <key>CheckedForUserDefaultShell</key>
          <true/>
          <key>inputMethod</key>
          <integer>1</integer>
          <key>shell</key>
          <string>/bin/sh</string>
          <key>source</key>
          <string></string>
        </dict>
        <key>BundleIdentifier</key>
        <string>com.apple.RunShellScript</string>
        <key>CFBundleVersion</key>
        <string>1.0.2</string>
        <key>Class Name</key>
        <string>RunShellScriptAction</string>
        <key>InputUUID</key>
        <string>${uuids.input}</string>
        <key>OutputUUID</key>
        <string>${uuids.output}</string>
        <key>UUID</key>
        <string>${uuids.action}</string>
        <key>UnlocalizedApplications</key>
        <array>
          <string>Automator</string>
        </array>
        <key>arguments</key>
        <dict/>
        <key>isViewVisible</key>
        <integer>1</integer>
      </dict>
      <key>isViewVisible</key>
      <integer>1</integer>
    </dict>
  </array>
  <key>connectors</key>
  <dict/>
  <key>workflowMetaData</key>
  <dict>
    <key>applicationBundleID</key>
    <string>com.apple.finder</string>
    <key>applicationBundleIDsByPath</key>
    <dict/>
    <key>applicationPaths</key>
    <array/>
    <key>inputTypeIdentifier</key>
    <string>com.apple.Automator.fileSystemObject</string>
    <key>outputTypeIdentifier</key>
    <string>com.apple.Automator.nothing</string>
    <key>presentationMode</key>
    <integer>15</integer>
    <key>processesInput</key>
    <false/>
    <key>serviceApplicationBundleID</key>
    <string>com.apple.finder</string>
    <key>serviceApplicationPath</key>
    <string>/System/Library/CoreServices/Finder.app</string>
    <key>serviceInputTypeIdentifier</key>
    <string>com.apple.Automator.fileSystemObject</string>
    <key>serviceOutputTypeIdentifier</key>
    <string>com.apple.Automator.nothing</string>
    <key>serviceProcessesInput</key>
    <false/>
    <key>systemImageName</key>
    <string>NSActionTemplate</string>
    <key>useAutomaticInputType</key>
    <false/>
    <key>workflowTypeIdentifier</key>
    <string>com.apple.Automator.servicesMenu</string>
  </dict>
</dict>
</plist>
`;
}

function linuxDesktopIconName(execPath, icon) {
  if (typeof icon === 'string' && icon.trim() !== '') return icon.trim();
  const name = typeof execPath === 'string' ? basename(execPath) : '';
  return name !== '' ? name : 'heluo-forge-enterprise';
}

/** A Kylin/Peony action .desktop file (`Type=Action`, `%F` paths). */
export function kylinActionFile({ kind, execPath, icon }) {
  const isFolder = kind === 'folder';
  const name = isFolder ? '小原 Work 作为工作区打开' : '小原 Work 打开并对话';
  const tooltip = isFolder ? '把小原 Work 的工作区切到所选目录并开始对话' : '在小原 Work 的新对话中引用所选文件';
  return `[Desktop Entry]
Type=Action
Name=${name}
Tooltip=${tooltip}
Profiles=${isFolder ? 'directory' : 'file'};
Targets=${isFolder ? 'directory' : 'file'};
TargetLocation=true
Icon=${linuxDesktopIconName(execPath, icon)}
Exec=${quoteDesktopExec(execPath)} --heluo-action ${kind} %F
`;
}

/** A UOS dde-file-manager extension menu file. */
export function uosMenuFile({ kind, execPath, icon }) {
  const isFolder = kind === 'folder';
  const name = isFolder ? '小原 Work 作为工作区打开' : '小原 Work 打开并对话';
  return `[Desktop Entry]
Type=Action
Name=${name}
Icon=${linuxDesktopIconName(execPath, icon)}
Exec=${quoteDesktopExec(execPath)} --heluo-action ${kind} %F
X-DFM-MenuTypes=${isFolder ? 'SingleDir' : 'SingleFile'};
`;
}

/**
 * Resolve what this machine's integration consists of: files to write, commands
 * to run, paths to remove and commands that clean registrations up. A file is
 * `{ path, content }`; a command is `{ command, args }`.
 */
export function planIntegration({ platform, flavor, execPath, appBundlePath, homeDir = homedir(), env = process.env }) {
  if (platform === 'win32') {
    const keys = [WINDOWS_FILE_KEY, WINDOWS_FOLDER_KEY, WINDOWS_FOLDER_BACKGROUND_KEY];
    return {
      files: [],
      commands: [
        ...emitWindowsEntries({ action: 'file', key: WINDOWS_FILE_KEY, execPath, label: CONTEXT_MENU_LABEL, placeholder: '%1' }),
        ...emitWindowsEntries({ action: 'folder', key: WINDOWS_FOLDER_KEY, execPath, label: CONTEXT_MENU_FOLDER_LABEL, placeholder: '%1' }),
        ...emitWindowsEntries({ action: 'folder', key: WINDOWS_FOLDER_BACKGROUND_KEY, execPath, label: CONTEXT_MENU_FOLDER_LABEL, placeholder: '%V' }),
      ],
      // A marker alone cannot prove the user's registry still holds the keys; a
      // lightweight query repairs keys removed by cleanup tools on the next start.
      verifyCommands: keys.map((key) => ({ command: 'reg.exe', args: ['query', key] })),
      removePaths: [],
      removalCommands: keys.flatMap(emitWindowsRemoval),
    };
  }
  if (platform === 'darwin') {
    const services = join(homeDir, 'Library', 'Services');
    const removePaths = [
      join(services, MAC_FILE_WORKFLOW),
      join(services, MAC_FOLDER_WORKFLOW),
    ];
    const removalCommands = [{ command: '/System/Library/CoreServices/pbs', args: ['-update'] }];
    if (typeof appBundlePath !== 'string' || appBundlePath === '') {
      return { files: [], commands: [], removePaths, removalCommands };
    }
    return {
      files: [
        {
          path: join(services, MAC_FILE_WORKFLOW, 'Contents', 'Info.plist'),
          content: workflowInfoPlist({ identifier: 'com.heluo.forge.context-action.file', label: '小原 Work：打开并对话', kind: 'file' }),
        },
        {
          path: join(services, MAC_FILE_WORKFLOW, 'Contents', 'document.wflow'),
          content: workflowDocument({ kind: 'file', bundlePath: appBundlePath }),
        },
        {
          path: join(services, MAC_FOLDER_WORKFLOW, 'Contents', 'Info.plist'),
          content: workflowInfoPlist({ identifier: 'com.heluo.forge.context-action.folder', label: '小原 Work：作为工作区打开', kind: 'folder' }),
        },
        {
          path: join(services, MAC_FOLDER_WORKFLOW, 'Contents', 'document.wflow'),
          content: workflowDocument({ kind: 'folder', bundlePath: appBundlePath }),
        },
      ],
      commands: removalCommands,
      removePaths,
      removalCommands,
    };
  }
  if (platform === 'linux') {
    const resolved = flavor ?? detectLinuxFlavor(env);
    const kylinActions = join(homeDir, '.local', 'share', 'file-manager', 'actions');
    const uosMenu = join(homeDir, '.local', 'share', 'deepin', 'dde-file-manager', 'oem-menuextensions');
    // A removal clears both flavors so switching desktops leaves no stale entries.
    const removePaths = [
      join(kylinActions, KYLIN_FILE_ACTION),
      join(kylinActions, KYLIN_FOLDER_ACTION),
      join(uosMenu, UOS_FILE_MENU),
      join(uosMenu, UOS_FOLDER_MENU),
    ];
    if (resolved === 'kylin') {
      return {
        files: [
          { path: join(kylinActions, KYLIN_FILE_ACTION), content: kylinActionFile({ kind: 'file', execPath }) },
          { path: join(kylinActions, KYLIN_FOLDER_ACTION), content: kylinActionFile({ kind: 'folder', execPath }) },
        ],
        commands: [],
        removePaths,
        removalCommands: [],
      };
    }
    if (resolved === 'uos') {
      return {
        files: [
          { path: join(uosMenu, UOS_FILE_MENU), content: uosMenuFile({ kind: 'file', execPath }) },
          { path: join(uosMenu, UOS_FOLDER_MENU), content: uosMenuFile({ kind: 'folder', execPath }) },
        ],
        commands: [],
        removePaths,
        removalCommands: [],
      };
    }
    return { files: [], commands: [], removePaths, removalCommands: [] };
  }
  return { files: [], commands: [], removePaths: [], removalCommands: [] };
}

function readMarker(path) {
  if (typeof path !== 'string' || path === '') return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return parsed?.schema === INTEGRATION_SCHEMA ? parsed : null;
  } catch {
    return null;
  }
}

function fileMatches(file) {
  try {
    return readFileSync(file.path, 'utf8') === file.content;
  } catch {
    return false;
  }
}

/**
 * The install/remove runner used by the shell at start and by packaging hooks.
 * Every side effect outside this module goes through `exec` (or `execAsync`),
 * and every file root through the injected `homeDir`/`userDataDir`.
 */
export function createDesktopIntegration({
  platform,
  execPath,
  appBundlePath,
  flavor,
  userDataDir,
  homeDir = homedir(),
  env = process.env,
  exec = defaultExec,
  execAsync = defaultExecAsync,
} = {}) {
  const markerPath = typeof userDataDir === 'string' && userDataDir !== '' ? join(userDataDir, INTEGRATION_MARKER) : null;
  const context = { platform, flavor, execPath, appBundlePath, homeDir, env };

  function failureOf(command, error) {
    return { command, status: typeof error?.status === 'number' ? error.status : null };
  }

  function runCommands(commands) {
    const failures = [];
    for (const { command, args } of commands) {
      try {
        const result = exec(command, args);
        if (result?.status !== 0) failures.push({ command, status: result?.status ?? null });
      } catch (error) {
        failures.push(failureOf(command, error));
      }
    }
    return failures;
  }

  async function runCommandsAsync(commands) {
    const failures = [];
    for (const { command, args } of commands) {
      try {
        const result = await execAsync(command, args);
        if (result?.status !== 0) failures.push({ command, status: result?.status ?? null });
      } catch (error) {
        failures.push(failureOf(command, error));
      }
    }
    return failures;
  }

  function markerMatches(plan, fingerprint) {
    const marker = readMarker(markerPath);
    return marker?.fingerprint === fingerprint && plan.files.every(fileMatches);
  }

  function verifyCommandsSync(plan) {
    for (const { command, args } of plan.verifyCommands ?? []) {
      try {
        if (exec(command, args)?.status !== 0) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  async function verifyCommandsAsync(plan) {
    for (const { command, args } of plan.verifyCommands ?? []) {
      try {
        if ((await execAsync(command, args))?.status !== 0) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  function writeFiles(plan) {
    for (const file of plan.files) {
      if (fileMatches(file)) continue;
      mkdirSync(dirname(file.path), { recursive: true });
      writeFileSync(file.path, file.content, { mode: 0o644 });
    }
  }

  function writeMarker(fingerprint) {
    if (markerPath === null) return;
    mkdirSync(dirname(markerPath), { recursive: true });
    writeFileSync(markerPath, `${JSON.stringify({
      schema: INTEGRATION_SCHEMA,
      fingerprint,
      platform: platform ?? null,
      flavor: flavor ?? (platform === 'linux' ? detectLinuxFlavor(env) : null),
    }, null, 2)}\n`, { mode: 0o600 });
  }

  function unsupported(plan) {
    return plan.files.length === 0 && plan.commands.length === 0;
  }

  /** Write entries when missing or changed; a current marker means nothing is touched. */
  function ensure() {
    const plan = planIntegration(context);
    if (unsupported(plan)) return { changed: false, status: 'unsupported' };
    const fingerprint = fingerprintOf(context);
    if (markerMatches(plan, fingerprint) && verifyCommandsSync(plan)) {
      return { changed: false, status: 'current' };
    }
    writeFiles(plan);
    const failures = runCommands(plan.commands);
    if (failures.length === 0) writeMarker(fingerprint);
    return { changed: true, status: failures.length === 0 ? 'installed' : 'partial', failures };
  }

  /** The same registration without blocking the caller's thread on external commands. */
  async function ensureAsync() {
    const plan = planIntegration(context);
    if (unsupported(plan)) return { changed: false, status: 'unsupported' };
    const fingerprint = fingerprintOf(context);
    if (markerMatches(plan, fingerprint) && await verifyCommandsAsync(plan)) {
      return { changed: false, status: 'current' };
    }
    writeFiles(plan);
    const failures = await runCommandsAsync(plan.commands);
    if (failures.length === 0) writeMarker(fingerprint);
    return { changed: true, status: failures.length === 0 ? 'installed' : 'partial', failures };
  }

  /** Remove every entry written by any flavor of this platform and the marker. */
  function remove() {
    const plan = planIntegration(context);
    for (const target of plan.removePaths) rmSync(target, { recursive: true, force: true });
    const failures = runCommands(plan.removalCommands);
    if (markerPath !== null) rmSync(markerPath, { force: true });
    return { changed: true, status: failures.length === 0 ? 'removed' : 'partial', failures };
  }

  return { ensure, ensureAsync, remove };
}

/** The marker path under the shell's user data directory. */
export function integrationMarkerPath(userDataDir) {
  return join(userDataDir, INTEGRATION_MARKER);
}
