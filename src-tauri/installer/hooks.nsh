!include LogicLib.nsh

; Asks a running copy to save its flight and leave, before the installer would close it by force.
; Then waits until Windows lets go of the file: 15 seconds at most.
!macro FF_QUIT
  Push $0
  Push $1
  ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --quit'
    ${For} $1 1 60
      ClearErrors
      FileOpen $0 "$INSTDIR\${MAINBINARYNAME}.exe" a
      ${IfNot} ${Errors}
        FileClose $0
        ${ExitFor}
      ${EndIf}
      Sleep 250
    ${Next}
    ClearErrors
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro FF_QUIT
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro FF_QUIT
!macroend

; The app registers its name for notifications itself.
!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\AppUserModelId\${BUNDLEID}"
!macroend
