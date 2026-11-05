# My Gateway

My Gateway 是 Windows 本地 AI 请求网关，用于集中管理多个 AI 供应商和模型，让不同客户端通过统一的本地入口使用模型服务。

主要功能：

- 管理供应商、API Key 和模型，支持获取上游模型列表与测速。
- 按客户端配置直连或聚合路由，兼容 Responses、Chat Completions 和 Messages 请求协议。
- 查看、筛选和删除全局请求日志，统计请求量、Token 用量、缓存命中率与成功率。
- 管理客户端配置、会话记录和自定义代理脚本。
- 使用 SQLite 保存配置和分片日志，API Key 加密保存；程序数据默认位于安装目录下的 `data` 文件夹。

项目使用 Go、TypeScript 和 Wails，提供 Windows Setup 安装包。
