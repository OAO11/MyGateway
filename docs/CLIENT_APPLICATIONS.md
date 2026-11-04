# 客户端安装管理（V0.2.26）

客户端页采用已安装 / 未安装列表。每行显示客户端图标、名称、版本和状态。安装项目显示探测到的完整命令路径，npm 项目同时显示包目录；长路径截断显示，悬停可以查看全文。正常状态下保持紧凑，有更新或失败时展开状态信息。检测到已安装且支持网关接入的客户端才显示“配置”按钮和表单；未安装或检测中只显示安装入口，安装成功后自动显示配置，卸载 / 检测缺失后隐藏。隐藏不删除已有配置，也不写入文件。“配置”展开既有网关接入，不混用安装路径与配置文件路径。

## 应用目录与渠道

| 应用 | 固定 npm 包 | 命令 |
|---|---|---|
| Claude Code | @anthropic-ai/claude-code | claude |
| Codex | @openai/codex | codex |
| OpenCode | opencode-ai | opencode |
| Gemini CLI | @google/gemini-cli | gemini |
| Grok Build | @xai-official/grok | grok |
| OpenClaw | openclaw | openclaw |
| Pi | @earendil-works/pi-coding-agent | pi |
| MiniMax Code | @minimax-ai/code | mcode |
| Kimi Code | @moonshot-ai/kimi-code | kimi |
| DeepSeek Harness | @deepseek-ai/dsh | dsh |

目录仅保留以上十个提供官方 npm 包的客户端。未安装项目提供“安装”，点击后只读获取 npm 全局 prefix 与官方 latest 版本，展示包名、版本和目录；确认才运行 npm。已核验的 npm 安装支持卸载、单项升级和全部升级。界面与 IPC 不提供官方安装器、桌面安装器、Bun 或系统卸载指引入口。重新检测发现同名现有安装但不能确认 npm 身份时保留真实路径并禁用卸载 / 更新，不将其替换或另装一份。

应用目录与协议适配分离。网关供应商 / 模型接入仍为 Codex、Claude Code、OpenCode、Pi 四种；新增目录项目的模型连接在其自身配置中设置，不会虚构接入成功、会话管理或网关协议支持。未安装目录项不会因此出现在全局日志客户端筛选中。

## 官方图标

所有十项统一使用官方发布的原始图像，安装列表、会话、用量及全局日志共享同一图标组件。图像随包本地加载，按原比例显示，不再使用自绘 SVG 或其他品牌的回退图标。来源与 SHA-256 见 CLIENT_ICONS.md 和 assets/clients/sources.json。

## npm 操作与核验

- 通过 PATH 中的 Node.js 直接运行 npm-cli.js，shell:false、隐藏窗口。读取当前全局 prefix，不写入 npmrc，不选择随意的新目录。确认时固定包名、目标版本与目录；执行前再次核对 npm 工具、目录及安装状态，拒绝覆盖已有程序或残留安装。
- 新安装使用官方 registry；作用域包同时固定该作用域的 registry，目标固定为本次确认的版本，不运行未固定的 latest。启用 engine-strict；Node 版本不满足时展示 npm 的具体错误。允许官方包安装脚本，npm 11.16+ / 12 传入固定 allow-scripts；MiniMax 同时允许其官方要求的 better-sqlite3。
- 安装后重新检测，核对当前命令路径、npm shim、包名、bin、实际版本和 prefix；进程退出成功并不直接代表安装成功。官方 DeepSeek latest 允许预发布，并核对完整预发布版本。不会因用户未点击而安装或重试。
- data/client-installations.json 仅记录核验过的安装目标 prefix，便于全局目录尚未进入 PATH 时重新发现命令。该记录不改写系统 PATH，不让新终端自动获得命令；如终端找不到命令，请将显示的全局目录加入 PATH 并打开新终端。读取时只接受固定 npm 客户端 ID 与有效绝对目录。
- 卸载前验证当前 launcher / 包元数据 / bin / prefix，确认后复验身份指纹。拒绝链接包、作用域越界链接或已变化安装。只卸载所选包，不运行卸载脚本，不删除用户配置、密钥或会话，不结束正在运行的 CLI。存在另一份安装时会继续显示其真实路径。
- 安装 / 卸载 / 单项更新 / 全部更新共用互斥锁。版本检查只读；正在进行变更时不启动另一安装器。确认弹窗与既有界面统一，运行中阻止重复确认和取消；十分钟超时仅结束本次安装器树。安装器可能留下部分文件，失败后显示实际检测状态与原始错误，不伪造回滚成功。
- 失败详情沿用统一信息弹窗，保留错误输出、退出码、系统错误及实际路径；清理终端控制字符并遮盖凭据。查看详情不会触发安装或重试。

## 官方依据（2026-11-03 核对）

目录包名、bin 和最新发布元数据核对 npm 官方注册表与对应官方说明；版本从运行时读取，不把此日期的版本固定在程序中。

- Gemini: https://geminicli.com/docs/get-started/installation/
- Grok: https://x.ai/cli
- OpenClaw: https://docs.openclaw.ai/install
- MiniMax: https://github.com/MiniMax-AI/minimax-code
- Kimi: https://www.kimi.com/code/docs/en/kimi-code-cli/guides/getting-started
- DeepSeek: https://github.com/deepseek-ai/deepseek-harness
- Pi: https://github.com/earendil-works/pi

验收只使用临时目录与合成 npm CLI，真实执行生产前缀解析 / spawn / 探测 / IPC / 弹窗，绝不对用户已安装 CLI 执行安装或卸载。不把此验收写成真实上游安装器兼容性保证。
