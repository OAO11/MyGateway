# V0.1.1 验证记录（2026-10-29）

用户反馈修复：模型列表表头固定；上下文 tokens 与最大输出的逐字段来源标记。

## 已通过

- `npm run check`：全部 JavaScript 语法检查。
- `npm test`：19/19。新增 8 项覆盖 ID-only 默认值、独立上游字段、无效数据、手动编辑保留、刷新策略、旧共享来源歧义、配置校验及冲突保护；扩展持久化测试验证来源元数据可重启读回。
- `npm run test:desktop`：原有三个客户端隔离配置写入/恢复、DPAPI、托盘回归。
- `npm run test:model-table`：真实 Electron 64 行模型，滚动中间与底部时所有 th 固定在列表顶部；横向受限 viewport 下表头保持对齐；滚轮到达底部不穿透外层弹窗；上游/默认/手动/旧值标签、字段名提示、单字段编辑、再次获取、保存再打开均验证。

## 不变的边界

未读取/使用用户上游 Key，未发起真实供应商推理，未覆盖用户配置。上游返回的容量只是模型列表声明，不等于已验证账户容量。旧记录无法还原逐字段来源，明确显示来源未知而非推测。

## 证据

`.test-artifacts/model-table-smoke.json`、`model-table-sticky.png`、`model-limit-sources.png`、`desktop-smoke.json`。

## 最终回归与构建

真实 Codex 0.164.0 model/list、OpenCode 1.19.4 models、Claude Code 2.1.309 本地测试上游链路全部再次通过。`npm run dist` 构建 0.1.1 成功；包内修改模块与源码一致；`node scripts/portable-smoke.mjs` 最终便携 EXE 实际启动通过。旧版 EXE 保留，未同步用户真实 CLI 配置。
