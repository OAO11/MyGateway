# V0.2.8 验证记录：独立 script 托管副本

日期：2026-10-30
状态：核心与开发桌面已验证；最终发布包和保护文件结果见 task-file/COMPLETION_V0.2.8.md。

## 实现范围
- 实际EXE旁script，与data同级；开发时为仓库script。单文件CommonJS导入/新建/编辑保存独立明文副本，原件路径不保留、不调用、不删除。
- ID+SHA256内容寻址命名，复制核验后原子提交DPAPI注册表；保留加密恢复代码，更新时仅清理已核验的旧托管版本。
- 0.2.7 V1加密脚本自动迁移到V2，保持供应商绑定、启用状态、代码及有效批准，不依赖原文件。目录不可写或文件冲突时原注册表/已有内容保留，错误可见并拒绝脚本请求。
- 每次启动/新请求读取副本并核对已批准内容；外改文件不沿用旧批准，编辑器展示实际代码供重新确认；缺失不自动从备份运行，明确保存才恢复。
- UI显示托管路径、打开目录按钮和文件状态；原始strip-proxy、真实会话、外部手工Node进程均不作为测试变更对象。
- 发布清理和未来安装器文件清单保护data/script，仅交付最新便携EXE。

## 已通过
- 213项全量单元/集成测试，0失败/跳过；所有JS语法检查。
- 独立副本/删除临时原件/冷重启，真实DPAPI V1自动迁移与运行。
- 迁移冲突、目录占用、加密/磁盘写入失败保留旧数据，链接/硬链接/路径穿越/过大/坏编码拒绝。
- 外部修改的代码不可执行，原生确认取消继续阻断，确认后新版本可运行；缺失托管文件重启仍拒绝，用户明确保存恢复。
- 真实Electron utilityProcess、两家供应商脚本UI导入/绑定/确认/停止/重启/日志/冷启动/删除。
- usage-chain、session-layout、session-delete、auto-sync 桌面回归均通过，使用隔离配置和本地假上游。

## 证据
- .test-artifacts/script-files-red-v0.2.8.log（实现前10个针对性测试失败）
- .test-artifacts/unit-v0.2.8.log、check-v0.2.8.log
- .test-artifacts/scripts-desktop.json、script-migration-desktop.json、scripts-utility.json
- .test-artifacts/*-smoke-v0.2.8.log
- 最终EXE路径/hash/包内验证/便携两次冷启动与原文件hash，由完成书记录。

明文脚本不要写入Key；独立Node进程不是恶意代码安全沙箱。移动便携版需EXE、data、script一起携带，跨电脑仍受Windows DPAPI限制。

## 验收中修正
- 静态侧栏/设置版本标签曾残留0.2.7，改为0.2.8并增加与package版本一致的回归测试；最终完成书只引用重建后的EXE。
- 便携CDP浏览器端点可能早于renderer就绪，harness等待页面加载后验收。强制退出测试可能使启动器来不及删除GPU DLL，测试仅对D盘专用fixture内已核验路径/已知DLL清理并记录，不将它伪称为便携启动器自然清理成功，也不清理C盘任意目录。
