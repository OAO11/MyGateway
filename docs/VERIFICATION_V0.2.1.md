# V0.2.1 验证记录：自动同步、目录显示、永久删除

日期：2026-10-30

## 已通过

- `npm run check`：全部 JS 语法检查。
- `npm test`：85 项通过，含自动激活/直连与聚合切换、按客户端签名自动同步、删除最后模型后恢复、路径前缀显示、目录隔离及原有功能。
- 删除专项12项：Claude主记录/子代理/历史/文件快照，Codex rollout/父子会话/状态/日志/记忆/goal/queue/thread_history，OpenCode messages/parts/events/FTS/子会话/旧文件/任务运行记录，备份副本、共享附件保护、DB锁、同ID跨目录、硬链接/目录联接、确认后变更与异常ID/rollout引用。
- SQLite测试不仅查行数，还验证删除后的主DB字节不再含目标fixture会话ID/消息正文；执行secure_delete、FTS secure-delete、WAL截断与VACUUM。
- `test:auto-sync`：真实Electron在供应商窗口设置三端模型和模式，保存后直接写配置，无需接入页；聚合加B、直连切B、删除B不自动投A、最后模型移除恢复；外部受管字段冲突取消/确认与保留hooks。
- `test:delete-sessions`：真实Electron + 删除worker，仅临时Claude会话；目录不显示\\?\，分页选择/批量/单条删除、默认取消、切目录清空选择、其他项目保留、历史索引和文件快照真实移除，不创建会话备份。
- 旧模型选择、客户端引导、字段合并、Claude完整目录、思考菜单、固定表头、1M编辑回归通过。旧测试对手动同步的预期已改为新自动同步行为，不绕过生产流程。
- 原恢复命令转义测试、本机只读会话扫描通过。此次扫描489条/77组，无源文件mtime变化（仅为当时状态，不是永久计数）。
- 本机进程枚举能识别正在运行的Codex包装进程和本体；生产删除会拒绝目标客户端仍在运行。

## 安全范围

所有实际删除执行只针对临时合成会话与测试数据库；没有删除用户真实会话，没有同步用户真实CLI配置。生产模式没有删除检查绕过，只有未打包且指定隔离测试目录时跳过真实客户端运行检查，以便测试独立fixture。

永久删除为支持的客户端本地存储清理，不是物理安全擦除。完整范围、共享附件拒绝和系统快照/用户导出/未知第三方副本等边界见 `PERMANENT_DELETION.md`。不能据本版宣称“电脑任何位置、任何软件副本都已擦除”。

## 证据

`.test-artifacts/auto-sync-smoke.json`、`session-delete-smoke.json`、`automatic-sync-overview.png`、`session-bulk-delete.png`、`local-session-scan.json`、`resume-command-safety.json`。截图与JSON仅记录测试数据/统计，不导出用户真实会话正文。

## 发布检查已完成

- Windows v0.2.1 便携EXE构建成功，最终单文件程序实际启动、窗口、托盘、网关、会话扫描worker通过。
- ASAR内删除worker已实际运行并删除独立临时fixture，用户真实会话未删除；`packaged-deletion-worker.json`记录结果。
- 13个修改模块包内与源码逐字节一致，package与lock版本一致。
- 真实Codex目录/1M、Claude普通/1M/自定义模型名、OpenCode目录本地验证回归通过；这些使用本地HTTP测试上游，不是付费模型验收。
- npm官方registry生产依赖audit为0漏洞。

最终文件：`My-Gateway-0.2.1-win-x64.exe`，94,876,919 bytes。SHA256记录在release/SHA256SUMS.txt。
