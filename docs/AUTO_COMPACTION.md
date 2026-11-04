# CLI 自动压缩（V0.2.9）

## 不需要开启 1M 才能自动压缩

本工具管理的 **Codex、Claude Code、OpenCode** 默认开启原生自动压缩。没有额外的“开启压缩”勾选项；1M 只改变当前模型的总上下文窗口。取消 1M 后，自动压缩仍然开启，目标随基础窗口恢复。

| 有效总窗口 | 90% 目标 |
|---|---:|
| 1,000,000 | 900,000 tokens |
| 272,000 | 244,800 tokens |
| 200,000 | 180,000 tokens |
| 128,000 | 115,200 tokens |

保存供应商后，进入客户端接入页选择模型并点击“保存并同步”；如受管字段被外部修改，需要在网关里确认冲突。同步成功后**重启 CLI**，不需要再输入 `/compact`。CLI 已缓存的模型目录/设置不会被网关热修改。

模型行的窗口下面始终显示自动压缩目标。编辑窗口、输入预算或切换 1M 会立即更新，悬停可看实际预算和提前触发的原因。客户端接入页还显示各 CLI 的实际预算：Claude 混用不同自定义窗口时，根据当前暂存的直连/聚合选择计算最小窗口。供应商库存页编辑窗口时保留输入焦点，保存后在接入页更新对应预算提示。

## 目标与安全输入预算不同

共享规则：

```text
W = 当前模型有效总窗口（勾选 1M 时为 1,000,000）
T = floor(W × 90%)
B = min(T, 当前最大输入预算)
```

总窗口包含指令、历史、工具定义/结果、输出和推理等，不是纯输入。原有 `maxInput` 为输出预留空间后的输入预算；手动或上游给出的更小限制仍保留。

因此可能在 90% **之前**压缩，而不是等到已经超过输入预算：

| 示例 | 总窗口 | 原最大输入预算 | 90% 目标 | 导出的安全压缩预算 |
|---|---:|---:|---:|---:|
| 272K，输出预留 8,192 | 272,000 | 263,808 | 244,800 | 244,800 |
| 1M，输出预留 8,192 | 1,000,000 | 991,808 | 900,000 | 900,000 |
| 1M，输出预留 128,000 | 1,000,000 | 872,000 | 900,000 | 872,000 |
| 272K，输出预留 128,000 | 272,000 | 144,000 | 244,800 | 144,000 |

本网关没有把基础 `contextWindow/maxInput/maxOutput` 改写成压缩后的值，也没有扩大上游容量。自动压缩在 CLI 原生检查点执行，不是在每个生成中的 token 到达时中断模型。单条超大的新输入/工具结果、账户上限或错误的容量声明仍可能导致上游拒绝请求。

## 各客户端的实际配置

### Codex

- 每个路由模型在本地目录中写入 `auto_compact_token_limit=B`。
- `effective_context_window_percent=100`，总窗口不再被额外显示为 95%；提前压缩由独立预算承担。
- 清除全局 `model_context_window`、`model_auto_compact_token_limit` 和 `model_auto_compact_token_limit_scope`，不让 1M 的阈值或只计压缩后新增内容的覆盖影响模型切换。
- 已验证 0.164.0 与隔离安装的 0.166.0 对 My Gateway 自定义供应商的自动压缩会发起真实 `/responses` 摘要请求并更新自己的会话历史；网关仍做原生透传，不需要用户手动发送命令。

### Claude Code

- `autoCompactEnabled=true`。
- 按路由写入 `modelSettings.<路由ID>.autoCompactWindow`；去除过期的顶层压缩窗口和设置文件里的全局环境阈值。
- 将 `DISABLE_AUTO_COMPACT`、`DISABLE_COMPACT`、`CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT` 显式设为 `"0"`，不保留“关闭全部压缩”或“只等超限错误”的受管设置。
- Claude 原生模型窗口优先：例如 Sonnet/Opus 4.6 不带 `[1m]` 时是 200K，不能靠网关写一个 272K 标签把其原生容量变大；该情况按原生 200K 的 90%（180K）和更小输入预算提前压缩。原生 1M 型号/`[1m]` 则按 1M 预算处理。
- 对 Claude 不认识的、没有 `[1m]` 的自定义路由，使用官方 `CLAUDE_CODE_MAX_CONTEXT_TOKENS` 声明窗口，并保持自动压缩开启。CLI 只有一个全局未知模型窗口；同时选择多个不同大小的未知非 1M 模型时，用其中的**最小窗口**声明，并让逐路由阈值适应它，防止较小模型被错误放大。单个未知 272K 模型可实际显示 272K 并按 244,800 触发；1M 后缀不受这个未知非 1M 窗口限制。
- 原生设置仅接受 100K–1M；如果安全预算低于 100K，界面会提示 CLI 下限，不能宣称该特殊模型也能精确按 90% 压缩。请增加窗口/输入预算或减少输出预留。
- 保留 effort、hooks、permissions 和非网关模型设置。逐模型窗口设置要求 >=2.1.288；本机实测 2.1.309。

