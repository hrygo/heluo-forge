/**
 * The NSIS installer extracts its application package straight into the
 * installation directory using 7za.exe, each file written once.
 *
 * electron-builder 26's stock installer extracts the package into a directory
 * under the plugins directory (`%TEMP%`) first, then copies every file from
 * there into the installation directory, so that an app holding its files does
 * not end up half overwritten. For an app of thousands of files that writes
 * each file twice and deletes it once. Moreover, the stock `Nsis7z::Extract`
 * plugin is single-threaded, pumps UI callbacks per file, and discards its
 * return code without setting the error flag.
 *
 * This module is preloaded into the electron-builder process
 * (`node --import <this file> <electron-builder> …`) by
 * `scripts/build-desktop-installer.mjs`, for the Windows target only. It wraps
 * `NsisTarget.prototype.computeFinalScript`, swapping the stock
 * `installSection.nsh` for a copy whose `extractUsing7za` macro embeds
 * electron-builder's own `7za.exe` into `$PLUGINSDIR\heluo-7za.exe` and runs
 * it via `nsExec::ExecToStack` straight into `$INSTDIR`, checking the process
 * exit code and verifying that the application executable and `resources/app.asar`
 * are on disk. In upgrade mode the copied assisted template preserves the
 * registered directory and the install section leaves the other scope alone.
 *
 * Fail-closed: the stock templates must carry the lines this change is anchored
 * to, each exactly once — an electron-builder whose templates changed fails the
 * build here, instead of quietly installing the old way — and the build reads
 * a receipt this module writes when it made the substitution.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/** The receipt's schema: what the build reads back says the extraction was redirected in a script electron-builder assembled. */
export const RECEIPT_SCHEMA = 'heluo-nsis-direct-extract/1';
/** The environment variable that arms the preload: the path of the receipt to write. */
export const RECEIPT_VARIABLE = 'HELUO_NSIS_DIRECT_EXTRACT';
const PATCHED = Symbol.for('heluo.forge.desktop.nsisDirectExtract');
const SELF_COPY_LINE = '      !insertmacro copyFile "$EXEPATH" "$LOCALAPPDATA\\${APP_INSTALLER_STORE_FILE}"';
const ASSISTED_INCLUDE = '!include "assistedInstaller.nsh"';
const ALLOW_ONLY_ONE_INCLUDE = '!include "allowOnlyOneInstallerInstance.nsh"';
const DIRECTORY_CALLBACK = [
  '    Function instFilesPre',
  '      ${StrContains} $0 "${APP_FILENAME}" $INSTDIR',
  '      ${If} $0 == ""',
  '        StrCpy $INSTDIR "$INSTDIR\\${APP_FILENAME}"',
  '      ${endIf}',
  '    FunctionEnd',
].join('\n');
const PRIMARY_SCOPE_UNINSTALL = '!insertmacro uninstallOldVersion SHELL_CONTEXT';
const HANDLE_PRIMARY_UNINSTALL = '!insertmacro handleUninstallResult SHELL_CONTEXT';
const INSTALL_APPLICATION_FILES = '!insertmacro installApplicationFiles';
const UNINSTALLER_WRITE_LINE = '  File "/oname=${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"';
const START_APP_MACRO = '!macro doStartApp\n';
const REGISTRY_ADD_INSTALL_INFO = '!insertmacro registryAddInstallInfo';
const SECONDARY_SCOPE_UNINSTALL = [
  '${if} $installMode == "all"',
  '  !insertmacro uninstallOldVersion HKEY_CURRENT_USER',
  '  !insertmacro handleUninstallResult HKEY_CURRENT_USER',
  '${endIf}',
].join('\n');

/** Thrown when the stock templates are not what this change is anchored to. */
export class TemplateChangedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TemplateChangedError';
    this.code = 'TEMPLATE_CHANGED';
  }
}

/** Thrown when the 7-Zip binary required by the installer cannot be resolved. */
export class InstallerLayoutError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InstallerLayoutError';
    this.code = 'INSTALLER_LAYOUT';
  }
}

const occurrences = (text, part) => text.split(part).length - 1;

/**
 * `text` with its one `before` replaced by `after`; anything but exactly one is a template this change is
 * not anchored to. `after` is passed as a function: it carries paths, and a `$` in a path is not a marker.
 */
function replaceOnce(text, before, after, where) {
  const found = occurrences(text, before);
  if (found !== 1) {
    throw new TemplateChangedError(`${where}: expected exactly one ${JSON.stringify(before)}, found ${found}; electron-builder's NSIS templates changed`);
  }
  return text.replace(before, () => after);
}

/**
 * The section refuses to compile without the 7-Zip binary path. NSIS takes a
 * constant that was never defined for an empty one and warns, which would make
 * `File` fail or embed nothing.
 *
 * @returns {string}[] NSIS source, for the front of the macro
 */
export function sevenZipGuard() {
  return ['!ifndef HELUO_SEVENZIP_PATH', '  !error "7-Zip binary (HELUO_SEVENZIP_PATH) is not defined: the installer cannot extract the package"', '!endif'];
}

/**
 * The stock extraction macro, redefined: embeds `7za.exe` into `$PLUGINSDIR`
 * and extracts the package straight into `$INSTDIR` via `nsExec::ExecToStack`,
 * checking both the 7-Zip exit code and that key files are on disk.
 *
 * Needs `${HELUO_SEVENZIP_PATH}` defined before the section that expands it.
 *
 * @returns {string} NSIS source, to be placed where the stock macro is already defined
 */
