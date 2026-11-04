# 模型广场与客户端界面 · v0.3.2

日期：2026-11-03。依据 img/4模型广场.png 与 img/5客户端.png 调整现有桌面界面。

## 本轮调整

- 添加/编辑供应商：模型空列表移除立方体插画，保留说明与选择模型、手动添加入口。
- 模型广场：大标题、管理供应商入口、独立搜索按钮、圆角搜索与供应商筛选条、数量显示及虚线空状态面板；真实模型继续以两列参数卡展示。
- 供应商下拉框：展开面板与界面统一浅色背景、蓝色选中项、圆角、阴影和滚动。支持鼠标、方向键、Home/End、Enter、Escape、Tab 和输入前缀定位；背景刷新保留当前焦点及展开状态。停用/删除当前供应商时仍自动回到全部供应商。
- 客户端：蓝色插头标题图标、更新说明横条、已安装与未安装分组、安装路径与 npm 包目录、版本/状态列及配置/卸载/安装按钮。可用升级在对应客户端下方显示。配置仍通过对应客户端的折叠区域展开。
- 所有页面继续使用公共标题栏、九个唯一导航入口和原始本地官方客户端图标。页面内容按窗口高度滚动，较窄视口调整间距和筛选条换行。

## 实现

样式集中于 src/renderer/catalog-clients.css，仅影响模型广场与客户端页面。供应商空列表调整位于 providers.css。provider-filter.js 为模型广场的供应商 select 增加可访问的下拉界面，仍由现有 change 事件驱动筛选，不改供应商数据。

保留真实模型参数、已启用/上架筛选、供应商模型库与客户端接入隔离、npm 安装/卸载确认、版本升级确认、执行进度和失败详情。截图中的版本和安装路径使用隔离测试数据，未安装或升级本机客户端。

## 验证

- node --test test/model-plaza-view.test.js test/client-applications-view.test.js test/client-update-view.test.js
- node scripts/model-plaza-smoke.mjs：真实模型与供应商筛选、下拉框鼠标与键盘交互、后台刷新、模型管理跳转、布局和菜单持久化。
- node scripts/client-applications-smoke.mjs：隔离 npm 目录验证安装/卸载取消和确认、错误详情、配置展开、后台刷新、官方图标及状态分组。
- node scripts/ui-reference-smoke.mjs：九个页面在三组尺寸/缩放下检查及公共操作回归，确认供应商模型空列表无图标。
- npm run check：全部 JavaScript 语法校验。

打包验收使用 .test-artifacts 内的程序和独立测试目录。源码与包内 ASAR 对照校验后，再发布便携 EXE；release/data、release/script 和真实客户端配置保留。
