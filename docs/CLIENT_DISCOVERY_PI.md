# 客户端重新检测与 Pi 接入（V0.2.16）

更新时间：2026-11-02。

客户端接入页的“重新检测”会重新扫描 Codex、Claude Code、OpenCode、Pi 的可执行文件，并检查所有已安装客户端的官方稳定版本。Windows 上合并程序启动环境与当前系统/用户 PATH；新安装的受支持客户端无需重启网关即可发现。V0.2.25 客户端安装目录始终列出 Pi：未安装时提供安装按钮，核验安装后移入已安装。工作台与全局日志仍按实际接入适配显示，不从未安装应用目录虚构客户端。未知程序不会因为名称像 CLI 就被当成可接入客户端。

检测只读取安装信息、运行 --version 和查询版本，不修改客户端文件、不执行升级。“更新”和“全部升级”仍需手动点击并确认。Pi npm 安装识别 @earendil-works/pi-coding-agent，同时识别旧 @mariozechner/pi-coding-agent 发布渠道；更新沿用已检测到的包名和安装位置，不自动把旧包迁移到新包。

Pi 配置导出已用真实 1.4.0 CLI 验证，接入要求 1.4.0 或以上版本。旧包 0.x 仍可检测并检查原渠道版本，但需要按官方迁移说明处理后才能使用逐模型自动压缩配置。未识别的安装方式显示原渠道更新说明。

Pi 使用 PI_CODING_AGENT_DIR（默认 ~/.pi/agent）下的 models.json 和 settings.json。只有明确保存客户端接入时才写入；保留 auth.json、其他供应商、主题、扩展和非受管配置。写入前加密备份，外部受管字段变化需要统一自定义弹窗确认；恢复按字段合并并保留其他修改。

直连只允许当前选定供应商；聚合允许所选供应商和模型。模型具有独立供应商路由 ID。供应商启用多种协议时，Pi 按 Responses、Messages、Chat 顺序选择该供应商声明支持的原生协议；使用 Pi 官方对应适配器透传，不转换协议。Messages 的 baseUrl 按 Pi 原生 SDK 行为省略 /v1，避免重复路径。切换供应商协议后需在客户端页保存同步。

每个 Pi 模型独立设置上下文与输出限制、可映射的思考等级和原生压缩预算。压缩使用 compaction.enabled 和 compaction.modelOverrides[provider/model].reserveTokens；目标为窗口的 90%，最大输入预算较小时提前。Pi 的原生判断为严格大于阈值：272000 窗口阈值为 244800，1000000 窗口阈值为 900000。真实 CLI 验证了自动生成 compaction 会话条目并继续请求；无需手动 /compact。项目内 Pi 设置仍可能覆盖全局设置。

Pi 请求统一进入用量统计和全局日志，可按 Pi 筛选客户端。会话记录页的扫描/删除适配范围仍为原有三种客户端，本轮没有新增 Pi 会话文件管理。

实现核对来源（2026-11-02 读取）：
- Pi 官方仓库 packages/coding-agent/docs/configuration.md、models-configuration.md、settings.md、compaction.md。
- npm 官方注册表 @earendil-works/pi-coding-agent 和 @mariozechner/pi-coding-agent 的 latest 元数据。
- 隔离安装的 Pi 1.4.0 实际 CLI、SettingsManager 和原生 compaction 实现。