export function directExtractMacro() {
  return [
    ...sevenZipGuard(),
    '; Each file is written once: straight into the installation directory via 7za.exe, not extracted under the plugins directory and copied from there.',
    '; nsExec::ExecToStack runs 7za.exe without a console window and pushes exit code then output onto the stack.',
    '!macroundef extractUsing7za',
    '!macro extractUsing7za FILE',
    '  ; Inside a macro __LINE__ is the dotted call-chain line number and differs per expanded line; capture it once so the jump target and label agree.',
    '  !define HELUO_EXTRACT_ID ${__LINE__}',
    '  ClearErrors',
    '  InitPluginsDir',
    '  File "/oname=$PLUGINSDIR\\heluo-7za.exe" "${HELUO_SEVENZIP_PATH}"',
    '  SetOutPath "$INSTDIR"',
    '  Push $R2',
    '  StrCpy $R2 0',
    '  ${Do}',
    '    IntOp $R2 $R2 + 1',
    '    IntOp $heluoExtractAttempts $heluoExtractAttempts + 1',
    '    !insertmacro heluoTick $heluoAttemptStart',
    '    nsExec::ExecToStack \'"$PLUGINSDIR\\heluo-7za.exe" x -y -bd -bb0 "-o$INSTDIR\\." "${FILE}"\'',
    '    Pop $R0',
    '    Pop $R1',
    '    !insertmacro heluoAddElapsed $heluoExtractMs $heluoAttemptStart',
    '    ${if} $heluoExtractExitCodes == ""',
    '      StrCpy $heluoExtractExitCodes "$R0"',
    '    ${else}',
    '      StrCpy $heluoExtractExitCodes "$heluoExtractExitCodes,$R0"',
    '    ${endif}',
    '    StrCpy $heluoExtractExitCodes $heluoExtractExitCodes 120',
    '    ${if} $R0 != "0"',
    '      DetailPrint $R1',
    '      ${if} $R2 < 4',
    '        Sleep 1000',
    '      ${else}',
    '        ; Initial attempt plus three automatic retries before asking the user.',
    '        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(decompressionFailed)$\\n$\\n[$R0] $R1" /SD IDCANCEL IDRETRY heluoRetryExtract_${HELUO_EXTRACT_ID}',
    '        ; MessageBox pushes no return value here; restore the saved register before leaving.',
    '        Pop $R2',
    '        !insertmacro heluoWriteInstallTiming "extract_${HELUO_EXTRACT_ID}" "extract" "false"',
    '        SetErrorLevel 2',
    '        Quit',
    '        heluoRetryExtract_${HELUO_EXTRACT_ID}:',
    '        Sleep 500',
    '      ${endif}',
    '    ${else}',
    '      ${ExitDo}',
    '    ${endif}',
    '  ${Loop}',
    '  Pop $R2',
    '  ; What the package holds has to be on disk: the application, and the archive its code lives in.',
    '  ${ifnot} ${FileExists} "$INSTDIR\\${APP_EXECUTABLE_FILENAME}"',
    '  ${orifnot} ${FileExists} "$INSTDIR\\resources\\app.asar"',
    '    MessageBox MB_OK|MB_ICONEXCLAMATION "$(decompressionFailed)$\\n$\\n$INSTDIR\\${APP_EXECUTABLE_FILENAME}$\\n$INSTDIR\\resources\\app.asar" /SD IDOK',
    '    !insertmacro heluoWriteInstallTiming "missing_${HELUO_EXTRACT_ID}" "missing-files" "false"',
    '    SetErrorLevel 2',
    '    Quit',
    '  ${endif}',
    '  !undef HELUO_EXTRACT_ID',
    '!macroend',
  ].join('\n');
}

/**
 * Time the embedded application archive as the installer writes it out of
 * itself into `$PLUGINSDIR`, before 7za unpacks it into `$INSTDIR`. The three
 * stock macros are redefined after the include that defines them, each around
 * the one `File` instruction it carries.
 *
 * @returns {string} NSIS source, to be placed after the helpers include and
 *   before the section expands `installApplicationFiles`
 */
export function archiveWriteMacros() {
  return [
    '; Time the embedded archive written out of the installer into $PLUGINSDIR.',
    ...[['x64_app_files', '64', 'APP_64'], ['arm64_app_files', 'arm64', 'APP_ARM64'], ['ia32_app_files', '32', 'APP_32']]
      .flatMap(([macro, arch, define]) => [
        `!macroundef ${macro}`,
        `!macro ${macro}`,
        '  !insertmacro heluoTick $heluoAttemptStart',
        `  File /oname=$PLUGINSDIR\\app-${arch}.\${COMPRESSION_METHOD} "\${${define}}"`,
        '  !insertmacro heluoAddElapsed $heluoArchiveMs $heluoAttemptStart',
        '!macroend',
      ]),
  ].join('\n');
}

/**
 * The process check the stock templates expand before installing. Checking
 * with the in-process nsProcess plugin first avoids spawning cmd, tasklist and
 * find when the application is not running. An upgrade detected by the
 * installed registry record (or the updater's --updated flag) closes the
 * current user's instance automatically: graceful exit first, then a forced
 * kill filtered to the current user, without an interactive prompt. Only a
 * fresh installation asks before closing a running application. Instances of
 * other users are never touched.
 *
 * @returns {string} NSIS source, included before allowOnlyOneInstallerInstance.nsh
 */
