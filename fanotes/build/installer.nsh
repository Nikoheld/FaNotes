; electron-builder includes build/installer.nsh in the FaNotes NSIS installer.
;
; Uninstalling FaNotes removes the per-user Scheduled Task that runs
; `FaNotes.exe --background-update`. The name matches windowsTaskName() in
; electron/update-scheduler.cjs. An update (`--updated`) runs the previous
; uninstaller too; the task stays then, and the new version refreshes it on
; its next start. The fanotes:// link handler is removed the same way.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ReadEnvStr $0 USERNAME
    nsExec::Exec 'schtasks.exe /Delete /TN "FaNotes Background Update ($0)" /F'
    Pop $0
    ; FaNotes registers fanotes://share/<id> links for this user (setAsDefaultProtocolClient).
    DeleteRegKey HKCU "Software\Classes\fanotes"
  ${endIf}
!macroend
