# My Gateway

My Gateway 是 Windows 本地 AI 请求网关，用于集中管理多个 AI 供应商和模型，让不同客户端通过统一的本地入口使用模型服务。

主要功能：

- 管理供应商、API Key 和模型，支持获取上游模型列表与测速。
- 按客户端配置直连或聚合路由，兼容 Responses、Chat Completions 和 Messages 请求协议。
- 查看、筛选和删除全局请求日志，统计请求量、Token 用量、缓存命中率与成功率。
- 管理客户端配置、会话记录和自定义代理脚本。
- 使用 SQLite 保存配置和分片日志，API Key 加密保存；程序数据默认位于安装目录下的 `data` 文件夹。

项目使用 Go、TypeScript 和 Wails，提供 Windows Setup 安装包。


## Windows 安装与在线更新

GitHub Releases 同时提供完整 `My-Gateway-Setup-<版本>-win-x64.exe`、小型 `My-Gateway-Update-<版本>-win-x64.zip`、`latest.json` 和 `SHA256SUMS.txt`，均由 GitHub Actions 构建。

首次安装使用 Setup。已安装 0.4.17 或更早版本的用户，需要先将 0.4.18 或更新版 Setup 覆盖安装到原目录一次，修复旧更新助手。不要先卸载，卸载会删除应用数据。

从 0.4.18 开始，“设置 → 应用更新”通过 Release 中的 `latest.json` 选择 Windows 更新包，显示下载百分比和已下载大小，支持中断重试，并在安装重试时复用重新校验通过的缓存。普通程序更新只下载压缩后的 `MyGateway.exe`，复用现有 Node.js 和 WebView2；当发布版要求的运行库变化时，自动使用完整 Setup。程序更新需要退出并自动重启，不是运行中无重启的内存热替换，也不是二进制差分补丁。

更新包仅允许 `MyGateway.exe` 与 `manifest.json` 两个文件。更新先校验 SHA256、版本和运行库，再等待应用保存数据并退出，原子替换主程序；替换或启动失败时保留或恢复旧程序。供应商、自定义脚本、用量统计、全局日志、数据库和密钥不在更新包内，更新不会覆盖这些文件。安装目录运行库缺失或损坏时，应使用完整 Setup 覆盖修复。

`latest.json` 使用 `version`、`notes`、`pub_date`、`platforms.windows-x86_64` 结构。平台项提供 `url`、`sha256`、`size`、`format`、`runtime`；下载仍通过 GitHub Release asset API 使用本机加密保存的凭据，不向任意清单地址发送 Token。SHA256 用于完整性校验，不冒用其他应用的 Tauri 签名。
