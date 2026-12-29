; Keep the full, untrimmed converter tree in a precompressed archive. NSIS's
; 32-bit compiler cannot map the raw tree plus the offline WebView2 installer.
!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "Extracting offline document converters (no network required)..."
  RMDir /r "$INSTDIR\tools.pending"
  nsExec::ExecToLog '"$INSTDIR\7za.exe" x -y "-o$INSTDIR\tools.pending" "$INSTDIR\tools.7z"'
  Pop $0
  ${If} $0 != 0
    RMDir /r "$INSTDIR\tools.pending"
    MessageBox MB_OK|MB_ICONSTOP "Could not extract the offline converters (code $0). Check free disk space and permission to write to this folder, then run setup again." /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  IfFileExists "$INSTDIR\tools.pending\LibreOffice\program\soffice.exe" +5 0
    RMDir /r "$INSTDIR\tools.pending"
    MessageBox MB_OK|MB_ICONSTOP "The offline converter archive is incomplete. Download the complete setup again." /SD IDOK
    SetErrorLevel 1
    Abort
  RMDir /r "$INSTDIR\tools"
  ClearErrors
  Rename "$INSTDIR\tools.pending" "$INSTDIR\tools"
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "Could not finish installing document converters. Close Hall Presenter and run setup again." /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  ; Do not retain a second copy of the converter tree on the user's disk.
  Delete "$INSTDIR\tools.7z"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  RMDir /r "$INSTDIR\tools"
  RMDir /r "$INSTDIR\tools.pending"
!macroend
