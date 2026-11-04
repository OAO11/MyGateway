# V0.1 验证记录（2026-10-29）

## 环境
- Windows x64
- Node.js 24.13.0
- Electron 40.10.6
- Codex 0.164.0
- Claude Code 2.1.309
- OpenCode 1.19.4

## 已通过

1. `npm run check`：src / scripts / test JavaScript 语法检查。
2. `npm test`：11 项测试，包括供应商固定路由、直连/聚合、同名模型不合并、未知模型拒绝、协议隔离、模型发现保留人工配置、认证替换、Cookie 不透传、SSE 首块实时输出、重定向阻断、故障不换供应商、Messages 工具块与 beta/version 透传、count_tokens、OpenCode 路由隔离、配置备份/冲突/恢复、损坏配置不覆盖、重复同步后恢复原始不存在状态、持久化重启。
3. `npm run test:desktop`：实际 Electron 隔离用户目录运行。创建供应商、模型发现、逐模型勾选、供应商选择、三个客户端配置写入与恢复、DPAPI 持久化、preload 隔离、窗口关闭隐藏而不是退出、托盘存在。无渲染 JS / CSP 错误。
4. `npm run test:codex`：本机真实 Codex app-server，在隔离 CODEX_HOME、严格配置检查下 initialize/model/list；返回 `gpt6.1-sol(A)` 和 `gpt5.6-sol(A)`，模型 ID 稳定包含供应商。
5. `npm run test:opencode`：本机真实 OpenCode models，在隔离配置目录加载两家独立 Provider 的同名模型。
6. `npm run test:claude`：本机真实 Claude Code，用隔离 settings.json，通过本地网关访问本地 HTTP 测试上游；生成的真实 model 和上游认证正确；客户端读取 SSE 并成功结束。该测试不调用真实模型，也不证明模型质量或工具执行兼容。
7. `npm audit --omit=dev --registry=https://registry.npmjs.org`：生产依赖 0 漏洞。默认 npm 镜像未实现 audit 接口，随后使用官方 registry 完成检查。
8. `npm run dist`：Windows x64 便携 EXE 构建。

测试证据（开发机）：`.test-artifacts/` 下截图与 JSON。

## 已通过的打包版验收
- `node scripts/packaged-smoke.mjs`：实际打包版窗口、托盘、网关、关闭隐藏；第二实例退出并重新显示第一实例。测试未同步真实用户 CLI 配置。
- `node scripts/portable-smoke.mjs`：最终单文件便携 EXE 的真实解压启动、主窗口、托盘、本地网关均通过。测试专用 CDP 仅由命令行临时启用，正常启动不会开放调试端口。
- 便携自解压壳不适合 Playwright Electron 直接启动握手；改用正常启动后临时 CDP 连接完成实际验收。

## 不应声称已验证
- 真实 NewAPI / Sub2API 账号与付费模型推理。
- Claude 交互 `/model` 菜单的逐行截图验收（当前验证生成设置和真实本地请求链路）。
- 真实模型工具执行、多轮任务成功、百万 token 压力、长时间运行。
- 每一上游实现的 responses/compact、特定 beta、缓存等完整行为。
- Windows 登录启动的真实注销/登录验收、代码签名或 SmartScreen 信誉。

## 开发中发现并修复
- Windows .cmd 包装器必须正确使用 windowsVerbatimArguments，否则版本检测失败。
- Playwright Electron 上下文异步等待不能依赖跨隔离 world 的 waitForFunction 返回值，测试改为显式 IPC 轮询。
- 重复同步时 original=null 必须保留，不能误把首次生成的文件作为“原始文件”。
- 保留压缩响应 content-encoding；阻止指向本工具的直接环路 URL。
