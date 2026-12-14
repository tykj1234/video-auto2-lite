!macro customInstall
  ${If} "$newDesktopLink" != ""
    CreateShortCut "$newDesktopLink" "$appExe" "" "$INSTDIR\resources\icon.ico" 0
  ${EndIf}
  ${If} "$newStartMenuLink" != ""
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$INSTDIR\resources\icon.ico" 0
  ${EndIf}
!macroend

; 卸载时询问是否清理用户数据，避免任务记录、草稿、更新缓存残留在 AppData
!macro customUnInstall
  StrCpy $0 "0"
  IfSilent uninstallCleanupDone
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "是否同时删除本机的用户数据？$\r$\n$\r$\n将删除：$\r$\n  $APPDATA\video-auto2-lite（设置、草稿、任务记录、上传素材）$\r$\n  $LOCALAPPDATA\video-auto2-lite-updater（更新缓存）$\r$\n$\r$\n默认选「否」会保留这些数据，重新安装后可以继续使用。" IDNO uninstallCleanupDone
  StrCpy $0 "1"
  uninstallCleanupDone:
  ${If} $0 == "1"
    RMDir /r "$APPDATA\video-auto2-lite"
    RMDir /r "$LOCALAPPDATA\video-auto2-lite-updater"
  ${EndIf}
!macroend
