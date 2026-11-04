# V0.2.3 验证记录

日期：2026-10-30
状态：已通过最终验证。包内附带发布前验证记录；本文件与 task-file 完成记录补充最终 EXE 和本机迁移结果。

## 已通过的验证

- 存储单元测试覆盖原始便携 EXE 路径、开发隔离、SHA-256、复制失败/中断恢复、源/目标冲突与变化、占用重试、链接/硬链接、记录越界、凭据/备份失败、Local State 丢失/冲突/外机拒绝。
- 独立三个 Electron 进程完成 `旧版 profile → data → 冷启动重开`；真实 Windows DPAPI 加密 fixture 的供应商 Key 和备份保留，旧 fixture 目录移除。
- 全部 Electron 持久/缓存/临时/log/crash 路径位于 data；设置页显示路径。
- 三端 SVG 图标、批量/单条删除、默认取消、Esc/关窗取消、关联子会话计数、`confirmed` 参数不能跳过主进程弹窗、确认期间内容变更拒绝删除。
- 65 目录滚动保持；原自动同步/字段合并；后台其他会话写入不停机删除（236 条已写入索引连续保留）。
- NSIS 在测试 D 盘路径实际安装、启动、托盘/单实例、覆盖升级、卸载；加密 state 和 data 哨兵保留，AppData 原配置未变，专用 installer 缓存文件清理。
- 实际便携 EXE 启动：原始 EXE 目录和临时解压目录不同，data 位于前者，不在 extraction；网关/托盘/ASAR 会话扫描通过。

## 本轮发现并修复

1. `safeStorage` 使用 `sessionData/Local State` 内的 DPAPI 包装密钥。仅复制 state.json 后同一进程解密通过不足以证明迁移；必须 ready 前保护/迁入 Local State，再用独立新进程解密和重开测试。
2. 卸载默认递归删除安装目录会误删 data。改用构建时精确文件列表，仅删程序文件、移除空目录，不递归删安装根目录或 data。
3. Setup 工具链会缓存自身到专用 updater 目录；本应用没有更新器，在安装结束显式移除该单一缓存文件。不宣称安装过程零 C 盘临时空间。
4. 原删除桌面 smoke 用 native dialog stub；新确认窗口必须实际交互，已升级 fixture 脚本。安全确认仍由主进程拥有。

## 主要证据

- `.test-artifacts/storage-smoke.json`、`storage-multiprocess.json`
- `.test-artifacts/session-confirmation-smoke.json`、`session-delete-smoke.json`
- `.test-artifacts/session-scroll-smoke.json`、`live-delete-smoke.json`
- `.test-artifacts/installer-smoke.json`、`portable-isolated.json`
- `.test-artifacts/session-delete-confirmation.png`、`session-delete-three-clients.png`、`session-client-icons.png`

## 验证边界

所有会话删除只对 fixture；没有删除真实用户会话。测试不调用生产数据的配置写入接口。My Gateway 本机旧数据迁移是用户此次明确请求的工作，单独记录，不与 CLI 会话删除混同。
跨用户/新电脑的真实安装尚未在第二台物理机器执行；Windows DPAPI 外机分支以拒绝不兼容密钥验证，不提供凭据跨机解密保证。安装包未签名。


## 最终收尾

115 项单元/集成测试、语法检查通过。最终 Setup 目录页可编辑，安装/升级/卸载通过；便携 EXE 实际路径与包内删除 worker 通过。15 个关键源文件与 ASAR 一致，无用户 data 打包。
本机 56 文件/5,524,933 bytes 已由生产 EXE 迁到 `D:\Desktop\my-Gateway\release\data`，旧 `%APPDATA%\my-gateway` 已清理，第二次冷启动验证通过。CLI 配置哈希未变，真实会话没有删除，没有发送上游请求。
校验和见 release/SHA256SUMS.txt；交付详情与边界见 task-file/COMPLETION_V0.2.3.md。
