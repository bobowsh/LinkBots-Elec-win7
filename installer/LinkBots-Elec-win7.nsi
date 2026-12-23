; LinkBots-Elec-win7 installer: a per-user install. Double-clicked it runs the wizard (the user picks
; the folder); run with /S it installs silently and shows no dialog at all.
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
; The wizard's progress page must not scroll a line per file: the payload is tens of thousands of files
; and the user only needs to know it is working. Errors still stop the run and surface as an exit code.
ShowInstDetails hide
ShowUninstDetails hide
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

; `normal` is what keeps the wizard: the silent flag is then set only by an explicit /S on the command
; line. (`silent` here would mean "always silent, whatever the arguments" and is what a plain
; double-click used to do, so it is named on purpose: a regression must not put it back.)
SilentInstall normal
SilentUnInstall normal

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
  ; A running copy would hold its executables open: stop it (and the Host it started) first. The helper
  ; matches processes by full path, never by image name: another LinkBots build may run from elsewhere.
  SetOutPath "$INSTDIR\app"
  File "..\scripts\stop-install-processes.ps1"
  nsExec::Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\app\stop-install-processes.ps1" -InstallDir "$INSTDIR"'
  Pop $0
  Sleep 500

  ; The whole tree - app\ and the DSH home (data\, seeded at build time with the profile and the
  ; bundled plugins/skills) - arrives as one 7z archive that the 7z.exe travelling inside it unpacks.
  ; NSIS' own File /r was measured to leave some of the DLLs and scripts behind on this tree (helpers
  ; among them), and one archive installs faster than ~28k individual writes.
  SetOutPath "$INSTDIR"
  SetCompress off
  File "..\dist\pack\payload.7z"
  File "..\dist\pack\7z.exe"
  File "..\dist\pack\7z.dll"
  File "..\dist\pack\7z-License.txt"
  SetCompress auto
  ; The payload is unpacked in three passes, because an upgrade has to do two different things at once:
  ;   app\                  the program itself, replaced on every install (-y)
  ;   data\...\node_modules, data\skills
  ;                         the factory plugins and skills that ship with the program; they are
  ;                         replaced too (-y), or a new build's plugin would never reach an existing
  ;                         install (the shell's own seeding only adds files that are missing)
  ;   data\ (rest)          the user's DSH home: written with -aos, which only adds files that are not
  ;                         there yet, so the profile, the user's cordis.patch.yml and files they added
  ;                         survive an upgrade or a reinstall into the same folder
  ; Customisation belongs in the profile's patch layer (cordis.patch.yml), not inside the factory
  ; plugins: those are program files and are replaced as such.
  nsExec::Exec '"$INSTDIR\7z.exe" x "$INSTDIR\payload.7z" "app\*" -o"$INSTDIR" -y -bso0 -bsp0'
  Pop $0
  ; A failed unpack must not count as an install. /S stays dialog-free and reports the exit code only.
  ${If} $0 != "0"
    ${IfNot} ${Silent}
      MessageBox MB_ICONSTOP "安装失败：解压程序文件出错（7z 退出码 $0）。请重新运行安装程序。"
    ${EndIf}
    SetErrorLevel 2
    Abort
  ${EndIf}
  nsExec::Exec '"$INSTDIR\7z.exe" x "$INSTDIR\payload.7z" "data\profiles\linkbot\node_modules\*" "data\skills\*" -o"$INSTDIR" -y -bso0 -bsp0'
  Pop $0
  ${If} $0 != "0"
    ${IfNot} ${Silent}
      MessageBox MB_ICONSTOP "安装失败：更新插件与技能出错（7z 退出码 $0）。请重新运行安装程序。"
    ${EndIf}
    SetErrorLevel 2
    Abort
  ${EndIf}
  nsExec::Exec '"$INSTDIR\7z.exe" x "$INSTDIR\payload.7z" "data\*" -o"$INSTDIR" -aos -bso0 -bsp0'
  Pop $0
  ${If} $0 != "0"
    ${IfNot} ${Silent}
      MessageBox MB_ICONSTOP "安装失败：初始化 DSH 配置目录出错（7z 退出码 $0）。请重新运行安装程序。"
    ${EndIf}
    SetErrorLevel 2
    Abort
  ${EndIf}
  Delete "$INSTDIR\payload.7z"
  Delete "$INSTDIR\7z.exe"
  Delete "$INSTDIR\7z.dll"
  Delete "$INSTDIR\7z-License.txt"
  ${IfNot} ${FileExists} "$INSTDIR\app\${APP_EXE}"
    ; /S must stay dialog-free: the wizard explains, a silent run only reports the exit code.
    ${IfNot} ${Silent}
      MessageBox MB_ICONSTOP "安装失败：解压后找不到 $INSTDIR\app\${APP_EXE}。请重新运行安装程序。"
    ${EndIf}
    SetErrorLevel 2
    Abort
  ${EndIf}
  ${IfNot} ${FileExists} "$INSTDIR\data\profiles\linkbot\package.json"
    ${IfNot} ${Silent}
      MessageBox MB_ICONSTOP "安装失败：无法初始化 DSH 配置目录 $INSTDIR\data。请重新运行安装程序。"
    ${EndIf}
    SetErrorLevel 2
    Abort
  ${EndIf}

  ; The DSH home is prepared at build time and shipped here, so an install is complete before the
  ; first start; the shell re-runs the same idempotent seeding at every start for upgrades.
  WriteRegStr HKCU "Software\LinkBots-Elec-win7" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${PRODUCT_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "0.1.0"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\app\${APP_EXE}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "bobowsh"
  ; The control panel's default action opens the uninstaller's wizard; /S is kept for unattended runs.
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\app\uninstall.exe"'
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
