# V0.1.3 验证记录

日期：2026-10-29

## 已通过

- 33 项单元/集成测试：路由固定、真实请求 ID 和菜单名分离、模型元数据补全、272K 保守策略、上游/旧值不覆盖、推理/图片同步、1M、配置备份/恢复等。
- `test:picker` / `test:desktop`：真实 Electron，从上游发现 41 个模型，截图摘要 272K/推理/图片、搜索、全选/全不选、只看已选、取消回退、只显示已选、跨客户端选择独立、编辑显示名/请求别名/思考等级、1M、保存再打开、三个客户端配置写入/恢复、DPAPI、preload 隔离、托盘关闭隐藏。
- `test:model-table`：64 行已选列表固定表头，中间/底部滚动、滚轮不穿透、高级字段编辑与1M取消恢复。
- `test:1m`：官网/中转预设转换、别名官方模板、批量预设保留1M及保存。
- 真实 Codex 0.164.0 model/list 与 1M 本地测试上游；Claude Code 2.1.309 1M；OpenCode 1.19.4 verbose 模型读取回归。

证据：`.test-artifacts/picker-models.png`、`selected-model-editor.png`、`model-picker-smoke.json`、`model-table-smoke.json`、`1m-desktop.json`、`codex-1m.json`、`claude-1m.json`。

## 边界

没有使用用户真实 Key、没有改动真实客户端配置、没有调用付费模型。元数据读取只在开发取公开快照，发布程序离线使用。真实供应商图片/推理档位/工具与百万 token 负载未实测。CC Switch 只核查公开代码，没有提取用户数据库。

## 发布验收

0.1.3 Windows x64 构建成功；最终便携 EXE 实际启动窗口、托盘、网关通过；11 个包内源文件一致；npm 官方 registry 生产依赖 audit 0 漏洞。真实用户 CLI 文件时间/大小未变化；运行中的 CC Switch 未停止或操作。