export function processCheckMacro() {
  return [
    '; Define customCheckAppRunning before allowOnlyOneInstallerInstance.nsh sees it.',
    '; The uninstaller keeps the stock check: a manual uninstall asks before closing a running app.',
    '!ifndef BUILD_UNINSTALLER',
    '!include "nsProcess.nsh"',
    '!include "getProcessInfo.nsh"',
    'Var pid',
    '!macro heluoFindAppByUser RESULT',
    '  !ifdef INSTALL_MODE_PER_ALL_USERS',
    '    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" ${RESULT}',
    '  !else',
    '    nsExec::Exec `"$SYSDIR\\cmd.exe" /c tasklist /FI "USERNAME eq %USERNAME%" /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO csv | "$SYSDIR\\find.exe" "${APP_EXECUTABLE_FILENAME}"`',
    '    Pop ${RESULT}',
    '  !endif',
    '!macroend',
    '!macro heluoKillApp RESULT',
    '  !ifdef INSTALL_MODE_PER_ALL_USERS',
    '    nsExec::Exec `"$SYSDIR\\taskkill.exe" /t /im "${APP_EXECUTABLE_FILENAME}" /fi "PID ne $pid"`',
    '  !else',
    '    ReadEnvStr $R2 USERNAME',
    '    nsExec::Exec `"$SYSDIR\\taskkill.exe" /t /im "${APP_EXECUTABLE_FILENAME}" /fi "PID ne $pid" /fi "USERNAME eq $R2"`',
    '  !endif',
    '  Pop ${RESULT}',
    '!macroend',
    '!macro heluoForceKillApp RESULT',
    '  !ifdef INSTALL_MODE_PER_ALL_USERS',
    '    nsExec::Exec `"$SYSDIR\\taskkill.exe" /t /f /im "${APP_EXECUTABLE_FILENAME}" /fi "PID ne $pid"`',
    '  !else',
    '    ReadEnvStr $R2 USERNAME',
    '    nsExec::Exec `"$SYSDIR\\taskkill.exe" /t /f /im "${APP_EXECUTABLE_FILENAME}" /fi "PID ne $pid" /fi "USERNAME eq $R2"`',
    '  !endif',
    '  Pop ${RESULT}',
    '!macroend',
    '!macro heluoWaitForProcessExit MAX_MS',
    '  StrCpy $R1 0',
    '  ${Do}',
    '    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0',
    '    ${If} $R0 != 0',
    '      ${ExitDo}',
    '    ${EndIf}',
    '    ${If} $R1 >= ${MAX_MS}',
    '      ${ExitDo}',
    '    ${EndIf}',
    '    Sleep 50',
    '    IntOp $R1 $R1 + 50',
    '  ${Loop}',
    '!macroend',
    '!macro customCheckAppRunning',
    '  StrCpy $heluoProcessPrompted "false"',
    '  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0',
    '  ${If} $R0 == 0',
    '    ${GetProcessInfo} 0 $pid $1 $2 $3 $4',
    '    ${If} $3 != "${APP_EXECUTABLE_FILENAME}"',
    '      StrCpy $heluoProcessUpgrade "false"',
    '      ${If} ${isUpdated}',
    '        StrCpy $heluoProcessUpgrade "true"',
    '      ${Else}',
    '        ReadRegStr $R9 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation',
    '        ${If} $R9 == ""',
    '          ReadRegStr $R9 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString',
    '        ${EndIf}',
    '        ${If} $R9 != ""',
    '          StrCpy $heluoProcessUpgrade "true"',
    '        ${EndIf}',
    '      ${EndIf}',
    '      ${If} $heluoProcessUpgrade == "true"',
    '        !insertmacro heluoWaitForProcessExit 300',
    '      ${Else}',
    '        StrCpy $heluoProcessPrompted "true"',
    '        !insertmacro heluoTick $heluoAttemptStart',
    '        MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK heluoStopProcess',
    '        Quit',
    '      ${EndIf}',
    '    ${EndIf}',
    '  ${EndIf}',
    '  ${If} $R0 == 0',
    '    heluoStopProcess:',
    '    ${If} $heluoProcessPrompted == "true"',
    '    ${AndIf} $heluoProcessPromptCounted != "true"',
    '      !insertmacro heluoAddElapsed $heluoProcessPromptMs $heluoAttemptStart',
    '      StrCpy $heluoProcessPromptCounted "true"',
    '    ${EndIf}',
    '    DetailPrint `Closing running "${PRODUCT_NAME}"...`',
    '    !insertmacro heluoKillApp $R0',
    '    !insertmacro heluoWaitForProcessExit 500',
    '    ${If} $R0 == 0',
    '      !insertmacro heluoForceKillApp $R0',
    '      !insertmacro heluoWaitForProcessExit 1000',
    '    ${EndIf}',
    '    ${If} $R0 == 0',
    '      ; nsProcess also sees instances of other users: the per-user check guards the fallback.',
    '      !insertmacro heluoFindAppByUser $R0',
    '      ${If} $R0 == 0',
    '        !insertmacro heluoForceKillApp $R0',
    '        !insertmacro heluoWaitForProcessExit 500',
    '        !insertmacro heluoFindAppByUser $R0',
    '        ${If} $R0 == 0',
    '          StrCpy $heluoProcessPrompted "true"',
    '          !insertmacro heluoTick $heluoAttemptStart',
    '          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY heluoRetryCloseProcess',
    '          Quit',
    '          heluoRetryCloseProcess:',
    '          !insertmacro heluoAddElapsed $heluoProcessPromptMs $heluoAttemptStart',
    '          Goto heluoStopProcess',
    '        ${EndIf}',
    '      ${EndIf}',
    '    ${EndIf}',
    '  ${EndIf}',
    '!macroend',
    '!endif',
  ].join('\n');
}

