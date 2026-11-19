# 发布保留规则

按项目维护要求，GitHub Releases 只保留最新正式版，包括该版 Setup、程序更新 ZIP、latest.json 和 SHA256SUMS.txt。旧 Release 及其附件删除，Git 提交与版本标签保留。

Actions 每个工作流仅保留最新一条运行记录；旧运行记录及其构建附件删除。正在运行或排队的构建结束后再清理。构建缓存仅保留最新一份 Go 缓存和最新一份 npm 缓存；同一缓存存在主分支/版本标签副本时保留主分支副本。旧标签和 PR 缓存删除。

`Repository Retention` 在 Validate 完成或正式发布后自动执行，也可以手动运行。清理只执行主分支脚本，不执行 PR 内容。只有最新正式版的四个附件完整时才删除旧正式发布；正在上传的草稿不会被清理。

在本地 Windows 运行 `./scripts/build.ps1 -Setup`，从当时最新正式 Release 下载前版程序包验证升级、重启、回滚和数据保留。将四个附件传到同一草稿，核对远端大小和 SHA-256，再正式发布并确认 Latest 指向新版。最后清理旧 Release、Actions 和本地构建产物。标签不触发 GitHub 打包。

本地预览：`python scripts/github-retention.py`；执行：`python scripts/github-retention.py --apply`。凭据从 GH_TOKEN/GITHUB_TOKEN 环境变量读取，不写入日志或仓库。需要 Contents write 和 Actions write 权限。

回归检查：`python -m unittest discover -s scripts/tests -p test_github_retention.py -v`。
