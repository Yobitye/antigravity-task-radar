# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

[English](#changelog) · [简体中文](#更新日志)

## [0.1.0] - 2026-11-29

### Added
- Companion Antigravity plugin: official lifecycle hooks, a single sidecar bridge and the local `ConversationService` API, with redaction at the source.
- Desktop app (Tauri v2 + React) with a floating window and a tray / menu bar icon.
- Live tree of main agents and subagents: running, waiting for approval, cancelling, done, error.
- Amber approval dot (`#F59E0B`) that lights only for `ask_question`, `ask_permission` and plans marked for review, and bubbles up to the parent and the tray.
- Local notes, with one-click sync to the Antigravity conversation title.
- Numbered mode that hides every title and shows `Task #XXXX` instead.
- macOS Liquid Glass window (vibrancy on older macOS), light and dark mode, spring animations, *Reduce Motion* support.
- Release builds for macOS (`.dmg`), Windows (`.exe`, `.msi`) and Linux (`.AppImage`, `.deb`) through GitHub Actions.

---

# 更新日志

## [0.1.0] - 2026-11-29

### 新增
- Antigravity 配套插件：只用官方生命周期 Hooks、一个 Sidecar 桥接和本地 `ConversationService` 接口，在源头脱敏。
- 桌面端（Tauri v2 + React），悬浮窗加托盘 / 菜单栏图标。
- 主智能体与子智能体实时状态树：运行中、等待审批、取消中、已完成、异常。
- 橙黄色审批圆点（`#F59E0B`）：只在 `ask_question`、`ask_permission` 和待确认方案时亮起，并冒泡到父任务和托盘。
- 本地备注，可一键同步为 Antigravity 会话标题。
- 编号模式：隐藏所有标题，只显示 `Task #XXXX`。
- macOS Liquid Glass 窗口（老系统为毛玻璃），深浅色自适应，弹簧动效，支持「减弱动态效果」。
- 通过 GitHub Actions 构建 macOS（`.dmg`）、Windows（`.exe`、`.msi`）、Linux（`.AppImage`、`.deb`）安装包。

[0.1.0]: https://github.com/Yobitye/antigravity-task-radar/releases/tag/v0.1.0