### OpenCode

- 本机 1.19.4 会忽略当前网站 schema 中的 `compaction.buffer="10%"`，所以**不依赖该无效字段**。
- 使用实际支持的 `compaction.auto=true`、`compaction.reserved=0`，每个模型导出 `limit.input=B`。
- 这里的 `limit.input` 是给 CLI 的**可用输入/压缩预算**，是原最大输入预算的安全子集；不是声称上游硬上限降低了。`limit.context`、`limit.output` 和网关保存的基础限额保持原值。
- 原生超限检查根据当前模型的输入预算触发摘要，所以在 1M 与 272K 混合目录里切换不会沿用一个全局 100K 预留。移除不被本机版本支持的旧 `buffer` 字段；用户的 `keep/prune` 等保留策略不接管。
- 当前配置同步要求已验证的 >=1.19.4。

## 边界与失败

- **真实语义压缩由 CLI 和当前上游模型完成**，不是网关直接删除旧消息、裁切字符串、假造摘要或注入按键。CLI 保留它自己的工具配对、最近轮次、摘要和本地会话状态。
- 摘要请求仍使用所选供应商/模型、原生协议和原有脚本信任边界；没有官方账号回退、跨协议转换、失败时偷换供应商或绕过脚本审批。
- 上游不接受摘要请求、原生协议或模型参数时会出现 CLI/上游错误；自动压缩不是供应商兼容性、容量或摘要质量的证明。
- 摘要请求属于真实上游推理，可能消耗 token；统计沿用实际返回的 usage，不虚构节省量/成本。
- 本工具只管理自己的受管文件字段。项目配置、组织托管策略、启动参数或终端继承的 `CLAUDE_CODE_AUTO_COMPACT_WINDOW`、`OPENCODE_CONFIG_CONTENT` 等更高优先级覆盖仍可能改变行为；不会偷偷修改系统环境、组织策略或权限设置。
- 当前承诺范围是上述三个已接入 CLI。任意其他 HTTP 客户端/未来 CLI 的本地会话历史不会因为经过代理就自动重置；新增客户端需要独立原生适配，不能把代理侧消息裁切冒充其本地压缩。

## 验证入口与范围

```powershell
npm run test:compact
npm run test:compact-ui
npm run test:compact-cli
npm test
npm run check
```

真实安装版本的 11 个场景覆盖：Codex 的 1M/272K/128K，Claude 的 1M/原生 200K/自定义 272K/128K，OpenCode 的 1M/272K/128K，以及 Claude 已有规范模型名压缩阈值的冲突兼容场景。验证自动摘要调用、原生压缩事件/会话记录、低于阈值不压缩、越过阈值压缩、摘要被后续请求携带和任务继续。

**这些测试使用隔离目录、本地 HTTP 验证上游和合成 usage 计数，不是实际塞满 1M token 的真实供应商负载测试。** 原生机制已测并不证明用户渠道可接收 1M 或其摘要质量。真实长会话和脚本渠道需用户上游授权后另做验收。证据在 `.test-artifacts/auto-compaction-*.json`。

## 来源（2026-11-02 复核）

- https://developers.openai.com/codex/config-reference/
- https://developers.openai.com/codex/model-catalogs
- https://code.claude.com/docs/en/settings-reference#autocompactenabled
- https://code.claude.com/docs/en/settings-reference#modelsettings
- https://code.claude.com/docs/en/model-config#set-the-auto-compact-window
- https://code.claude.com/docs/en/model-config#correct-the-window-for-a-gateway-or-custom-model-id
- https://opencode.ai/docs/config/#compaction
- https://opencode.ai/config.json （与本机实际配置加载结果对照，不把网站新 schema 当作已安装 CLI 能力）

V0.2.10 回归：独立安装 Codex 0.166.0，1M/272K 均经本地合成 usage 触发原生摘要（目标 900,000/244,800）。测试不更新真实安装、不访问付费上游；它验证客户端触发行为，不代表真实百万 token 推理负载。


V0.2.16：Pi 1.4.0+ 使用独立逐模型 compaction.modelOverrides，reserveTokens=窗口-最小输入预算；272K/1M 阈值分别为244800/900000（Pi 严格大于后触发）。已在隔离真实 CLI 中验证自动压缩会话条目、继续请求及三协议转发，详见 CLIENT_DISCOVERY_PI.md。
