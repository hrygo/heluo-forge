; electron-builder invokes this while the resources still exist.
!macro customUnInstall
  ${IfNot} ${isUpdated}
    ${If} $installMode == "CurrentUser"
    ${AndIfNot} ${UAC_IsAdmin}
    ${AndIf} ${FileExists} "$INSTDIR\resources\enterprise-assets\installer\cli-registration.mjs"
    ${AndIf} ${FileExists} "$INSTDIR\resources\primary-runtime\dependencies\node\bin\node.exe"
      ClearErrors
      ExecWait '"$INSTDIR\resources\primary-runtime\dependencies\node\bin\node.exe" "$INSTDIR\resources\enterprise-assets\installer\init-enterprise-plugin.mjs" --unregister-cli --profile heluo-desktop --registration-node "$INSTDIR\resources\primary-runtime\dependencies\node\bin\node.exe"' $R0
      ${If} ${Errors}
      ${OrIf} $R0 != 0
        DetailPrint "Heluo Forge CLI registration could not be removed."
        MessageBox MB_OK|MB_ICONEXCLAMATION "命令行工具清理失败。请结束正在使用此工具的进程，检查当前用户的 Path 权限，然后重试卸载。" /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend
