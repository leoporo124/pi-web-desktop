!macro customFinishPage
  !ifndef HIDE_RUN_AFTER_FINISH
    Function PiWebStartApp
      ${If} ${isUpdated}
        StrCpy $1 "--updated"
      ${Else}
        StrCpy $1 ""
      ${EndIf}
      # The install is complete. Shell's unelevation/WaitForInputIdle handoff
      # must not leave a frozen finish page on screen while the app starts.
      HideWindow
      ClearErrors
      ${IfNot} ${UAC_IsAdmin}
        # No shell broker or shortcut resolution is needed at user integrity.
        Exec '"$appExe" $1'
        ${If} ${Errors}
          MessageBox MB_OK|MB_ICONEXCLAMATION "$(launchFailed)"
        ${EndIf}
      ${Else}
        # Preserve Explorer's user token after an all-users/elevated install.
        ${StdUtils.ExecShellAsUser} $0 "$appExe" "open" "$1"
        ${If} $0 != "ok"
          MessageBox MB_OK|MB_ICONEXCLAMATION "$(launchFailed)"
        ${EndIf}
      ${EndIf}
    FunctionEnd
    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "PiWebStartApp"
  !endif
  !insertmacro MUI_PAGE_FINISH
!macroend

LangString launchFailed 2052 "Pi Web 已安装完成。自动启动失败，请从开始菜单打开 Pi Web。"
LangString launchFailed 1033 "Pi Web is installed. Please open Pi Web from the Start menu."
