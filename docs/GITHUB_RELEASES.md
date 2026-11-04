# GitHub 上传与 Releases

仓库：`https://github.com/OAO11/MyGateway.git`。项目为 Windows x64 Electron 桌面程序，当前版本 `0.3.7`。

## 上传范围

Git 跟踪源码、测试、构建脚本、运行时资产、`design/branding/logo-source.png`、说明文档和锁文件。

以下只留在本机并被 `.gitignore` 排除：

- `release/`：本地 EXE、真实 `data` / `script` 及预览。
- `.test-artifacts/`、`node_modules/`：可重新生成的测试、构建和依赖。
- `build/storage-key-validator.exe`、同名 JSON、`build/payload-files.nsh`：构建时从源代码生成。
- `img/`、`task-file/`：原始 UI 参考图、本地交接与历史验收记录。
- 本地数据目录、环境变量文件、日志、数据库和私钥文件。

不要把整个文件夹拖到 GitHub 网页上传；网页上传不会读取本机 `.gitignore`。使用 Git 或 GitHub Desktop，以 Git 的待提交清单为准。

## 首次上传

本地 `main` 已接到远端现有初始提交，保留原有 Apache-2.0 许可证；`origin` 已设置为上述地址。源码已暂存，使用有仓库写权限的账户提交并上传：

```powershell
git status --short
git add .
git commit -m "Initial import of My Gateway v0.3.7"
git push -u origin main
```

首次提交需要有效的 Git 作者名称和邮箱；如 Git 提示缺失，在本仓库用 `git config user.name` / `git config user.email` 设置自己的身份。若上传前远端出现了其他新提交，先 `git fetch origin` 并正常合并；不要强制覆盖远端历史。

## 自动发布

确认 `package.json`、`package-lock.json` 两处版本以及界面版本一致。推送对应标签：

```powershell
git tag -a v0.3.7 -m "My Gateway v0.3.7"
git push origin v0.3.7
```

`Windows Release` 工作流在 `windows-2022` / Node.js 24 上依次执行：

1. 检查标签格式、版本和标签提交是否匹配。
2. `npm ci`、JS 语法检查、单元测试。
3. 从源码编译 Windows DPAPI 校验器，复用锁定版本的 Electron，构建便携 EXE。
4. 校验打包源码、用户数据隔离和 SHA-256；执行打包应用的 Logo/托盘验收。
5. 在 Actions 保存 7 天构建产物，并创建 GitHub Release，附加 `My-Gateway-版本-win-x64.exe` 和 `SHA256SUMS.txt`。

工作流使用仓库自带的 `GITHUB_TOKEN`，无需配置个人令牌或把密钥写进仓库。发布任务声明 `contents: write`；组织策略必须允许此权限。

也可以在 Actions → Windows Release → Run workflow 填入**已推送的标签**，例如 `v0.3.7`，重新执行失败的构建。已存在的 Release 不会被覆盖；如果已经成功发布，再发布修改请递增版本并创建新标签。工作流没有应用签名证书，产物继续采用现有未签名便携版配置。

## 本地开发与打包

```powershell
npm ci
npm run check
npm test
npm start
npm run dist
npm run verify:release
npm run test:branding
```

本地和 Actions 使用相同构建入口，`npm run dist` 只构建本地文件，不自动上传。构建目录位于 `.test-artifacts/`，正式本地输出位于 `release/`。普通构建使用已提交的 PNG/ICO，只有重新生成 Logo 时需要 Python/Pillow。

## 当前验证边界

仓库准备阶段的本地验收和清理记录位于 `task-file/COMPLETION_GITHUB_PREP_20261104.md`。GitHub 云端成功状态应以仓库 Actions / Releases 页面为准；仅配置工作流不代表已经上传或发布。