/** Timing and receipt macros for the install section: the installer measures itself, with no external polling. */
function installTimingMacros() {
  return [
    '!macro heluoTick OUT',
    '  Push $R3',
    "  System::Call 'kernel32::GetTickCount()i .R3'",
    '  StrCpy ${OUT} $R3',
    '  Pop $R3',
    '!macroend',
    '!macro heluoLap OUT',
    '  Push $R3',
    '  Push $R4',
    "  System::Call 'kernel32::GetTickCount()i .R3'",
    '  IntOp $R4 $R3 - $heluoPhaseStart',
    '  StrCpy ${OUT} $R4',
    '  Pop $R4',
    '  Pop $R3',
    '!macroend',
    '!macro heluoAddElapsed TOTAL START',
    '  Push $R3',
    '  Push $R4',
    "  System::Call 'kernel32::GetTickCount()i .R3'",
    '  IntOp $R4 $R3 - ${START}',
    '  IntOp ${TOTAL} ${TOTAL} + $R4',
    '  Pop $R4',
    '  Pop $R3',
    '!macroend',
    '!macro heluoInstallTimingInit',
    '  !insertmacro heluoTick $heluoInstallStart',
    '  StrCpy $heluoProcessCheckMs 0',
    '  StrCpy $heluoProcessPrompted "false"',
    '  StrCpy $heluoProcessPromptCounted "false"',
    '  StrCpy $heluoProcessPromptMs 0',
    '  StrCpy $heluoProcessUpgrade "false"',
    '  StrCpy $heluoOldUninstallMs 0',
    '  StrCpy $heluoOldDirMoved "false"',
    '  StrCpy $heluoCarryMs 0',
    '  StrCpy $heluoMoveMs 0',
    '  StrCpy $heluoResidualMs 0',
    '  StrCpy $heluoArchiveMs 0',
    '  StrCpy $heluoUninstallerMs 0',
    '  StrCpy $heluoExtractMs 0',
    '  StrCpy $heluoInstallFilesMs 0',
    '  StrCpy $heluoFinalizeMs 0',
    '  StrCpy $heluoExtractAttempts 0',
    '  StrCpy $heluoExtractExitCodes ""',
    '!macroend',
    '!macro heluoWriteInstallTiming ID STAGE OK',
    '  ClearErrors',
    '  !insertmacro heluoTick $heluoNow',
    '  IntOp $heluoTotalMs $heluoNow - $heluoInstallStart',
    '  StrCpy $heluoDrive "$INSTDIR" 2',
    '  CreateDirectory "$INSTDIR\\resources"',
    '  Delete "$INSTDIR\\resources\\install-timing.json.tmp"',
    '  ClearErrors',
    '  FileOpen $heluoFile "$INSTDIR\\resources\\install-timing.json.tmp" w',
    '  IfErrors heluoTimingWriteFail_${ID}',
    "  FileWrite $heluoFile '{$\\r$\\n'",
    '  FileWrite $heluoFile \'  "schema": "heluo-install-timing/1",$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "ok": ${OK},$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "failedStage": "${STAGE}",$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "drive": "$heluoDrive",$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "totalMs": $heluoTotalMs,$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "processCheckMs": $heluoProcessCheckMs,$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "processPrompted": $heluoProcessPrompted,$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "processPromptMs": $heluoProcessPromptMs,$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "oldUninstallMs": $heluoOldUninstallMs,$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "oldDirMoved": $heluoOldDirMoved,$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "carryMs": $heluoCarryMs,$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "moveMs": $heluoMoveMs,$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "residualMs": $heluoResidualMs,$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "archiveMs": $heluoArchiveMs,$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "extractMs": $heluoExtractMs,$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "uninstallerMs": $heluoUninstallerMs,$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "installFilesMs": $heluoInstallFilesMs,$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "finalizeMs": $heluoFinalizeMs,$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "extractAttempts": $heluoExtractAttempts,$\\r$\\n\'',
    '  FileWrite $heluoFile \'  "extractExitCodes": "$heluoExtractExitCodes"$\\r$\\n\'',
    "  FileWrite $heluoFile '}$\\r$\\n'",
    '  FileClose $heluoFile',
    '  Delete "$INSTDIR\\resources\\install-timing.json"',
    '  Rename "$INSTDIR\\resources\\install-timing.json.tmp" "$INSTDIR\\resources\\install-timing.json"',
    '  heluoTimingWriteFail_${ID}:',
    '  ClearErrors',
    '!macroend',
  ].join('\n');
}

function installTimingSectionStart() {
  return [
    'Var /GLOBAL heluoInstallStart',
    'Var /GLOBAL heluoPhaseStart',
    'Var /GLOBAL heluoNow',
    'Var /GLOBAL heluoProcessCheckMs',
    'Var /GLOBAL heluoProcessPrompted',
    'Var /GLOBAL heluoProcessPromptCounted',
    'Var /GLOBAL heluoProcessPromptMs',
    'Var /GLOBAL heluoProcessUpgrade',
    'Var /GLOBAL heluoOldUninstallMs',
    'Var /GLOBAL heluoOldDirMoved',
    'Var /GLOBAL heluoCarryMs',
    'Var /GLOBAL heluoMoveMs',
    'Var /GLOBAL heluoResidualMs',
    'Var /GLOBAL heluoArchiveMs',
    'Var /GLOBAL heluoUninstallerMs',
    'Var /GLOBAL heluoMoveOk',
    'Var /GLOBAL heluoExtractMs',
    'Var /GLOBAL heluoInstallFilesMs',
    'Var /GLOBAL heluoFinalizeMs',
    'Var /GLOBAL heluoExtractAttempts',
    'Var /GLOBAL heluoExtractExitCodes',
    'Var /GLOBAL heluoAttemptStart',
    'Var /GLOBAL heluoFile',
    'Var /GLOBAL heluoDrive',
    'Var /GLOBAL heluoTotalMs',
    '!insertmacro heluoInstallTimingInit',
  ].join('\n');
}

/** Stage the old tgz files outside the directory that the previous uninstaller removes. */
function carryArchivesMacros() {
  return [
    '!macro heluoCopyArchiveFailed',
    '  MessageBox MB_OK|MB_ICONEXCLAMATION "Could not preserve the previous enterprise plugin archives. Check available space and permissions before retrying." /SD IDOK',
    '  SetErrorLevel 2',
    '  Quit',
    '!macroend',
    '!macro heluoCarryArchives MODE FROM TO ROLE',
    '  ${If} ${FileExists} "${FROM}\\${ROLE}-plugin\\heluo-forge-${ROLE}-*.tgz"',
    '    ClearErrors',
    '    CreateDirectory "${TO}\\${ROLE}-plugin"',
    '    ${If} ${Errors}',
    '      !insertmacro heluoCopyArchiveFailed',
    '    ${EndIf}',
    '    FindFirst $R8 $R9 "${FROM}\\${ROLE}-plugin\\heluo-forge-${ROLE}-*.tgz"',
    '    ${Do}',
    '      ${If} ${Errors}',
    '        ${ExitDo}',
    '      ${EndIf}',
    '      ${IfNot} ${FileExists} "${TO}\\${ROLE}-plugin\\$R9"',
    '        !if "${MODE}" == "copy"',
    '          Delete "${TO}\\${ROLE}-plugin\\$R9.copying"',
    '          ClearErrors',
    '          System::Call \'kernel32::CopyFileW(w "${FROM}\\${ROLE}-plugin\\$R9", w "${TO}\\${ROLE}-plugin\\$R9.copying", i 1) i.r0\'',
    '          ${If} $0 == 0',
    '            SetErrors',
    '          ${Else}',
    '            Rename "${TO}\\${ROLE}-plugin\\$R9.copying" "${TO}\\${ROLE}-plugin\\$R9"',
    '          ${EndIf}',
    '        !else',
    '          Rename "${FROM}\\${ROLE}-plugin\\$R9" "${TO}\\${ROLE}-plugin\\$R9"',
    '        !endif',
    '        ${If} ${Errors}',
    '          FindClose $R8',
    '          !insertmacro heluoCopyArchiveFailed',
    '        ${EndIf}',
    '      ${EndIf}',
    '      FindNext $R8 $R9',
    '    ${Loop}',
    '    FindClose $R8',
    '    ClearErrors',
    '  ${EndIf}',
    '!macroend',
  ].join('\n');
}

/** Move the previous installation aside by renaming its top-level entries, and schedule the old tree's removal off the critical path. */
function oldDirectoryMacros() {
  return [
    '!macro heluoMoveOldInstallAside',
    '  StrCpy $heluoOldDirMoved "false"',
    '  ${If} $heluoPreviousInstallDir != ""',
    '  ${AndIf} ${FileExists} "$heluoPreviousInstallDir\\*.*"',
    '    ${If} ${FileExists} "$heluoPreviousInstallDir.heluo-old\\*.*"',
    '      !insertmacro heluoTick $heluoAttemptStart',
    '      RMDir /r "$heluoPreviousInstallDir.heluo-old"',
    '      !insertmacro heluoAddElapsed $heluoResidualMs $heluoAttemptStart',
    '    ${EndIf}',
    '    ${IfNot} ${FileExists} "$heluoPreviousInstallDir.heluo-old\\*.*"',
    '      ClearErrors',
    '      !insertmacro heluoTick $heluoAttemptStart',
    '      CreateDirectory "$heluoPreviousInstallDir.heluo-old"',
    '      ${IfNot} ${Errors}',
    '        FindFirst $R8 $R9 "$heluoPreviousInstallDir\\*.*"',
    '        StrCpy $heluoMoveOk "true"',
    '        ${Do}',
    '          ${If} ${Errors}',
    '            ${ExitDo}',
    '          ${EndIf}',
    '          ${If} $R9 != "."',
    '          ${AndIf} $R9 != ".."',
    '          ${AndIf} $R9 != "${UNINSTALL_FILENAME}"',
    '          ${AndIf} $R9 != "${APP_EXECUTABLE_FILENAME}"',
    '            ClearErrors',
    '            Rename "$heluoPreviousInstallDir\\$R9" "$heluoPreviousInstallDir.heluo-old\\$R9"',
    '            ${If} ${Errors}',
    '              StrCpy $heluoMoveOk "false"',
    '              ${ExitDo}',
    '            ${EndIf}',
    '          ${EndIf}',
    '          FindNext $R8 $R9',
    '        ${Loop}',
    '        FindClose $R8',
    '        ${If} $heluoMoveOk == "true"',
    '          StrCpy $heluoOldDirMoved "true"',
    '        ${Else}',
    '          FindFirst $R8 $R9 "$heluoPreviousInstallDir.heluo-old\\*.*"',
    '          ${Do}',
    '            ${If} ${Errors}',
    '              ${ExitDo}',
    '            ${EndIf}',
    '            ${If} $R9 != "."',
    '            ${AndIf} $R9 != ".."',
    '              ClearErrors',
    '              Rename "$heluoPreviousInstallDir.heluo-old\\$R9" "$heluoPreviousInstallDir\\$R9"',
    '            ${EndIf}',
    '            FindNext $R8 $R9',
    '          ${Loop}',
    '          FindClose $R8',
    '        ${EndIf}',
    '      ${EndIf}',
    '      !insertmacro heluoAddElapsed $heluoMoveMs $heluoAttemptStart',
    '    ${EndIf}',
    '  ${EndIf}',
    '  ClearErrors',
    '!macroend',
    '!macro heluoScheduleOldInstallCleanup',
    '  ${If} $heluoPreviousInstallDir != ""',
    '  ${AndIf} ${FileExists} "$heluoPreviousInstallDir.heluo-old\\*.*"',
    '    ClearErrors',
    '    ExecShell "open" "$SYSDIR\\cmd.exe" \'/c rmdir /s /q "$heluoPreviousInstallDir.heluo-old"\' SW_HIDE',
    '    ClearErrors',
    '  ${EndIf}',
    '!macroend',
  ].join('\n');
}

/**
 * The stock `include/installer.nsh` without copying the 200+ MB setup
 * executable into `$LOCALAPPDATA` (no update feed is shipped).
 *
 * @param {string} helpers the stock `include/installer.nsh`, as `readStockTemplates` reads it
 * @returns {string} the adapted helpers
 * @throws {TemplateChangedError} when the self-copy line is missing or repeated
 */
