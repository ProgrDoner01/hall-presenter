; EARLY package: PDF and media tools only. Deliberately excludes LibreOffice.
!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "Extracting offline PDF and media tools..."
  RMDir /r "$INSTDIR\tools.pending"
  nsExec::ExecToLog '"$INSTDIR\7za.exe" x -y "-o$INSTDIR\tools.pending" "$INSTDIR\tools.7z"'
  Pop $0
  ${If} $0 != 0
    RMDir /r "$INSTDIR\tools.pending"
    MessageBox MB_OK|MB_ICONSTOP "Could not extract the offline tools (code $0). Check free disk space and permission to write to this folder, then run setup again." /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  IfFileExists "$INSTDIR\tools.pending\pdfinfo.exe" +5 0
    RMDir /r "$INSTDIR\tools.pending"
    MessageBox MB_OK|MB_ICONSTOP "The offline tools archive is incomplete. Download the complete setup again." /SD IDOK
    SetErrorLevel 1
    Abort
  RMDir /r "$INSTDIR\tools"
  ClearErrors
  Rename "$INSTDIR\tools.pending" "$INSTDIR\tools"
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "Could not finish installing offline tools. Close Hall Presenter and run setup again." /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  Delete "$INSTDIR\tools.7z"
!macroend
!macro NSIS_HOOK_PREUNINSTALL
  RMDir /r "$INSTDIR\tools"
  RMDir /r "$INSTDIR\tools.pending"
!macroend
