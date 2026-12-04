; electron-builder invokes this while the resources still exist.
!macro customUnInstall
  ${IfNot} ${isUpdated}
    ${If} $installMode == "CurrentUser"
    ${AndIfNot} ${UAC_IsAdmin}
    ${AndIf} ${FileExists} "$INSTDIR\resources\enterprise-assets\installer\cli-registration.mjs"
    ${AndIf} ${FileExists} "$INSTDIR\resources\primary-runtime\dependencies\node\bin\node.exe"
      ExecWait '"$INSTDIR\resources\primary-runtime\dependencies\node\bin\node.exe" "$INSTDIR\resources\enterprise-assets\installer\init-enterprise-plugin.mjs" --unregister-cli --profile heluo-desktop --registration-node "$INSTDIR\resources\primary-runtime\dependencies\node\bin\node.exe"' $R0
      ${If} $R0 != 0
        DetailPrint "Heluo Forge CLI registration could not be removed."
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend
