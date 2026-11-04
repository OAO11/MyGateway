# 架构与边界

- `src/core/domain.js`：数据验证、模型发现合并、按客户端模式生成路由、稳定 ID 映射。
- `src/core/gateway.js`：HTTP 回环服务、认证、白名单端点、上游原生请求、流式与取消传播。唯一允许的目的地为当前模型所属供应商。
- `src/core/usage-parser.js`：有界JSON/SSE/压缩响应观察，累计usage合并、缓存/首字归一化，不改变代理字节。
- `src/core/usage-db.js` / `usage-service.js` / `usage-worker.js`：data内SQLite工作线程、完整历史、过滤快照分页和全范围聚合，不自动截断。
- `src/core/script-files.js`：EXE旁script内容指纹副本、无覆盖复制、读取校验、V1迁移与失败保留；原件路径不持久化或清理。
- `src/core/script-registry.js` / `script-runtime.js` / `script-bridge.js`：审批指纹/加密配置、按供应商自有实例、请求票据与固定上游桥。
- `src/desktop/script-host.cjs`：Electron utility进程内的受信CommonJS factory，独立于main/renderer，不是恶意代码沙箱。
- `src/core/script-log-*` / `script-output.js`：流式行脱敏、洪泛保护、加密日志正文和SQLite worker分页。
- `src/core/store.js`：原子 JSON 持久化；加密由桌面 `safeStorage` 注入。测试使用独立 codec，不可用于生产。
- `src/core/catalog.js`：Codex 0.164.x 保守目录。不访问官方目录。
- `src/core/config.js`：独立客户端配置生成、JSONC 合并、加密基线备份、hash 冲突拒绝与恢复。
- `src/core/detect.js`：本地 CLI 版本检测（隐藏子进程窗口），同步版本门禁。
- `src/desktop/storage.cjs` / `storage-key.ps1`：ready 前的 EXE 相对 data、逐文件迁移、Local State/DPAPI 验证与可重试清理。
- `src/desktop/confirmation.cjs` / `session-confirmation.cjs`：主进程持有确认状态/私有删除 token，主窗口 HTML dialog 展示；随机确认 ID、精确 sender/frame 验证，准备/执行期间不创建子窗口。
- `build/installer.nsh` / `scripts/installer-manifest.cjs`：NSIS 可选目录、精确程序文件清单卸载，不递归清理 data 或 script。
- `src/desktop`：Electron 主进程、安全 preload、IPC 允许列表、单实例、系统托盘。
- `src/renderer`：本地中文 HTML/CSS/JS 界面，无远程资源。

## 来源

实现前读取当前官方文档，并用本机实际版本验证：
- https://developers.openai.com/codex/model-catalogs
- https://developers.openai.com/codex/config-reference/
- https://developers.openai.com/codex/app-server
- https://code.claude.com/docs/en/settings-reference#modelpicker
- https://code.claude.com/docs/en/llm-gateway-protocol
- https://opencode.ai/docs/providers/

## 工程取舍

初版使用 Electron + Node 原生 HTTP 与 JSON 本地存储，配置不引入数据库或后台服务；请求用量/脚本日志使用本地 SQLite worker，不引入 Redis。v0.2.14 起供应商库存管理与客户端选择分离：供应商 CRUD 不写 CLI，接入页保存时仅同步目标客户端。受管字段冲突使用统一自定义弹窗确认，不覆盖无关设置。供应商状态立即作用于网关权限，模型目录在同步后重启 CLI 加载。

本地模型目录模板由项目自有简洁指令构成，客户端安全层不由模板替代。目录成功加载不等于上游接受 reasoning=high、工具 schema 或每种 Codex 行为；真实端到端兼容需后续供应商验收。


## V0.2.9 自动压缩架构

`context-compaction.js` 提供窗口90%目标、安全输入预算、Claude原生/未知窗口策略，主进程配置生成和隔离renderer提示共享规则。`config.js/catalog.js` 把规则交给各CLI原生压缩，而不是在 `gateway.js` 里裁切历史或估算token；网关传输、固定供应商路由、脚本审批和usage观察边界不变。

Codex逐模型catalog阈值；Claude开启压缩并写逐路由modelSettings和未知非1M模型全局最小窗口；OpenCode 1.19.4忽略新buffer字段，改用逐模型安全limit.input及reserved=0。存储的原始能力值保持不变。新增受管字段进入签名、冲突和加密恢复；只清理由受管字段删除造成、且目标配置不存在的空祖先，保留effort/retention/permissions等无关设置。

原生CLI在自己的检查点请求真实语义摘要，维护工具配对和会话续接。此机制不接管任意第三方CLI内部状态，不修改组织/系统配置。验证只使用隔离数据、本地上游与合成usage；详见 `AUTO_COMPACTION.md`。


## V0.2.10 删除确认与客户端版本管理

`confirmation.cjs` 统一主进程确认生命周期，`action-confirmation.js` 仅展示白名单字段和回传确认 ID；会话删除仍由 worker 准备范围并校验 token，renderer 不持有 token。HTML dialog 与内容列表分离；对话框打开时主内容不重绘，阶段变化只更新弹窗，无动画/缩放。普通 IPC 的 confirmed 参数仍不能绕过确认。

`client-updates.js` 仅请求固定官方 npm 包的 latest 元数据，稳定版本数字比较；识别当前 shim/package/安装目录后生成固定 argv，`shell:false` 隐藏启动更新器。主进程操作只在自定义更新确认后调用安装，固定目标版本、更新前复核路径与版本、更新后实测版本，失败不会标记成功。未知安装方式只提供官方说明。检查/安装互斥，IPC 变更队列与执行中退出保护保留。

Claude `DISABLE_AUTOUPDATER`、OpenCode `autoupdate` 加入受管字段的签名/冲突/加密基线恢复。配置生成和只读检测子进程阻止 CLI 自行后台安装；不修改组织策略或外部包管理器。版本更新不代表自动放宽协议兼容门禁。详情见 `CLIENT_UPDATES.md`。


## V0.2.11 会话状态恢复

`sessions-view.js` 用单调请求序号丢弃旧异步会话快照；开始删除使已有快照失效，取消、成功或异常的 finally 都重新读取状态，最后清除本地 pending。主渲染在确认与 pending 期间保持列表，操作结束后即使异常也执行重绘。实际 worker 的 scanning/deleting 仍参与禁用判断，不以强制启用按钮绕过后台互斥。新增回归包含延迟旧 busy 快照晚于取消后空闲快照返回、失败后再次删除和批量取消续操作。

## V0.2.12 手动批量升级与光标

ClientUpdates.planAll固定本次可升级且支持原位安装的目标；updateAll在统一互斥内先复核整个预览，再逐项复用performUpdate的原安装目录/版本校验和实际版本验证。单项失败记录结果并继续，batchSnapshot提供队列进度与完成结果，失败不自行重试。检查进行中不能开始安装，批量期间检查不覆盖状态。主进程updateAllClients仍通过同源IPC变更队列和主窗口确认Controller，渲染层不能传入目标队列或绕过确认。

client-update-view共用工具栏显示自动检查频率、可升级数量、原渠道提示和批量结果。全局button:disabled光标改为not-allowed，避免未选择会话等正常不可用状态误示等待；不改变sessions禁用条件或删除worker边界。

## V0.2.13 模型列表滚动边界

供应商表单的dialog-scroll是唯一外层滚动区，标题/页脚不收缩，滚动区min-height:0、overscroll-behavior:contain，背景页面不接收溢出滚动。model-list纵向允许链式滚动，并在实际wheel事件的顶部/底部（包含无内部溢出的短列表）把纵向增量交给外层；中段保持原生滚动，Ctrl/Meta缩放、Shift/横向滚动不接管。处理位于稳定列表容器，不随模型行重绘增加监听器。

provider-scroll-smoke通过正常添加/选择/保存/编辑流程，以真实wheel和拖动原生滚动条验证两个/八十个模型、选择弹窗多选后滚动、模型表头、边界传递、三种窗口尺寸与参数重绘；没有用程序写入scrollTop冒充用户滚动。scrollTop写入仅用于安排边界起点，结果通过真实输入和观测确认。

## V0.2.14 库存与客户端选择、统一弹窗

