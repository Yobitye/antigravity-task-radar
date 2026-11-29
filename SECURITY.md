# Security Policy / 安全策略

## Reporting a vulnerability / 报告漏洞

Please do **not** open a public issue for security problems. Use
[GitHub private vulnerability reporting](https://github.com/Yobitye/antigravity-task-radar/security/advisories/new)
instead. You will get a reply within 7 days.

请**不要**为安全问题开公开 Issue，请通过
[GitHub 私密漏洞报告](https://github.com/Yobitye/antigravity-task-radar/security/advisories/new) 提交，7 天内会回复。

## Scope / 范围

Especially relevant / 重点关注：

- Any path by which AI content (replies, prompts, commands, diffs) could leave Antigravity through the plugin or the desktop app.
  任何可能让 AI 内容（回复、Prompt、命令、diff）经插件或桌面端泄露的途径。
- The local bridge: token handling, the loopback-only binding, and request authorization.
  本地桥接：令牌处理、仅回环地址绑定、请求鉴权。

## Supported versions / 支持的版本

Only the latest release receives fixes. / 只有最新版本会收到修复。
