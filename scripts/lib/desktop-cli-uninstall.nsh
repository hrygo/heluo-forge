; Prevent multiple Windows NSIS installer instances from running concurrently.
!macro customInit
  System::Call 'kernel32::CreateMutex(p 0, i 0, t "Local\HeluoForgeSetup-${APP_GUID}") p .r0 ?e'
  Pop $R0
  ${If} $R0 == 183
    MessageBox MB_OK|MB_ICONEXCLAMATION "小原 Work 安装程序已在运行中，请先完成或关闭当前安装窗口。" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

; Refresh Windows Shell icon cache after installation so taskbar/shortcut icons take effect immediately.
!macro customInstall
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

; electron-builder invokes this while the resources still exist.
!macro customUnInstall
  ; The user-level file-manager context-menu entries point at this executable:
  ; they leave with the app, and stay across an in-place update.
  ${IfNot} ${isUpdated}
    DeleteRegKey HKCU "Software\Classes\*\shell\HeluoWorkContextAction"
    DeleteRegKey HKCU "Software\Classes\Directory\shell\HeluoWorkContextAction"
    DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\HeluoWorkContextAction"
  ${EndIf}
  ${IfNot} ${isUpdated}
    ${If} $installMode == "CurrentUser"
    ${AndIfNot} ${UAC_IsAdmin}
      nsExec::Exec '"$INSTDIR\resources\primary-runtime\dependencies\node\bin\node.exe" "$INSTDIR\resources\cli-maintenance\desktop-cli-unregister.mjs"'
      Pop $R0
      ${If} $R0 != "0"
        DetailPrint "Heluo Forge CLI registration could not be removed."
        MessageBox MB_OK|MB_ICONEXCLAMATION "卸载没能完成。请关闭正在使用命令行工具的终端，再试一次。如果还是卸载不了，请联系管理员。" /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend
