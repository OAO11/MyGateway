# My Gateway

My Gateway 是 Windows 本地桌面网关，用于统一管理 AI 模型供应商、API 密钥和模型，并为 Codex、Claude Code、OpenCode 等客户端配置接入。提供网关启停、请求日志、用量统计、会话管理和自定义脚本功能。

## 本地运行

环境要求：Windows 10/11 x64、Node.js 24 LTS（含 npm）和 Git。构建时使用 Windows 的 .NET Framework C# 编译器。

```powershell
git clone https://github.com/OAO11/MyGateway.git
cd MyGateway
npm ci
npm start
```

首次安装依赖需要联网下载 Electron。启动后添加供应商地址、API Key 和模型，再在“客户端”页面选择供应商并保存同步。

## 构建安装包

```powershell
npm run check
npm run dist
npm run verify:release
```

安装包输出到 `release/My-Gateway-Setup-版本-win-x64.exe`。运行后通过安装向导选择安装目录；`npm run dist:setup` 也可执行相同构建。GitHub Releases 同样发布 Setup 安装包。

安装后的配置和数据保存在安装目录的 `data` 文件夹，自定义脚本保存在 `script` 文件夹。升级和卸载保留这些数据。关闭窗口会隐藏到托盘，从托盘菜单退出才会停止程序。
