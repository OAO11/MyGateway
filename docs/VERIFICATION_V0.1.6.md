# V0.1.6 Claude 上游完整目录验证

日期：2026-10-30

## 修改动机

上游发现接口原本返回完整目录，旧代码在显示、保存和候选统计按模型名过滤 Claude/Anthropic，导致 GPT 等模型被隐藏。现在去掉名称过滤，目录来源仍是用户同一上游。

## 已通过

- `npm run check` 全部 JavaScript 语法。
- `npm test` 50 项。新增 4 项：任意上游 ID 可为 Claude 保存、Messages 协议仍必需、直连/聚合配置包含完整所选目录、非 Claude 模型按原始 ID 和 Messages 固定供应商转发且错误不触发切换。
- `test:claude-models` 真实 Electron 隔离数据：未启用 Messages 也能获取/查看完整列表；与 Codex 对比同一组全部 ID；全选/全不选、搜索、只看已选、刷新保留选择；保存仍检查 Messages；GPT/自定义部署手动添加；独立客户端选择；完整 modelPicker 配置同步/恢复与取消。
- `validate-claude.mjs --upstream-model=gpt-6-astra`：本机真实 Claude Code 2.1.309 读取生成配置，经本地网关使用未伪装的 GPT 名称访问本地 Messages 测试上游，成功读完流式响应。
- `validate-claude.mjs --upstream-model=deployment/custom --assert-1m`：真实 Claude Code 通过原始自定义部署名完成本地测试链路，1M 标记保持生效。

## 证据

`.test-artifacts/claude-full-model-list.png`、`claude-full-models-smoke.json`、`claude-custom-gpt-6-astra.json`、`claude-custom-deployment_custom-1m.json`。

## 外部支持边界

官方 modelPicker 文档允许网关模型 ID 原样配置：
https://code.claude.com/docs/en/settings-reference#modelpicker

Anthropic 明确不官方支持将 Claude Code 路由到非 Claude 模型：
https://code.claude.com/docs/en/llm-gateway

因此这次交付是完整目录显示/选择/配置与原生 Messages 透传，不是对非 Claude 模型完整兼容性的承诺。不新增协议转换、不改写 GPT 名称伪装 Claude、不自动提升权限、不切换上游。真实用户上游模型需提供 Messages 兼容（包括工具与流式语义）；不兼容时返回上游错误。

未使用用户真实 Key、未调用付费模型、未修改真实 CLI 配置或供应商选择。所有推理验证都是本地协议测试上游，不代表真实模型质量或 1M 压测。分页目录的既有限制不变。

## 回归与发布

原桌面选择器、接入向导、思考菜单、固定表头、高级1M编辑回归通过。Codex/Claude普通及1M/OpenCode本地验证通过。0.1.6 Windows便携版打包成功，最终EXE实际启动通过，6个包内修改模块与源码一致。真实用户CLI配置文件修改时间未变化。
