# 官网模型参数目录与 1M（v0.1.2）

核对日期：2026-10-29。该目录离线内置，运行应用、模型发现及推理时不会请求官方服务器，不需要官方账号。

## 参数语义

- contextWindow：总上下文窗口，包含输入、输出、工具定义、历史及推理等。
- maxOutput：单次最大输出声明，**不是最大输入**；不因为 1M 开关而增加。
- maxInput：本工具为输出预留空间后的输入预算。官网没有独立输入值时按 `contextWindow - maxOutput` 计算，标记“计算输入预算”，不是伪称官网原始硬上限。
- 部分厂商（如 Google）分别公布输入/输出限额：保留独立输入值，适配层总值按两者相加，明确标记为计算值。

例如 GPT-5.2 官网为 400000 总窗口与 128000 输出，输入预算为 272000。不能把 272K 当作所有 GPT 的总窗口。

## 已核对目录

| 具体型号 | 总上下文 | 最大输出 | 来源 |
|---|---:|---:|---|
| GPT-5 / mini / nano、GPT-5.1 / Codex / Codex Max、GPT-5.2 / Codex、GPT-5.3-Codex | 400000 | 128000 | 各自 OpenAI 官方模型页 |
| GPT-5.4、GPT-5.6-Sol、GPT-6-Astra、GPT-6.1-Sol | 1050000 | 128000 | 各自 OpenAI 官方模型页 |
| GPT-4.1 / mini / nano | 1047576 | 32768 | 各自 OpenAI 官方模型页 |
| GPT-4o / mini | 128000 | 16384 | 各自 OpenAI 官方模型页 |
| o3、o4-mini | 200000 | 100000 | 各自 OpenAI 官方模型页 |
| Claude Opus / Sonnet / Haiku 4.5 | 200000 | 64000 | 各自 Anthropic 官方型号页 |
| 当前文档明确列举的 Claude 1M 型号：Fable 5/5.1、Mythos 5/5.1/Preview、Opus 4.6/4.7/4.8/5/5.5、Sonnet 4.6/5/5.5、Haiku 5.5 | 1000000 | 128000 | Anthropic Context windows |
| Gemini 2.5 Pro / Flash | 输入 1048576；适配总值 1114112（计算） | 65536 | Google 对应模型页 |
| GLM-5 | 200000 | 128000 | BigModel GLM-5 官方说明 |
| deepseek-flash、deepseek-v4-pro | 1000000 | 384000 | DeepSeek 当前 Models & Pricing |

完整条目、逐项 URL 及核对日期在 `src/core/official-models.js`。不是“所有模型均已覆盖”；未知模型或未核对型号仍使用明确标注的待确认值。

## 引用

- https://developers.openai.com/api/docs/models/gpt-5.2
- https://developers.openai.com/api/docs/models/gpt-6.1-sol
- https://platform.claude.com/docs/en/build-with-claude/context-windows#context-window-sizes-by-model
- https://platform.claude.com/docs/en/models/sonnet-4-5/overview
- https://platform.claude.com/docs/en/models/opus-4-5/overview
- https://platform.claude.com/docs/en/models/haiku-4-5/overview
- https://ai.google.dev/gemini-api/docs/models/gemini-2.5-pro
- https://ai.google.dev/gemini-api/docs/models/gemini-2.5-flash
- https://docs.bigmodel.cn/cn/guide/models/text/glm-5
- https://api-docs.deepseek.com/quick_start/pricing
- https://code.claude.com/docs/en/model-config#correct-the-window-for-a-gateway-or-custom-model-id
- https://opencode.ai/config.json （limit.context / input / output）

## 匹配和默认策略

1. 精确 ID、供应商前缀后的精确 ID、已核对的 Claude 4.5 日期别名；兼容 gpt6.1-sol → gpt-6.1-sol 的漏连字符写法。
2. 不对任意后缀、模型家族、未核对的日期版本做模糊匹配。
3. 原有手动值、来源未知旧值、上游值优先于官网默认。新增/未验证默认字段使用匹配官网参数。
4. 上游别名可通过“官方参数模板”手动指定；选择模板并不会立刻改变来源/值，点击“应用官网默认”并确认后才替换基础参数，实际请求模型 ID 不变。
5. “当前结果应用官网默认”批量覆盖已匹配项，保留供应商、模型 ID、客户端勾选和 1M 开关。它是明确覆盖，不在后台偷偷执行。

## 1M 开关

每个供应商下每个模型独立保存 context1m。勾选时总窗口精确覆盖为 1000000，原始基础值完整保留，取消后恢复；原生超过/等于 1M 的模型不勾选也可能本来就有 1M 以上默认值。

- Codex：模型目录写入 1000000，所有显式配置窗口的有效比例为 100%（V0.2.9）；输入/输出预留与提前压缩另外处理，不把窗口误显示为 950K。
- OpenCode：写入该模型 limit.context/output；V0.2.9 的 limit.input 是 min(原输入预算, 总窗口90%) 的自动压缩可用预算，基础 maxInput 不被改写。
- Claude Code：在模型 ID 的客户端形式附加 [1m]；网关匹配通过后剥除附加后缀并发送上游真实 ID。清除/覆盖与 1M 冲突的用户配置，不能覆盖组织托管策略。

需要“保存供应商 → 一键同步配置 → 重启 CLI”。修改现有 CLI 会话不会热切换它已缓存的模型元数据。

手动/上游输入上限仍会约束输入；1M 指总上下文，不是 1M 纯输入再加输出。模型回复、工具结果和推理均占窗口。网关不自动开通账户权限，也不自动发送厂商私有长上下文 header；官方型号支持不保证 NewAPI/Sub2API 渠道支持。

Claude Code 当前能力元数据与输出上限可能采用其内置模型规则；自定义非 1M 输入预算没有逐模型统一覆盖机制。本版保证 1M 标记链路经过本机真实版本验证，不承诺所有任意上限均能改变 Claude 内置参数。


## 自动压缩与 1M 独立（V0.2.9）

三个已接入 CLI 默认自动压缩，取消 1M 不会关闭。共享 90% 目标和安全输入预算，支持 1M→900,000、272K→244,800；如预留输出使输入预算更小则提前。Codex 按逐模型安全阈值、Claude 按逐路由窗口及其原生限制、OpenCode 用逐模型输入预算触发原生压缩，不依赖本机 1.19.4 会忽略的 buffer 百分比字段。

原生摘要不会在网关里直接删除历史或把字符数当作精确 token 计数。Claude 的未知模型窗口现用官方全局声明补足，多个未知非 1M 模型取最小窗口；它仍没有任意逐模型总窗口覆盖机制。完整语义、预算例子、100K 下限及合成 usage 验证边界见 [AUTO_COMPACTION.md](AUTO_COMPACTION.md)。
