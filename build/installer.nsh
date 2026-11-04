; Only current-user installation: data must remain writable without Administrator permissions.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "安装 My Gateway"
  !define MUI_WELCOMEPAGE_TEXT "请在下一步选择安装目录（可选 D 盘或其他磁盘）。$\r$\n$\r$\n供应商、密钥、配置备份和应用缓存保存在安装目录的 data 文件夹。请勿选择需要管理员权限才能写入的位置。$\r$\n$\r$\n升级和卸载保留 data。三个 CLI 自身的会话目录不随应用迁移。"
  !insertmacro MUI_PAGE_WELCOME
!macroend

!macro gatewayCheckNoReparse DIR
  System::Call 'kernel32::GetFileAttributesW(w "${DIR}") i.r8'
  ${If} $8 != -1
    IntOp $8 $8 & 0x400
    ${If} $8 != 0
      MessageBox MB_OK|MB_ICONSTOP "目录包含链接，已停止操作以保护数据：${DIR}" /SD IDOK
      SetErrorLevel 2
      Abort
    ${EndIf}
  ${EndIf}
!macroend

!macro customInstall
  ; electron-builder temporarily copies Setup to its product-specific updater cache.
  ; This app has no updater: remove that one known cache file after installation.
  Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  RMDir "$LOCALAPPDATA\my-gateway-updater"
  !insertmacro gatewayCheckNoReparse "$INSTDIR"
  !insertmacro gatewayCheckNoReparse "$INSTDIR\data"
  CreateDirectory "$INSTDIR\data"
  ClearErrors
  FileOpen $0 "$INSTDIR\data\.installer-write-test" w
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "无法写入 $INSTDIR\data。请重新选择当前用户可写的安装目录；不会回退到 C 盘 AppData。" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  FileClose $0
  Delete "$INSTDIR\data\.installer-write-test"
  FileOpen $0 "$INSTDIR\.my-gateway-install" w
  FileWrite $0 "MY_GATEWAY_INSTALL_V1"
  FileClose $0
!macroend

!include "payload-files.nsh"
!macro customRemoveFiles
  GetFullPathName $R6 "$INSTDIR"
  ${GetRoot} "$R6" $R7
  ${If} $R6 == ""
  ${OrIf} $R6 == "$R7\"
  ${OrIf} $R6 == "$R7"
    Abort "Invalid installation directory; no files removed"
  ${EndIf}
  !insertmacro gatewayCheckPayloadDirectories
  ClearErrors
  FileOpen $0 "$INSTDIR\.my-gateway-install" r
  ${If} ${Errors}
    Abort "Installation marker missing; data was not removed"
  ${EndIf}
  FileRead $0 $1
  FileClose $0
  ${If} $1 != "MY_GATEWAY_INSTALL_V1"
    Abort "Installation marker mismatch; data was not removed"
  ${EndIf}
  SetOutPath $TEMP
  !insertmacro gatewayRemovePayload
  Delete "$INSTDIR\${UNINSTALL_FILENAME}"
  Delete "$INSTDIR\uninstallerIcon.ico"
  Delete "$INSTDIR\.my-gateway-install"
  ; Non-recursive: existing data/script folders (or other user files) keeps the directory alive.
  RMDir "$INSTDIR"
!macroend
