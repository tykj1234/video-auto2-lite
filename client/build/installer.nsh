!macro customInstall
  ${If} "$newDesktopLink" != ""
    CreateShortCut "$newDesktopLink" "$appExe" "" "$INSTDIR\resources\icon.ico" 0
  ${EndIf}
  ${If} "$newStartMenuLink" != ""
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$INSTDIR\resources\icon.ico" 0
  ${EndIf}
!macroend
