Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"
!include "..\..\build\cache\webview2-payload.nsh"
!ifndef VERSION
 !define VERSION "0.4.64"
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
!define MUI_DIRECTORYPAGE_TEXT_TOP "请选择可写的独立文件夹，例如 D:\Apps\MyGateway。覆盖升级时，请先从系统托盘退出 My Gateway，再选择原安装目录。"
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE ValidateInstallDirectory
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "卸载程序和运行库。下一步可选择保留供应商、Key、用量和脚本数据。"
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"
; All packaged files are required. Never skip a locked file and register a partial upgrade.
AllowSkipFiles off
LangString RequiredFileWriteError ${LANG_SIMPCHINESE} "无法写入文件：$\r$\n$0$\r$\n$\r$\n如果 My Gateway 正在运行，请等当前请求结束，从系统托盘选择“退出 My Gateway”，再点“重试”。关闭主窗口不会退出。若已退出，请检查文件是否被占用以及目录是否可写。"
LangString RequiredFileWriteError ${LANG_ENGLISH} "Cannot write to:$\r$\n$0$\r$\n$\r$\nIf My Gateway is running, let active requests finish, choose 'Quit My Gateway' from the system tray, then click Retry. Closing the window does not quit. Otherwise, check whether the file is in use and the folder is writable."
FileErrorText "" "$(RequiredFileWriteError)"
Var VerifyMode
Var RegisterMode
Var CleanupFailed
Var KeepData

; Both installation and removal require a dedicated, non-system directory.
!macro CheckInstallDirectory failure
 ${If} "$INSTDIR" == ""
  Goto ${failure}
 ${EndIf}
 System::Call 'kernel32::GetFullPathNameW(w "$INSTDIR", i ${NSIS_MAX_STRLEN}, w .r0, p 0) i .r1'
 ${If} $1 = 0
 ${OrIf} $1 >= ${NSIS_MAX_STRLEN}
  Goto ${failure}
 ${EndIf}
 StrCpy $INSTDIR $0
 ${GetRoot} "$INSTDIR" $0
 ${If} "$INSTDIR" == "$0"
 ${OrIf} "$INSTDIR" == "$0\"
 ${OrIf} "$INSTDIR" == "$WINDIR"
 ${OrIf} "$INSTDIR" == "$SYSDIR"
 ${OrIf} "$INSTDIR" == "$PROGRAMFILES64"
 ${OrIf} "$INSTDIR" == "$PROGRAMFILES32"
 ${OrIf} "$INSTDIR" == "$COMMONFILES64"
 ${OrIf} "$INSTDIR" == "$COMMONFILES32"
 ${OrIf} "$INSTDIR" == "$PROFILE"
 ${OrIf} "$INSTDIR" == "$DESKTOP"
 ${OrIf} "$INSTDIR" == "$DOCUMENTS"
 ${OrIf} "$INSTDIR" == "$APPDATA"
 ${OrIf} "$INSTDIR" == "$LOCALAPPDATA"
 ${OrIf} "$INSTDIR" == "$SMPROGRAMS"
 ${OrIf} "$INSTDIR" == "$TEMP"
  Goto ${failure}
 ${EndIf}
 System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i .r0'
 ${If} $0 <> -1
  IntOp $0 $0 & 0x400
  ${If} $0 != 0
   Goto ${failure}
  ${EndIf}
 ${EndIf}
!macroend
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

; Directory changes and the Browse dialog must never show validation messages.
; Validate only when leaving this page or starting a silent installation.
Function ValidateInstallDirectory
 !insertmacro CheckInstallDirectory unsafe_directory
 IfFileExists "$INSTDIR\mygateway-go.install" existing_install
 ; New installs must not mix application files into an existing directory.
 FindFirst $1 $2 "$INSTDIR\*"
 ${DoWhile} $2 != ""
  ${If} $2 != "."
  ${AndIf} $2 != ".."
   FindClose $1
   Goto nonempty_directory
  ${EndIf}
  FindNext $1 $2
 ${Loop}
 FindClose $1
 Goto directory_ok
 existing_install:
 ReadINIStr $1 "$INSTDIR\mygateway-go.install" "Install" "Directory"
 ${If} $1 == ""
  Goto unsafe_directory
 ${EndIf}
 GetFullPathName $1 "$1"
 ${If} $1 != "$INSTDIR"
  Goto unsafe_directory
 ${EndIf}
 Goto directory_ok
 nonempty_directory:
 MessageBox MB_ICONSTOP "所选文件夹中已有其他文件：$\r$\n$INSTDIR$\r$\n$\r$\n请在该位置新建 MyGateway 文件夹后安装。升级时请选择原安装目录。" /SD IDOK
 SetErrorLevel 2
 Abort
 unsafe_directory:
 MessageBox MB_ICONSTOP "无法安装到此位置：$\r$\n$INSTDIR$\r$\n$\r$\n请选择独立的 MyGateway 文件夹，例如 D:\Apps\MyGateway。" /SD IDOK
 SetErrorLevel 2
 Abort
 directory_ok:
 ; Clear any earlier directory error without overriding NSIS's eventual exit status.
 SetErrorLevel -1
FunctionEnd

Section "My Gateway" Main
 Call ValidateInstallDirectory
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
 ; Upgrades never package, delete, or recreate user databases, keys or scripts.
 ; CreateDirectory is a no-op when the existing data directory is present.
 CreateDirectory "$INSTDIR\data"
 SetOutPath "$INSTDIR"
 WriteINIStr "$INSTDIR\mygateway-go.install" "Install" "Directory" "$INSTDIR"
 WriteINIStr "$INSTDIR\mygateway-go.install" "Install" "Registered" "$RegisterMode"
 WriteUninstaller "$INSTDIR\Uninstall.exe"
 ; Only recognized, inactive update cache is reclaimed; active helpers hold a lease.
 ; The program resolves redirected data roots and never starts the desktop in this mode.
 ExecWait '"$INSTDIR\MyGateway.exe" --cleanup-update-cache' $0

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

