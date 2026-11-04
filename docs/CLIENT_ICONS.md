# 客户端官方图标

2026-11-03 逐项核对。十个 npm 客户端使用官方产品 / 品牌发布的原始图像，不自行绘制、描摹或从第三方图标库取近似图。图像字节不变，界面仅等比缩放；保留源文件自带的底色和留白，不附加底色、裁剪、滤镜或重染色。

所有文件随 EXE 打包，界面只加载本地资源。来源、取得日期、字节数与 SHA-256 见 assets/clients/sources.json；未知历史客户端不冒用其他品牌图标。该变更覆盖客户端、用量、全局日志、会话与确认窗口中的客户端标识。

| 客户端 | 文件 | 官方资源地址 | 说明 |
|---|---|---|---|
| claude | claude.svg | https://claude.com/icon.svg | Claude 官网原始 SVG |
| codex | codex.png | https://avatars.githubusercontent.com/u/14957082?s=200&v=4 | OpenAI 官方组织发布的 Blossom 标识，用于识别 Codex npm CLI |
| opencode | opencode.png | https://opencode.ai/favicon-96x96-v3.png | OpenCode 官网原始图标 |
| gemini | gemini.png | https://geminicli.com/icon.png | Gemini CLI 官网原始终端图标 |
| grok | grok.jpg | https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/4a/02/51/4a025196-10ca-fe17-1591-c775eae939f8/AppIcon-0-0-1x_U007epad-0-0-0-1-0-0-0-85-220.png/512x512bb.jpg | Grok 官方 App Store 发布的产品原图，Lookup API 发布者为 X Corp.；官网品牌资源连接超时，采用官方商店原始图像，不改绘 |
| openclaw | openclaw.svg | https://openclaw.ai/favicon.svg | OpenClaw 官网原始 SVG |
| pi | pi.svg | https://pi.dev/logo-auto.svg | Pi 官网原始彩色 SVG |
| minimax | minimax.ico | https://www.minimax.io/favicon.ico | MiniMax 官网原始品牌图标，用于识别其 Code npm CLI；未采用其他 Agent 产品的图标 |
| kimi | kimi.png | https://raw.githubusercontent.com/MoonshotAI/kimi-code/fc3b521b8b68468268bb4cfe7f45008ce08b2b99/apps/vscode/resources/kimi-icon-storefront.png | Kimi Code 官方仓库原始应用商店图标 |
| deepseek | deepseek.svg | https://www.deepseek.com/harness/favicon.svg | DeepSeek Harness 官网原始 SVG |

Grok 图像来自 Apple 官方 App Store 产品 https://apps.apple.com/us/app/grok/id6670324846，Lookup API 实测发布者为 X Corp.，资源地址与返回的 artworkUrl512 一致。官网品牌资源在本机连接超时，因此采用官方商店发布的原图。Codex 使用 OpenAI 官方组织的 Blossom 标志，不使用 Codex 自带技能中的书本 / 文档图标。MiniMax 使用官方网站品牌图标，不使用 agent.minimax 产品站另一形象。

资源用于准确识别相应客户端；名称、标志及商标属于各自所有者，不代表授权合作或背书。
