# V0.1.2 官网默认值 / 1M 配置验证（2026-10-29）

## 已通过

- JavaScript 语法检查。
- 27 项单元/集成测试：保留原 19 项路由、配置恢复、表头来源等核心测试，新增官网精确匹配、输入预算、1M 可逆覆盖、手动限制优先、跨供应商隔离、三端配置及 Google 独立限额语义等。
- `test:desktop`：原有桌面与三个客户端隔离写入/恢复。
- `test:model-table`：64 行固定表头、横向/纵向滚动、来源编辑与旧值保留。
- `test:1m`：从 URL/Key 模型发现开始，显示官方默认值，勾选/取消 1M，保留基础值，别名手工模板，批量官网默认，供应商隔离，持久化，三个配置同步、取消后再同步及恢复。
- `test:codex`：真实 Codex 0.164.0 加载目录和带供应商标签的模型。
- `test:codex-1m`：真实 Codex app-server 通过隔离网关访问本地 Responses 测试上游；`thread/tokenUsage/updated` 报告 `modelContextWindow: 1000000`。生成配置仍为该供应商，原始上游 ID 不变。
- `test:claude-1m`：真实 Claude Code 2.1.309，环境中故意放置旧的禁用 1M 值，生成配置正确覆盖，`modelUsage.contextWindow` 报告 `1000000`；上游收到真实模型 ID，不含附加 [1m]。不勾选时独立回归报告 `200000`。
- `test:opencode`：真实 OpenCode 1.19.4 的 models --verbose 读取 A 的 context=1000000/input=872000/output=128000，B 保持独立默认值。

## 证据

`.test-artifacts/1m-desktop.json`、`1m-model-options.png`、`codex-1m.json`、`claude-1m.json`、`opencode-models.txt`、`model-table-smoke.json`。

## 限制

全部推理链路测试是本地协议测试上游，不是真实模型服务。没有测试 1M 负载、实际模型长上下文质量、付费账户/渠道权限、延迟或账单。官网目录为 2026-10-29 文档快照，不是所有厂商所有型号的完整数据库；无法匹配的模型必须手工确认，不根据名称推测。

Claude 的输出/非 1M 任意输入上限仍受其内置规则影响；本次实际验证的是 1M 窗口标记生效。启用1M后的输入预算不等于满1M纯输入，还需输出和工具开销。

没有接管/修改用户真实 CLI 配置，没有使用已有 Key 访问用户供应商。

## Windows 发布验收

`npm run dist` 构建 0.1.2 成功。最终便携 EXE 实际启动、窗口、托盘、本地网关通过。ASAR 中 8 个修改模块与源码逐字节一致。未改动用户真实 CLI 配置。已验证精确官方型号模板数为 42，未承诺全量覆盖。
