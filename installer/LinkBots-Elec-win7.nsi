; LinkBots-Elec-win7 installer: a per-user install, silent with /S, no dialogs in silent mode.
; The app tree (dist\stage\app) is the whole payload: engine, shell and the DSH Win7 runtime.
Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"

!define PRODUCT "LinkBots-Elec-win7"
!define PRODUCT_NAME "LinkBots"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\LinkBots-Elec-win7"
; The program itself is LinkBots; only this install (folder, registry key, shortcuts' target) is
; named after the build, so it can live beside another LinkBots install without colliding.
!define APP_EXE "LinkBots.exe"

Name "${PRODUCT}"
OutFile "..\dist\LinkBots-Setup.exe"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\LinkBots-Elec-win7"
InstallDirRegKey HKCU "Software\LinkBots-Elec-win7" "InstallDir"
SetCompressor /SOLID lzma
ShowInstDetails show
ShowUninstDetails show
AutoCloseWindow true

VIProductVersion "0.1.0.0"
VIAddVersionKey /LANG=2052 "ProductName" "${PRODUCT}"
VIAddVersionKey /LANG=2052 "FileDescription" "LinkBots 的 Electron 版 Windows 7 桌面壳安装程序"
VIAddVersionKey /LANG=2052 "FileVersion" "0.1.0"
VIAddVersionKey /LANG=2052 "ProductVersion" "0.1.0"
VIAddVersionKey /LANG=2052 "LegalCopyright" "bobowsh"

!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

; Silent mode (/S) shows no window and no dialog: failures surface as exit codes only.
SilentInstall silent
SilentUnInstall silent

; The installer must not read the previous InstallDir itself: `/D=<dir>` has to win over it, and it
; is applied after .onInit, so an override here would silently install into the old folder instead.
; An upgrade still lands in the same place, because InstallDirRegKey supplies that default.

; The uninstaller starts with the script's default InstallDir, not with the folder this copy was
; installed into (a /D install would then delete nothing). Take it from the registry the installer
; wrote; the Uninstall section removes that key afterwards.
Function un.onInit
  ReadRegStr $0 HKCU "Software\LinkBots-Elec-win7" "InstallDir"
  ${If} $0 != ""
    StrCpy $INSTDIR $0
  ${EndIf}
FunctionEnd

Section "Install"
  SetOutPath "$INSTDIR"
  ; A running copy would hold its executables open: stop it (and the Host it started) first.
  ; The helper ships inside app\ and matches processes by full path, never by image name: another
  ; LinkBots build may run from elsewhere. (A $TEMP copy is not used: File's /oname wants a file
  ; name, not a path.)
  SetOutPath "$INSTDIR\app"
  File "..\scripts\stop-install-processes.ps1"
  nsExec::Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\app\stop-install-processes.ps1" -InstallDir "$INSTDIR"'
  Pop $0
  Sleep 500

  SetOutPath "$INSTDIR\app"
  File /r "..\dist\stage\app\*.*"
  File "..\scripts\uninstall-cleanup.ps1"

  ; The DSH home is created on first start by the shell itself (src\profile.mjs): it writes the
  ; linkbot profile and seeds app\factory into it. One place, so a dev run and an install behave
  ; the same way.
  WriteRegStr HKCU "Software\LinkBots-Elec-win7" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${PRODUCT_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "0.1.0"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\app\${APP_EXE}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "bobowsh"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\app\uninstall.exe" /S'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\app\uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1

  WriteUninstaller "$INSTDIR\app\uninstall.exe"
  CreateShortCut "$SMPROGRAMS\${PRODUCT_NAME}.lnk" "$INSTDIR\app\${APP_EXE}" "" "$INSTDIR\app\${APP_EXE}" 0
  CreateShortCut "$DESKTOP\${PRODUCT_NAME}.lnk" "$INSTDIR\app\${APP_EXE}" "" "$INSTDIR\app\${APP_EXE}" 0
SectionEnd

Section "Uninstall"
  ; End the shell and every process running out of this install (the Host is a node.exe under app\,
  ; the terminal tools are its children). Other LinkBots installs are matched by path, not by name.
  nsExec::Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\app\stop-install-processes.ps1" -InstallDir "$INSTDIR"'
  Pop $0
  Sleep 800

  Delete "$SMPROGRAMS\${PRODUCT_NAME}.lnk"
  Delete "$DESKTOP\${PRODUCT_NAME}.lnk"
  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "Software\LinkBots-Elec-win7"

  ; The DSH home lives beside app\ ( <install root>\data ), not under %APPDATA%.
  ; NSIS' own recursion gives up on the paths deeper than MAX_PATH inside node_modules (a silent
  ; uninstall then leaves every file behind), so the tree is removed by a helper script with the
  ; \\?\ prefix; the RMDir lines below are the fallback.
  nsExec::Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\app\uninstall-cleanup.ps1" -InstallDir "$INSTDIR"'
  Pop $0
  RMDir /r "$INSTDIR\data"
  RMDir /r "$INSTDIR\app"
  RMDir "$INSTDIR"
SectionEnd
