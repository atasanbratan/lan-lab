; LanLab Student NSIS hooks (bundle.windows.nsis.installerHooks).
; The externalBin sidecar is installed as $INSTDIR\lanlab-studentd.exe (target triple stripped).

!macro NSIS_HOOK_PREINSTALL
  ; upgrade over a running install: the service keeps lanlab-studentd.exe open (fails harmlessly on a fresh install)
  nsExec::Exec 'net stop LanLabStudent'
  Pop $0
  Sleep 1000
!macroend

!macro NSIS_HOOK_POSTINSTALL
  nsExec::Exec 'netsh advfirewall firewall delete rule name="LanLab Student"'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall delete rule name="LanLab Student Service"'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="LanLab Student" dir=in action=allow enable=yes profile=any program="$INSTDIR\${MAINBINARYNAME}.exe"'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="LanLab Student Service" dir=in action=allow enable=yes profile=any program="$INSTDIR\lanlab-studentd.exe"'
  Pop $0
  ; creates (or updates) and starts the LanLabStudent service
  nsExec::ExecToLog '"$INSTDIR\lanlab-studentd.exe" install'
  Pop $0
  ${If} $0 != "0"
    MessageBox MB_ICONEXCLAMATION "The LanLab Student service could not be installed (code $0)." /SD IDOK
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; stops and deletes the service before its files are removed
  nsExec::ExecToLog '"$INSTDIR\lanlab-studentd.exe" uninstall'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall delete rule name="LanLab Student"'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall delete rule name="LanLab Student Service"'
  Pop $0
!macroend