; Remove directory links themselves, never their external targets. Keep the
; uninstaller and marker until all other contents have been removed successfully.
Function un.RemoveContents
 Exch $0
 Push $1
 Push $2
 Push $3
 System::Call 'kernel32::GetFileAttributesW(w r0) i .r3'
 ${If} $3 = -1
  StrCpy $CleanupFailed "1"
  Goto remove_done
 ${EndIf}
 IntOp $3 $3 & 0x400
 ${If} $3 == 0
  FindFirst $1 $2 "$0\*"
  ${DoWhile} $2 != ""
   ${If} $2 == "."
   ${OrIf} $2 == ".."
    Goto remove_next
   ${EndIf}
   ${If} $0 == "$INSTDIR"
    ${If} $KeepData == "1"
    ${AndIf} $2 == "data"
     Goto remove_next
    ${EndIf}
    ${If} $2 == "mygateway-go.install"
    ${OrIf} $2 == "Uninstall.exe"
     Goto remove_next
    ${EndIf}
   ${EndIf}
   System::Call 'kernel32::GetFileAttributesW(w "$0\$2") i .r3'
   IntOp $3 $3 & 0x10
   ${If} $3 != 0
    Push "$0\$2"
    Call un.RemoveContents
   ${Else}
    ClearErrors
    Delete "$0\$2"
    ${If} ${Errors}
     StrCpy $CleanupFailed "1"
    ${EndIf}
   ${EndIf}
   remove_next:
   FindNext $1 $2
  ${Loop}
  FindClose $1
 ${EndIf}
 ${If} $0 != "$INSTDIR"
  ClearErrors
  RMDir "$0"
  ${If} ${Errors}
   StrCpy $CleanupFailed "1"
  ${EndIf}
 ${EndIf}
 remove_done:
 Pop $3
 Pop $2
 Pop $1
 Pop $0
FunctionEnd

Section "Uninstall"
 SetShellVarContext current
 SetRegView 64
 !insertmacro CheckInstallDirectory invalid_install
 ReadINIStr $0 "$INSTDIR\mygateway-go.install" "Install" "Directory"
 ${If} $0 == ""
  Goto invalid_install
 ${EndIf}
 GetFullPathName $0 "$0"
 ${If} $0 != "$INSTDIR"
  Goto invalid_install
 ${EndIf}
 ReadINIStr $RegisterMode "$INSTDIR\mygateway-go.install" "Install" "Registered"
 StrCpy $KeepData "1"
 ${GetParameters} $0
 ClearErrors
 ${GetOptions} $0 "/PURGEDATA" $1
 ${IfNot} ${Errors}
  StrCpy $KeepData "0"
 ${Else}
  IfSilent keep_choice_done
  MessageBox MB_YESNOCANCEL|MB_ICONQUESTION|MB_DEFBUTTON1 "保留 data 中的供应商、密钥、日志和脚本以供重装？$\r$\n选择“否”将永久清除全部数据。" IDYES keep_choice_done IDNO purge_choice
  Abort
  purge_choice:
  StrCpy $KeepData "0"
  keep_choice_done:
 ${EndIf}
 SetOutPath "$TEMP"
 ClearErrors
 Delete "$INSTDIR\MyGateway.exe"
 ${If} ${Errors}
  MessageBox MB_ICONSTOP "请先从托盘退出 My Gateway，再运行卸载。" /SD IDOK
  SetErrorLevel 2
  Abort
 ${EndIf}
 StrCpy $CleanupFailed "0"
 Push "$INSTDIR"
 Call un.RemoveContents
 ${If} $CleanupFailed != "0"
  MessageBox MB_ICONSTOP "部分文件正在使用或无法删除。请关闭相关程序后重新运行卸载。" /SD IDOK
  SetErrorLevel 2
  Abort
 ${EndIf}
 ${If} $RegisterMode == "1"
  ReadRegStr $0 HKCU "${REGKEY}" "InstallLocation"
  ${If} $0 == "$INSTDIR"
   Delete "$SMPROGRAMS\${PRODUCT}.lnk"
   Delete "$DESKTOP\${PRODUCT}.lnk"
   Delete "$SMPROGRAMS\My Gateway (Go).lnk"
   Delete "$DESKTOP\My Gateway (Go).lnk"
   DeleteRegKey HKCU "${REGKEY}"
  ${EndIf}
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "MyGatewayGo"
  ${If} $0 == '$\"$INSTDIR\MyGateway.exe$\" --hidden'
   DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "MyGatewayGo"
  ${ElseIf} $0 == '$INSTDIR\MyGateway.exe --hidden'
   DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "MyGatewayGo"
  ${EndIf}
 ${EndIf}
 ClearErrors
 Delete "$INSTDIR\Uninstall.exe"
 ${If} $KeepData == "1"
  ; Keep the verified directory marker so Setup can safely reclaim this exact directory.
  Goto uninstall_done
 ${EndIf}
 Delete "$INSTDIR\mygateway-go.install"
 RMDir "$INSTDIR"
 ${If} ${Errors}
  MessageBox MB_ICONSTOP "安装目录未能完全删除，请关闭占用文件的程序后重试。" /SD IDOK
  SetErrorLevel 2
  Abort
 ${EndIf}
 Goto uninstall_done
 invalid_install:
 MessageBox MB_ICONSTOP "安装目录校验失败，未删除任何文件。" /SD IDOK
 SetErrorLevel 2
 Abort
 uninstall_done:
SectionEnd
