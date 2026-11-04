# V0.2.7 验证记录：供应商自定义代理脚本

日期：2026-10-30
状态：核心与开发桌面通过；最终发布包验收见task-file完成记录。

## 已实现

- CommonJS单文件createProxyServer接口导入/编辑与启用，供应商多选绑定；同一供应商只允许一个启用脚本，执行内容/绑定/参数变更需主进程原生信任确认。
- 供应商被实际CLI路由选中且启用时预启动，首个请求确保就绪；每家独立进程和端口，未绑定供应商不变。CLI仍连接网关，不按进程名扫描/开关CLI。
- Electron utilityProcess内置Node执行脚本；进程隔离为稳定性边界，非恶意代码安全沙箱。停止/重启/启动超时/崩溃均可见，失败不绕过脚本；停止只处理自有实例。
- 每请求独立限次票据到供应商专属本地桥，桥最后一跳加入真实Key，保留部署路径/模型/协议/beta，不跟随上游重定向，完成/取消撤销。
- 脚本代码与配置DPAPI加密，日志正文DPAPI加密+SQLite工作线程分页；已知凭据/票据跨chunk完整行脱敏，UTF8/控制字符/长行/洪泛/积压保护有提示。

## 已通过

- 196项单元/集成测试（原174 + 脚本22），无失败/跳过；JavaScript语法检查通过。
- 脚本注册/审批指纹/重复绑定/未知供应商/错误语法/参数/坏文件保护、日志加密/分页225条/冷启动/脱敏、UI注入转义。
- 两供应商/三个CLI接口、本地部署前缀、真实认证替换、未绑定直通、停用/直连切换、并发共享实例、启动挂起/事件循环阻塞超时、运行崩溃、取消、端点/次数/无票据拒绝、重定向阻止与日志保留。
- 用户原strip-proxy的副本在独立fixture运行，只请求本地假上游：Responses清理id/reasoning/previous_response_id/include、store=false、429同供应商重试、Messages/Chat保留、用量最终响应单次记录、DEBUG关闭、不落正文/真实Key。
- 实际Electron utilityProcess读取CommonJS factory、配置和日志通过；脚本UI导入文件/绑定两家/原生取消与确认/停止与重启/日志筛选/冷启动自动恢复/代码编辑再次审批/取消删除与确认删除后日志保留通过。

## 修正过的测试与生命周期问题

- 原脚本混合CRLF/LF，textarea归一化换行；比较用规范化代码，不误判为改写原文件；原文件SHA256单独核对。
- 删除脚本先保存解绑状态再异步停止实例，测试需等待实例停止而不能仅凭列表为空；最终断言同时无脚本和无实例。
- 相同供应商并发启动串行化，避免配置切换时多请求重复创建；停止等待实际exit，无法确认时不能伪称已停。

## 主要证据

`.test-artifacts/script-final-core-v0.2.7.log`、`script-safety-v0.2.7.log`、`scripts-desktop.json`、`scripts-utility.json`、`strip-proxy-acceptance.json`、`unit-v0.2.7-final.log`、`check-v0.2.7-final.log`。

原script文件hash与生产state/Local State/CLI配置前后不变；已运行的外部strip-proxy PID19580不是本应用启动，未接管/停止。没有真实上游请求/真实会话删除。当前仅便携EXE，Setup不构建。
