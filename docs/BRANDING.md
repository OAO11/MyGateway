# 应用 Logo 与 Windows 图标

v0.3.7，2026-11-04。

原图为用户提供的 `design/branding/logo-source.png`，1254 × 1254。保留蓝色渐变 G、折面和四角星。SHA-256 及生成资产校验值位于 `assets/branding.json`。

- `assets/logo.png`：512px，裁去原图外部画布，保留白色圆角底板，显示于侧边栏。
- `assets/icon.png` / `assets/icon.ico`：应用窗口、EXE、资源管理器和任务栏图标。ICO 包含 16/20/24/28/32/40/48/64/96/128/256px；40px 及以下使用紧凑标记，大尺寸保留原图底板。
- `assets/tray.ico`：独立托盘图标，包含 16/20/24/28/32/40/48/64px。从原图遮罩提取 G 和星形，去掉留白和背景阴影，提高小尺寸浅色折面对比度。小尺寸使用 32 位 BGRA DIB、透明通道和 AND 遮罩，避免让 Windows 从一张大 PNG 缩小。
- `assets/mark-*.png`：标题栏按显示缩放选择适合的源尺寸；标题栏显示为 16 CSS px。
- Windows 的正常窗口和启动错误窗口均使用 ICO；Tray 直接接收 ICO 路径。非 Windows 保留 PNG 路径。

重新生成：`npm run build:icons`。仅重新生成需要 Python 3 和 Pillow（本次 11.1.0）；日常启动、构建和用户运行不依赖 Python。脚本 `scripts/build-app-icon.py` 的路径只用于裁剪原图像素，未重画 Logo。保留原始大图在 design 目录，不装入 EXE。

预览输出：`.test-artifacts/branding-20261104/logo-preview.png`，包含原图、Logo、原生像素尺寸，以及浅/深背景上的 2 倍最近邻检查。图标尺寸本身限制细节数量，16px 的星形会比大图简化。

发布前验证资源和打包归档一致性、EXE 内嵌图标、隔离数据下窗口关闭后保留托盘并可恢复，以及便携版冷启动。不要为刷新图标删除用户数据或修改真实客户端配置；旧进程需从托盘退出后启动新 EXE。
