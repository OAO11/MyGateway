# V0.1.3：模型选择、元数据与 272K

## 为什么截图中的 CC Switch 能显示上下文

2026-10-29 阅读 CC Switch 公开源码 main，提交 `ddcb111765be66ed9e7e43e240497fd2c9576688`：

- `src/components/providers/forms/FetchedModelPicker.tsx` 调用模型元数据解析器，在选择列表显示窗口/推理/图片。
- `src/lib/modelMetadata.ts` 的 KnownModelMetadata 来自预设或 models.dev，不代表上游 `/models` 返回这些字段。
- 同文件 `GPT_CONTEXT_WINDOW_CAP = 272_000`，注释明确说明：从原厂模型资料给未知中转站兜底时，对 GPT 用订阅/中转场景窗口封顶；防止按 API 1.05M 写大后客户端不及时压缩。
- `src/hooks/useModelMetadataFill.ts` 使用预设和 models.dev 缓存补全空字段，不覆盖已填写参数。

来源：
https://github.com/farion1231/cc-switch/blob/ddcb111765be66ed9e7e43e240497fd2c9576688/src/lib/modelMetadata.ts#L53-L60
https://github.com/farion1231/cc-switch/blob/ddcb111765be66ed9e7e43e240497fd2c9576688/src/components/providers/forms/FetchedModelPicker.tsx

本次调查说明公开源码行为；没有读取你 CC Switch 的供应商数据库、Key 或其网络流量。不能据截图断言你当次请求的具体元数据命中来源。

## 本项目实现

独立实现相同的交互目标，没有复制 CC Switch 组件：

- 上游 URL/Key 只用于你的供应商模型目录和推理。
- `src/data/model-metadata.js` 为 models.dev 2026-10-29 公共数据精简快照，315 条型号、14 个厂商品牌。离线运行，不向 models.dev 发送你的 URL/Key，不自动联网更新。
- 元数据含窗口、最大输出、输入模态、推理档位。官方目录仍保留 42 个明确型号和来源。
- 精确模型 ID / 标准前缀和已有明确别名匹配；未知 ID 显示上下文待确认，不按包含 GPT 的任意字符串误认。
- 新增已识别 GPT 采用 `min(资料窗口,272000)` 中转预设，上游明确返回值随后覆盖。已保存的旧官方值/手动值/上游值保留。
- “已选模型应用中转预设”是明确的批量替换入口；官网规格可在高级设置中重新应用。
- 显式 1M 优先于基础窗口，取消后回到基础值。1M 不开通上游权限。

## 显示与实际请求

- 菜单显示名 → CLI 标签再追加 `(供应商)`。
- 实际请求模型 → 网关发送上游的 `model`，不会改变固定供应商。
- 模型原 ID → 稳定路由身份与目录匹配。重命名显示名不破坏客户端路由。
- Codex 思考等级/图片输入配置进入模型目录。模型元数据只表示支持声明，不保证中转站实现。
- 各客户端的模型选择独立；同一供应商模型的显示名、基础窗口、1M、推理/图片编辑共用。

## 许可证

models.dev 数据来源 https://models.dev/api.json ，仓库 https://github.com/anomalyco/models.dev ，MIT 许可证原文附于 `MODELS_DEV_LICENSE.txt`。

## 版本迁移提示

0.1.2 的官网总窗口不是被“证明错误”，而是与本版针对 NewAPI/Sub2API 的中转保守默认策略不同。旧模型不会未经确认从 1.05M 降为 272K；要与截图一致，选好模型后点击“已选模型应用中转预设”，再保存、同步、重启 CLI。
