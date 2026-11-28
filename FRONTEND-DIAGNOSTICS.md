# 网站日志与邮件提醒

已启用集中错误上报。日志表由用户在 Supabase 执行 SQL 创建；测试事件 0.0 已上报并经 SMTP 接受通知。Windows 任务 SUW Frontend Diagnostics 每十分钟检查一次，无新增错误不发信。

## 记录内容

- 浏览器保存最近 100 条结构化操作记录：时间、题号、操作、错误码、HTTP 状态、耗时。
- 监测答案/译文读取、译文重试、附件上传、提交/修改/撤回/删除请求及未捕获异常。
- 不收集正文、姓名、附件文件名、完整 URL、异常原始消息、恢复码、密钥或请求头。
- 同类错误浏览器内每分钟最多一条；集中收集按题目和错误去重五分钟，最多每小时 100 条。
- 请求成功不等于业务一定成功；保存权限等业务失败另记通用异常。通用运行错误仅帮助定位时间和页面，详细诊断仍需要本地复现。

在浏览器控制台执行 `SUWDiagnostics.read()` 查看记录，执行 `SUWDiagnostics.download()` 下载 JSON。日志存在访问者当前浏览器，电脑不会自动看到其他访问者的本地日志。

## 集中收集与 163 通知

1. 在 Supabase SQL Editor 执行 `supabase/frontend-diagnostics.sql`。它只创建独立日志表和限定写入 RPC，不改答案表；匿名访问者不能读取日志。
2. 在 `data/course.json` 的 `site` 对象增加 `"diagnostics": { "cloud": true }`，运行 `npm run build`，部署生成页面和 JS 后启用错误上报。
3. 使用既有本地 `%LOCALAPPDATA%/SUW-Translation/key.dpapi`、`review-smtp.json`、`review-smtp.dpapi`。确认该配置的 recipient 为自己的收件邮箱。授权码只在本机解密，不放入网站。
4. 手动运行 `powershell.exe -NoProfile -File scripts/run-frontend-diagnostics.ps1`。成功后读取新增错误并汇总发一封邮件。发信失败不推进游标，下次重试。
5. 验证后可在 Windows 任务计划程序每十分钟运行同一个脚本，设置隐藏窗口。当前没有自动安装或启用任务；电脑关机时邮件汇总暂停，已上报错误留在云端。

本地记录位于 `%LOCALAPPDATA%/SUW-Translation/frontend-logs/`，每条错误独立 JSON，`cursor.json` 表示已成功通知的位置。同机互斥锁避免任务重复运行。SMTP 接收后发生进程崩溃，极少数情况下可能重复通知。

云端日志暂不自动删除，避免未通知数据丢失。可在核对已通知游标后，由管理者定期删除较早日志；不要清空日志表后重置 identity 而保留旧游标。

## 验证与边界

本地构建、日志条数上限、去重、隐私字段白名单、存储不可用和断网上报队列保留已测试。SQL 和实际邮件链路需要在创建日志表后再验证，当前没有进行线上写入或测试发信。

上报端是匿名公共入口，因此采用白名单、去重和全站容量上限。它适合低流量网站故障提示，不能作为不可篡改审计记录；容量达到上限时可能丢弃后续事件。

SMTP SSL 连接在配置了 https_proxy 时通过该 HTTP 代理建立 CONNECT 隧道，TLS 仍校验 smtp.163.com 证书。任务以当前用户登录态运行，电脑关机或退出登录时不发信。
