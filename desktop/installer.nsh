; Extra steps for the Windows uninstaller (electron-builder's nsis.include).
; Your shelf, settings and log in %APPDATA%\Nightscreen\data stay, so a
; reinstall picks up where you left off.

!macro customUnInstall
  ; The unpacked server is a cache of what the installer shipped: remove it
  ; (the next version unpacks its own on first run).
  ${if} $installMode == "all"
    SetShellVarContext current
  ${endif}
  RMDir /r "$APPDATA\${PRODUCT_NAME}\runtime"
  ${if} $installMode == "all"
    SetShellVarContext all
  ${endif}

  ; An update runs the old uninstaller too; keep "Start at login" then.
  ${ifNot} ${isUpdated}
    ; app.setLoginItemSettings names the value after the AppUserModelId.
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "io.github.idkwherekevinis.nightscreen"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "io.github.idkwherekevinis.nightscreen"
  ${endif}
!macroend