export function adaptInstallerHelpers(helpers) {
  const withoutSelfCopy = replaceOnce(
    helpers,
    SELF_COPY_LINE,
    '      ; Skipped: this installer ships no update feed, so do not copy itself into $LOCALAPPDATA.',
    'include/installer.nsh',
  );
  const withUninstallerTiming = replaceOnce(
    withoutSelfCopy,
    UNINSTALLER_WRITE_LINE,
    `  !insertmacro heluoTick $heluoAttemptStart\n${UNINSTALLER_WRITE_LINE}\n  !insertmacro heluoAddElapsed $heluoUninstallerMs $heluoAttemptStart`,
    'include/installer.nsh',
  );
  return `${withUninstallerTiming}\n${carryArchivesMacros()}\n${oldDirectoryMacros()}\n${installTimingMacros()}\n`;
}

/**
 * The stock `installSection.nsh` with the extraction macro redefined right
 * after the include that defines it, and before the section expands it.
 *
 * @param {string} section the stock `installSection.nsh`, as `readStockTemplates` reads it
 * @param {{helpersInclude?: string}} [options] path to the adapted `installer.nsh`
 * @returns {string} the adapted section
 * @throws {TemplateChangedError} when its first include is not where it was
 */
export function adaptInstallSection(section, { helpersInclude } = {}) {
  const include = '!include installer.nsh\n';
  const targetInclude = helpersInclude === undefined ? include : `!include "${helpersInclude}"\n`;
  const withExtraction = replaceOnce(section, include, `${targetInclude}${directExtractMacro()}\n${archiveWriteMacros()}\n${installTimingSectionStart()}\n`, 'installSection.nsh');
  const withProcessCheckTiming = replaceOnce(withExtraction,
    '  ${ifNot} ${UAC_IsInnerInstance}\n    !insertmacro CHECK_APP_RUNNING\n  ${endif}',
    '  ${ifNot} ${UAC_IsInnerInstance}\n    !insertmacro heluoTick $heluoPhaseStart\n    !insertmacro CHECK_APP_RUNNING\n    !insertmacro heluoLap $heluoProcessCheckMs\n  ${endif}',
    'installSection.nsh');
  const sameScope = replaceOnce(withProcessCheckTiming, SECONDARY_SCOPE_UNINSTALL,
    '; Leave installations in another scope in place.', 'installSection.nsh');
  const recoveryKey = '${INSTALL_REGISTRY_KEY}.heluo-archives';
  const originalAssets = '$heluoPreviousInstallDir\\resources\\enterprise-assets';
  const adjacentAssets = '$heluoPreviousInstallDir\\enterprise-assets';
  const saved = '$heluoPreviousInstallDir.heluo-archives';
  const savedAdjacent = saved + '\\adjacent';
  const retain = (mode, from, to) => ['enterprise', 'engineering']
    .map((role) => `!insertmacro heluoCarryArchives ${mode} "${from}" "${to}" ${role}`);
  const beforeUninstall = [
    'Var /GLOBAL heluoPreviousInstallDir',
    'ReadRegStr $heluoPreviousInstallDir SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation',
    '${If} $heluoPreviousInstallDir == ""',
    '  ReadRegStr $R7 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString',
    '  !ifdef UNINSTALL_REGISTRY_KEY_2',
    '    ${If} $R7 == ""',
    '      ReadRegStr $R7 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY_2}" UninstallString',
    '    ${EndIf}',
    '  !endif',
    '  !insertmacro GetInQuotes $R6 "$R7"',
    '  ${If} $R6 != ""',
    '    Push $R6',
    '    Call GetFileParent',
    '    Pop $heluoPreviousInstallDir',
    '  ${EndIf}',
    '${EndIf}',
    '${If} $heluoPreviousInstallDir == ""',
    '  ReadRegStr $heluoPreviousInstallDir SHELL_CONTEXT "' + recoveryKey + '" InstallLocation',
    '  ${If} $heluoPreviousInstallDir == ""',
    '    StrCpy $heluoPreviousInstallDir "$INSTDIR"',
    '  ${EndIf}',
    '${Else}',
    '  ClearErrors',
    '  WriteRegStr SHELL_CONTEXT "' + recoveryKey + '" InstallLocation "$heluoPreviousInstallDir"',
    '  ${If} ${Errors}',
    '    !insertmacro heluoCopyArchiveFailed',
    '  ${EndIf}',
    '${EndIf}',
    'ClearErrors',
    '!insertmacro heluoTick $heluoAttemptStart',
    ...retain('copy', originalAssets, saved),
    ...retain('copy', adjacentAssets, savedAdjacent),
    '!insertmacro heluoAddElapsed $heluoCarryMs $heluoAttemptStart',
    '!insertmacro heluoMoveOldInstallAside',
    '!insertmacro heluoTick $heluoPhaseStart',
    PRIMARY_SCOPE_UNINSTALL,
  ].join('\n');
  const withBackup = replaceOnce(sameScope, PRIMARY_SCOPE_UNINSTALL, beforeUninstall, 'installSection.nsh');
  const withUninstallTiming = replaceOnce(withBackup, HANDLE_PRIMARY_UNINSTALL,
    `${HANDLE_PRIMARY_UNINSTALL}\n!insertmacro heluoLap $heluoOldUninstallMs`, 'installSection.nsh');
  const afterExtract = [
    '!insertmacro heluoTick $heluoPhaseStart',
    `  ${INSTALL_APPLICATION_FILES}`,
    '  !insertmacro heluoLap $heluoInstallFilesMs',
    '!insertmacro heluoTick $heluoAttemptStart',
    ...retain('restore', saved, originalAssets),
    ...retain('restore', savedAdjacent, adjacentAssets),
    '!insertmacro heluoAddElapsed $heluoCarryMs $heluoAttemptStart',
    'RMDir "' + savedAdjacent + '\\enterprise-plugin"',
    'RMDir "' + savedAdjacent + '\\engineering-plugin"',
    'RMDir "' + savedAdjacent + '"',
    `RMDir "${saved}\\enterprise-plugin"`,
    `RMDir "${saved}\\engineering-plugin"`,
    `RMDir "${saved}"`,
    'DeleteRegValue SHELL_CONTEXT "' + recoveryKey + '" InstallLocation',
    'DeleteRegKey /ifempty SHELL_CONTEXT "' + recoveryKey + '"',
    'ClearErrors',
  ].join('\n');
  const withExtract = replaceOnce(withUninstallTiming, INSTALL_APPLICATION_FILES, afterExtract, 'installSection.nsh');
  const withFinalizeStart = replaceOnce(withExtract, REGISTRY_ADD_INSTALL_INFO, `!insertmacro heluoTick $heluoAttemptStart\n${REGISTRY_ADD_INSTALL_INFO}`, 'installSection.nsh');
  const endOfInstall = [
    '!insertmacro heluoAddElapsed $heluoFinalizeMs $heluoAttemptStart',
    '!insertmacro heluoWriteInstallTiming success none true',
    '!insertmacro heluoScheduleOldInstallCleanup',
    'ClearErrors',
    START_APP_MACRO,
  ].join('\n');
  return replaceOnce(withFinalizeStart, START_APP_MACRO, endOfInstall, 'installSection.nsh');
}

function adaptAssistedInstaller(assisted) {
  // An upgrade skipped the directory page and already has the registered $INSTDIR.
  const [start, ...body] = DIRECTORY_CALLBACK.split('\n');
  const end = body.pop();
  const guarded = [
    start,
    '      ${IfNot} ${isUpdated}',
    ...body.map((line) => `  ${line}`),
    '      ${EndIf}',
    end,
  ].join('\n');
  return replaceOnce(assisted, DIRECTORY_CALLBACK, guarded, 'assistedInstaller.nsh');
}

/**
 * The stock templates this change is anchored to, with line endings as LF.
 *
 * @param {string} templates electron-builder's `templates/nsis`
 * @returns {{installer: string, section: string, helpers: string, extract: string, assisted: string}} the stock installer, section and include files
 */
export function readStockTemplates(templates) {
  const read = (name) => readFileSync(join(templates, ...name.split('/')), 'utf8').replaceAll('\r\n', '\n');
  return {
    installer: read('installer.nsi'), section: read('installSection.nsh'), assisted: read('assistedInstaller.nsh'),
    helpers: read('include/installer.nsh'), extract: read('include/extractAppPackage.nsh'),
  };
}

/**
 * Whether the stock templates still carry what this change relies on: the
 * section includes the helpers that define the extraction macro before it
 * expands the installation of the application files, which reaches the macro
 * once, for the one archive; and the installer includes the section once.
 *
 * @param {ReturnType<readStockTemplates>} stock
 * @throws {TemplateChangedError} naming the file whose line is missing or repeated
 */
export function checkStockTemplates(stock) {
  replaceOnce(stock.section, '!include installer.nsh\n', '', 'installSection.nsh');
  replaceOnce(stock.section, INSTALL_APPLICATION_FILES, '', 'installSection.nsh');
  replaceOnce(stock.section, PRIMARY_SCOPE_UNINSTALL, '', 'installSection.nsh');
  replaceOnce(stock.section, HANDLE_PRIMARY_UNINSTALL, '', 'installSection.nsh');
  replaceOnce(stock.section, SECONDARY_SCOPE_UNINSTALL, '', 'installSection.nsh');
  replaceOnce(stock.section, '  ${ifNot} ${UAC_IsInnerInstance}\n    !insertmacro CHECK_APP_RUNNING\n  ${endif}', '', 'installSection.nsh');
  replaceOnce(stock.section, START_APP_MACRO, '', 'installSection.nsh');
  replaceOnce(stock.section, REGISTRY_ADD_INSTALL_INFO, '', 'installSection.nsh');
  replaceOnce(stock.assisted, DIRECTORY_CALLBACK, '', 'assistedInstaller.nsh');
  replaceOnce(stock.helpers, '!include "extractAppPackage.nsh"', '', 'include/installer.nsh');
  replaceOnce(stock.helpers, '!insertmacro extractEmbeddedAppPackage', '', 'include/installer.nsh');
  replaceOnce(stock.helpers, SELF_COPY_LINE, '', 'include/installer.nsh');
  replaceOnce(stock.helpers, UNINSTALLER_WRITE_LINE, '', 'include/installer.nsh');
  replaceOnce(stock.extract, '!macro extractUsing7za FILE', '', 'include/extractAppPackage.nsh');
  replaceOnce(stock.extract, '!insertmacro extractUsing7za "$PLUGINSDIR\\app-$packageArch.7z"', '', 'include/extractAppPackage.nsh');
  replaceOnce(stock.installer, ALLOW_ONLY_ONE_INCLUDE, '', 'installer.nsi');
  replaceOnce(stock.installer, '!include "installSection.nsh"', '', 'installer.nsi');
  replaceOnce(stock.installer, ASSISTED_INCLUDE, '', 'installer.nsi');
}

/**
 * The NSIS script electron-builder assembled, with the section it includes
 * swapped for the adapted copy and `HELUO_SEVENZIP_PATH` defined at the top.
 *
 * @param {string} script what `computeFinalScript` returned
 * @param {{templates: string, directory: string, sevenZipPath: string}} input `templates` is electron-builder's `templates/nsis`;
 *   `directory` takes the adapted copy; `sevenZipPath` is the Windows `7za.exe` binary to embed
 * @returns {string} the script to compile
 * @throws {TemplateChangedError} when the stock templates or the script are not what this change is anchored to,
 *   {InstallerLayoutError} when `sevenZipPath` is missing or blank; nothing is written in either case
 */
