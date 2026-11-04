# V0.1.4 思考等级多选验证

日期：2026-10-29

## 功能

- 八个独立可选等级 none/minimal/low/medium/high/xhigh/max/ultra，搜索只过滤显示，不修改其他选项。
- 底部默认等级 auto/已选之一，选项取消导致默认无效时自动退回 auto。
- auto 保留旧版解析规则：high 优先，否则首个已选；空列表则无默认。
- none 是显式等级，不能与空列表混淆。
- 模型持久化 reasoningLevels + reasoningDefault；旧记录默认 auto。
- Top-layer popover 独立于表格 overflow；屏幕内定位、键盘上下/Home/End/空格/Enter、Esc/外部关闭。

## 已通过验证

- `npm run check` 全部 JavaScript 语法。
- `npm test` 40 项，包含新增 7 项默认值一致性、任意多选、取消回退、none/empty、刷新保留、跨供应商隔离和摘要准确性；持久化测试增加默认等级磁盘回读。
- `test:reasoning` 真实 Electron：初始八项、搜索保持隐藏选择、非连续选择、显式默认、移除默认自动回退、键盘、Esc/外部关闭、浮层视口范围、空列表/none、不同模型独立、保存重开、取消草稿不落盘、Codex 配置同步/恢复。
- 原有 `test:desktop`、`test:model-table`、`test:1m` 回归通过。
- `test:codex-reasoning` 本机 Codex 0.164.0 model/list 读出含 ultra 的支持列表、max 默认及另一模型 none 默认。
- `validate-codex-1m.mjs` 默认 max、`--reasoning=none`、`--reasoning=off` 三次运行通过本地 HTTP 测试上游核实实际请求 effort 为 max/none/未发送，并继续报告 1000000 上下文。

## 证据

`.test-artifacts/reasoning-menu.png`、`reasoning-smoke.json`、`codex-reasoning.json`、`codex-1m.json`、`codex-reasoning-none.json`、`codex-reasoning-off.json`。

## 边界

测试使用隔离临时配置与本地协议测试上游，没有修改真实用户 CLI 配置或使用用户 Key 访问供应商。八个可勾选等级是手工声明，特别是 ultra/max 是否可用需上游支持；客户端能解析不代表上游支持。配置默认不覆盖已有会话或命令行显式指定的 effort。

## 发布与其他回归

OpenCode 模型读取、Claude 1M 本地链路回归通过。Windows v0.1.4 打包成功，最终便携 EXE 实际启动通过；包内 8 个修改模块与源码一致；真实用户 CLI 文件修改时间未变化。
