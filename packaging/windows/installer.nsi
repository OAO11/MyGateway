Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"
!include "..\..\build\cache\webview2-payload.nsh"
!ifndef VERSION
 !define VERSION "0.4.3"
!endif
!define PRODUCT "My Gateway"
!define REGKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\MyGatewayGo"
Name "${PRODUCT}"
OutFile "..\..\release\My-Gateway-Setup-${VERSION}-win-x64.exe"
InstallDir "$EXEDIR\MyGateway"
InstallDirRegKey HKCU "${REGKEY}" "InstallLocation"
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor /SOLID lzma
SetCompressorDictSize 32
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductName" "My Gateway Setup"
VIAddVersionKey /LANG=1033 "FileDescription" "My Gateway Desktop Installer"
VIAddVersionKey /LANG=1033 "FileVersion" "${VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "My Gateway contributors"
!define MUI_ICON "..\..\frontend\public\assets\icon.ico"
!define MUI_UNICON "..\..\frontend\public\assets\icon.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\MyGateway.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "..\..\LICENSE"
!define MUI_DIRECTORYPAGE_TEXT_TOP "程序、运行库、SQLite 数据库和缓存将保存在此目录。请选择有写入权限的目录，例如 D:\Apps\MyGateway。卸载会保留 data。"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"
Var VerifyMode
Var RegisterMode

Function .onInit
 ${IfNot} ${RunningX64}
  MessageBox MB_ICONSTOP "此安装包需要 64 位 Windows。"
  Abort
 ${EndIf}
 SetShellVarContext current
 SetRegView 64
 StrCpy $VerifyMode "0"
 ${GetParameters} $0
 ClearErrors
 ${GetOptions} $0 "/VERIFYONLY" $1
 ${IfNot} ${Errors}
  StrCpy $VerifyMode "1"
 ${EndIf}
FunctionEnd

Function .onVerifyInstDir
 ; Refuse a drive root and existing unrelated application directories.
 ${GetRoot} "$INSTDIR" $0
 ${If} "$INSTDIR" == "$0\"
  Abort
 ${EndIf}
 IfFileExists "$INSTDIR\MyGateway.exe" 0 directory_ok
 IfFileExists "$INSTDIR\mygateway-go.install" directory_ok
 MessageBox MB_ICONSTOP "此目录存在其他 My Gateway 程序，请选择新的安装目录。"
 Abort
 directory_ok:
FunctionEnd

Section "My Gateway" Main
 Call .onVerifyInstDir
 SetShellVarContext current
 SetRegView 64
 StrCpy $RegisterMode "1"
 ${If} $VerifyMode == "1"
  StrCpy $RegisterMode "0"
 ${EndIf}
 SetOutPath "$INSTDIR"
 SetOverwrite on
 File "..\..\build\bin\MyGateway.exe"
 File "..\..\LICENSE"
 File "..\..\README.md"
 File "..\..\build\bin\THIRD-PARTY-NOTICES.txt"
 SetOutPath "$INSTDIR\runtime"
 File "..\..\build\bin\runtime\node.exe"
 File "..\..\build\bin\runtime\LICENSE.node.txt"
 File "..\..\build\bin\runtime\webview2-manifest.json"
 !insertmacro InstallWebView2
 CreateDirectory "$INSTDIR\data"
 SetOutPath "$INSTDIR"
 WriteINIStr "$INSTDIR\mygateway-go.install" "Install" "Directory" "$INSTDIR"
 WriteINIStr "$INSTDIR\mygateway-go.install" "Install" "Registered" "$RegisterMode"
 WriteUninstaller "$INSTDIR\Uninstall.exe"
 ${If} $RegisterMode == "1"
  ; Remove the previous display name only when upgrading this registered install.
  ReadRegStr $0 HKCU "${REGKEY}" "InstallLocation"
  ${If} $0 == "$INSTDIR"
   Delete "$SMPROGRAMS\My Gateway (Go).lnk"
   Delete "$DESKTOP\My Gateway (Go).lnk"
  ${EndIf}
  CreateShortcut "$SMPROGRAMS\${PRODUCT}.lnk" "$INSTDIR\MyGateway.exe"
  CreateShortcut "$DESKTOP\${PRODUCT}.lnk" "$INSTDIR\MyGateway.exe"
  WriteRegStr HKCU "${REGKEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${REGKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${REGKEY}" "Publisher" "My Gateway"
  WriteRegStr HKCU "${REGKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${REGKEY}" "DisplayIcon" "$INSTDIR\MyGateway.exe,0"
  WriteRegStr HKCU "${REGKEY}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegStr HKCU "${REGKEY}" "QuietUninstallString" '$\"$INSTDIR\Uninstall.exe$\" /S'
  WriteRegDWORD HKCU "${REGKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${REGKEY}" "NoRepair" 1
 ${EndIf}
SectionEnd

Section "Uninstall"
 SetShellVarContext current
 SetRegView 64
 ReadINIStr $0 "$INSTDIR\mygateway-go.install" "Install" "Directory"
 ${If} $0 != "$INSTDIR"
  MessageBox MB_ICONSTOP "安装目录校验失败，未删除任何文件。"
  Abort
 ${EndIf}
 ReadINIStr $RegisterMode "$INSTDIR\mygateway-go.install" "Install" "Registered"
 ; Named payload only. Never recursively delete an installation or data tree.
 ClearErrors
 Delete "$INSTDIR\MyGateway.exe"
 ${If} ${Errors}
  MessageBox MB_ICONSTOP "请先从托盘退出 My Gateway，再运行卸载。"
  Abort
 ${EndIf}
 Delete "$INSTDIR\runtime\node.exe"
 Delete "$INSTDIR\runtime\LICENSE.node.txt"
 Delete "$INSTDIR\runtime\webview2-manifest.json"
 !insertmacro UninstallWebView2
 RMDir "$INSTDIR\runtime"
 Delete "$INSTDIR\LICENSE"
 Delete "$INSTDIR\README.md"
 Delete "$INSTDIR\THIRD-PARTY-NOTICES.txt"
 ${If} $RegisterMode == "1"
  ReadRegStr $0 HKCU "${REGKEY}" "InstallLocation"
  ${If} $0 == "$INSTDIR"
   Delete "$SMPROGRAMS\${PRODUCT}.lnk"
   Delete "$DESKTOP\${PRODUCT}.lnk"
   DeleteRegKey HKCU "${REGKEY}"
   ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "MyGatewayGo"
   ${If} $0 == '$\"$INSTDIR\MyGateway.exe$\" --hidden'
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "MyGatewayGo"
   ${ElseIf} $0 == '$INSTDIR\MyGateway.exe --hidden'
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "MyGatewayGo"
   ${EndIf}
  ${EndIf}
 ${EndIf}
 Delete "$INSTDIR\mygateway-go.install"
 Delete "$INSTDIR\Uninstall.exe"
 RMDir "$INSTDIR"
SectionEnd
