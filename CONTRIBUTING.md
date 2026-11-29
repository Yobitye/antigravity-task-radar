# Contributing

[English](#contributing) · [简体中文](#参与贡献)

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Ground rules

This project's promise is privacy and compliance. Every change must keep it:

- Collect data only through official Antigravity plugin hooks, the declared sidecar and the local `ConversationService` API.
- Never send or display AI replies, prompts, chain of thought, commands or diffs. Status, timing and the user's own notes only.
- Never probe undocumented ports and never edit `~/.gemini/config/config.json`.

## Development

```bash
npm --prefix desktop install
npm run desktop:dev        # desktop app in development
npm run plugin:test        # plugin tests: run before every pull request
```

To work on the interface without Antigravity running, run `npm --prefix desktop run dev` and open
`http://127.0.0.1:1420/?demo`.

## Pull requests

1. Fork the repository and branch from `main`.
2. Keep each pull request to one change, and describe what it changes and why.
3. Make sure `npm run plugin:test` passes and `npm --prefix desktop run build` succeeds.
4. Add a line under an *Unreleased* heading in `CHANGELOG.md` for anything a user would notice.

---

# 参与贡献

感谢你的帮助，欢迎提 Bug、提想法、提 Pull Request。

## 基本原则

这个项目的承诺是隐私与合规，所有改动都必须守住：

- 只通过 Antigravity 官方插件 Hooks、声明过的 Sidecar 和本地 `ConversationService` 接口获取数据。
- 绝不传输或显示 AI 回复、Prompt、思维链、命令或 diff，只显示状态、耗时和用户自己的备注。
- 绝不探测未公开端口，绝不修改 `~/.gemini/config/config.json`。

## 开发

```bash
npm --prefix desktop install
npm run desktop:dev        # 开发模式运行桌面端
npm run plugin:test        # 插件测试，每次提 PR 前都要跑
```

不开 Antigravity 也能改界面：运行 `npm --prefix desktop run dev`，打开 `http://127.0.0.1:1420/?demo`。

## Pull Request

1. Fork 仓库，从 `main` 拉分支。
2. 一个 PR 只做一件事，写清楚改了什么、为什么改。
3. 确认 `npm run plugin:test` 通过，`npm --prefix desktop run build` 能成功构建。
4. 用户能感知到的改动，在 `CHANGELOG.md` 的 *Unreleased* 下补一行。
