; Extra install steps for the Umbra installer (included by electron-builder's NSIS script).
; Adds "Open with Umbra" to the Explorer right-click menu for folders, folder backgrounds and files.

!macro customInstall
  ; the app used to be called "Code Editor": drop its old right-click entries
  DeleteRegKey HKCU "Software\Classes\Directory\shell\CodeEditor"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\CodeEditor"
  DeleteRegKey HKCU "Software\Classes\*\shell\CodeEditor"

  WriteRegStr HKCU "Software\Classes\Directory\shell\Umbra" "" "Open with Umbra"
  WriteRegStr HKCU "Software\Classes\Directory\shell\Umbra" "Icon" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  WriteRegStr HKCU "Software\Classes\Directory\shell\Umbra\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%V"'

  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\Umbra" "" "Open with Umbra"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\Umbra" "Icon" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\Umbra\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%V"'

  WriteRegStr HKCU "Software\Classes\*\shell\Umbra" "" "Open with Umbra"
  WriteRegStr HKCU "Software\Classes\*\shell\Umbra" "Icon" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  WriteRegStr HKCU "Software\Classes\*\shell\Umbra\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'

  ; refresh Explorer so the menu entries show up right away
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\Directory\shell\Umbra"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\Umbra"
  DeleteRegKey HKCU "Software\Classes\*\shell\Umbra"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