export function withDirectExtraction(script, { templates, directory, sevenZipPath }) {
  if (typeof sevenZipPath !== 'string' || sevenZipPath.trim() === '') {
    throw new InstallerLayoutError(`7-Zip binary path is ${JSON.stringify(sevenZipPath)}, not a non-empty path`);
  }
  const stock = readStockTemplates(templates);
  checkStockTemplates(stock);
  const withSection = replaceOnce(script, '!include "installSection.nsh"', `!include "${join(directory, 'installSection.nsh')}"`, 'the NSIS script');
  const processCheckPath = join(directory, 'process-check.nsh');
  const withProcessCheck = replaceOnce(withSection, ALLOW_ONLY_ONE_INCLUDE, `!include "${processCheckPath}"\n${ALLOW_ONLY_ONE_INCLUDE}`, 'the NSIS script');
  const assistedPath = join(directory, 'assistedInstaller.nsh');
  const adapted = replaceOnce(withProcessCheck, ASSISTED_INCLUDE, `!include "${assistedPath}"`, 'the NSIS script');
  const helpersPath = join(directory, 'installer.nsh');
  const helpers = adaptInstallerHelpers(stock.helpers);
  const section = adaptInstallSection(stock.section, { helpersInclude: helpersPath });
  mkdirSync(directory, { recursive: true });
  writeFileSync(helpersPath, helpers);
  writeFileSync(processCheckPath, processCheckMacro());
  writeFileSync(join(directory, 'installSection.nsh'), section);
  writeFileSync(assistedPath, adaptAssistedInstaller(stock.assisted));
  return `!define HELUO_SEVENZIP_PATH "${sevenZipPath}"\n${adapted}`;
}

/**
 * Write the receipt: the extraction was redirected in a script electron-builder assembled.
 *
 * @param {string} path
 * @param {{sevenZipPath: string}} input
 */
export function writeInstallerReceipt(path, { sevenZipPath }) {
  mkdirSync(dirname(path), { recursive: true });
  const receipt = {
    schema: RECEIPT_SCHEMA,
    extraction: 'direct',
    extractor: '7za',
    skipSelfCopy: true,
    stockMacro: 'extractUsing7za',
    destination: '$INSTDIR',
    onDisk: ['${APP_EXECUTABLE_FILENAME}', 'resources/app.asar'],
    sevenZipPath,
  };
  writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`);
}

/**
 * The receipt of the redirected extraction, or null when there is none that says so.
 *
 * @param {string} path
 * @returns {{schema: string, extraction: 'direct'}|null}
 */
export function readInstallerReceipt(path) {
  let receipt;
  try {
    receipt = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
  return receipt?.schema === RECEIPT_SCHEMA && receipt.extraction === 'direct' ? receipt : null;
}

/**
 * Resolve the Windows `7za.exe` binary from `7zip-bin` (via `builder-util`) so
 * the NSIS installer embeds the pinned Windows executable regardless of host OS.
 *
 * @param {NodeJS.Require} requireFromBuilder
 * @returns {Promise<string>}
 */
export async function resolveWindowsSevenZip(requireFromBuilder) {
  try {
    const builderUtilRequire = createRequire(requireFromBuilder.resolve('builder-util/package.json'));
    const sevenZipBinDir = dirname(builderUtilRequire.resolve('7zip-bin/package.json'));
    const winSevenZip = join(sevenZipBinDir, 'win', 'x64', '7za.exe');
    if (existsSync(winSevenZip)) return winSevenZip;
  } catch {
    // Fall back to builder-util's platform helper below.
  }
  const sevenZip = await requireFromBuilder('builder-util').getPath7za();
  if (typeof sevenZip !== 'string' || !existsSync(sevenZip)) {
    throw new InstallerLayoutError(`7-Zip binary could not be resolved (${JSON.stringify(sevenZip)})`);
  }
  return sevenZip;
}

/**
 * Wrap electron-builder's assembly of the NSIS script so that the section the
 * script includes extracts straight into the installation directory via `7za.exe`.
 * Loading it twice wraps once.
 *
 * @param {{builderEntry: string, receipt: string}} input `builderEntry` is electron-builder's CLI, whose dependencies are resolved the way its own requires are; `receipt` is written when a script was redirected
 * @returns {Function} the wrapper, installed as `NsisTarget.prototype.computeFinalScript`
 */
export function installDirectExtraction({ builderEntry, receipt }) {
  // pnpm reaches packages through links: the entry's real path is where its dependencies resolve, as its own requires do.
  const require = createRequire(realpathSync(builderEntry));
  // The package entry initializes the platform classes before their mutually dependent leaves.
  require('app-builder-lib');
  const templates = join(dirname(require.resolve('app-builder-lib/package.json')), 'templates', 'nsis');
  const { NsisTarget } = require('app-builder-lib/out/targets/nsis/NsisTarget.js');
  const prototype = NsisTarget.prototype;
  if (typeof prototype[PATCHED] === 'function') return prototype[PATCHED];

  let cachedSevenZip;
  const assemble = prototype.computeFinalScript;
  const wrapper = async function computeFinalScript(source, isInstaller, archs) {
    const script = await assemble.call(this, source, isInstaller, archs);
    if (cachedSevenZip === undefined) {
      cachedSevenZip = await resolveWindowsSevenZip(require);
    }
    const redirected = withDirectExtraction(script, { templates, directory: dirname(receipt), sevenZipPath: cachedSevenZip });
    writeInstallerReceipt(receipt, { sevenZipPath: cachedSevenZip });
    return redirected;
  };
  Object.defineProperty(prototype, PATCHED, { value: wrapper, configurable: true });
  prototype.computeFinalScript = wrapper;
  return wrapper;
}

const receipt = process.env[RECEIPT_VARIABLE];
if (receipt !== undefined && process.argv[1] !== undefined) {
  try {
    installDirectExtraction({ builderEntry: process.argv[1], receipt });
  } catch (error) {
    process.stderr.write(`INSTALLER_EXTRACTION_NOT_REDIRECTED: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
