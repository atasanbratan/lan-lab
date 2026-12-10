; LanLab Teacher NSIS hooks (bundle.windows.nsis.installerHooks): inbound firewall rule for the app.

!macro NSIS_HOOK_POSTINSTALL
  nsExec::Exec 'netsh advfirewall firewall delete rule name="LanLab Teacher"'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="LanLab Teacher" dir=in action=allow enable=yes profile=any program="$INSTDIR\${MAINBINARYNAME}.exe"'
  Pop $0
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  nsExec::Exec 'netsh advfirewall firewall delete rule name="LanLab Teacher"'
  Pop $0
!macroend