供应商模型 listed 表示是否收录；clients.*.modelIds 保存独立路由 ID 选择。启动时只在应用存储内从旧 model.clients 迁移既有选择，后续库存新增不扩展客户端路由。纯 routing.js 由主进程和隔离渲染进程共享，路由同时受库存、协议、供应商模式和客户端模型选择限制。客户端页使用暂存草稿，只有 setClient 写入选择并同步该客户端。供应商保存、导入、删除、网关启停及重新检测没有隐式 CLI 写入。

ConfirmationController 持有随机 ID、展示握手、取消与执行状态；config/trust/confirm/file/delete/update 共用主窗口内 dialog，精确验证 sender/mainFrame/URL。配置冲突保留 preview token 与 DPAPI 备份；脚本审批仍绑定指纹。文件选择在同一确认窗口浏览，拒绝链接/硬链接、非普通文件、错误扩展名和超限输入；导出要求覆盖确认并校验目标未变化。启动错误使用独立 sandbox BrowserWindow，自定义页面仅展示文本并提供关闭。应用源码没有 Electron native dialog 调用。

## V0.2.15 全局请求日志

`request-log.js` 从实际请求提取思考强度、从上游结构化错误提取说明并脱敏。gateway 保存上游真实 HTTP 状态，usage-parser 继续旁路观察 JSON/SSE/压缩响应；用量库事务迁移到 schema 2，历史列不改写。`global-logs-view.js` 独立管理筛选、分页快照、实时开关、滚动和旧结果序列保护，与用量统计共用 usageQuery；不记录完整对话。供应商 kind 仅保留旧数据兼容，新建默认 custom，表单不提供平台分类。


### V0.2.16 客户端注册与 Pi

client-registry.js 提供纯客户端元数据和原生协议决策，供 renderer/core/desktop 共用。detect.js 每次扫描重新读取 Windows 环境 PATH（隔离显式环境不读真实注册表）；ClientUpdates 对新检测快照串行刷新，防止旧检查吞掉新增客户端。Pi 通过 pi-config.js 导出两份配置，managed-config 仅接管网关供应商及相应设置；auth.json 不写入。Pi 使用独立网关前缀与客户端日志维度。

## V0.2.18 客户端、设置、连通性与启动

preferences.js 统一菜单规范化、完整顺序校验和端口输入校验；settings-view.js 保留尚未保存的端口/排序草稿，providers-view.js 管理勾选与脱敏测试状态。provider-checks.js 独立维护共享并发队列与配置指纹，拒绝陈旧配置并丢弃过时结果，测试不进入配置变更队列。Gateway.rebind 先绑定再提交状态，保存失败释放新监听，成功后让旧连接排空。显式端口保存只同步具备接管记录的客户端，继续沿用备份/冲突令牌。

单实例标识在生产版固定于当前用户，取锁先于迁移，拒绝启动的进程不会打开活动profile；重复启动提示可在界面创建前排队并复用info确认窗。日志worker不再阻塞主窗口加载；启动校正无变更时不写state。便携包使用useZip直接APP_DIR分支（NSIS无压缩直接文件），每次独立$PLUGINSDIR解压，既有原EXE路径环境变量继续决定data/script位置。详细验收见CLIENTS_SETTINGS_STARTUP.md与task-file验证记录。

启动DPAPI预校验调用随包编译的storage-key-validator.exe（.NET Framework ProtectedData、CurrentUser）；进程仅输入加密Local State blob，严格返回OK/失败，解密字节只在子进程内校验长度并清理。源码与编译器/二进制哈希一致才复用已有构建，正式包核对额外资源。


## V0.2.25 npm 目录与官方标识

APP_IDS 仅含十个有固定 npm 包的客户端；CLIENT_IDS 仍为四种网关适配。安装 / 卸载 / 升级执行链只接受核验过的 npm 身份，不支持原生安装升级命令，不暴露官方安装器 / 其他渠道入口。同名未知安装仍参与发现，以阻止重复覆盖安装。client-icons.js 在客户端页、用量、会话及日志中统一加载 assets/clients 的原始官方图像；sources.json 记录原始来源和哈希，图标不发起运行时网络请求、不绘制替代标记。包内一致性核验同时覆盖图像和清单。
