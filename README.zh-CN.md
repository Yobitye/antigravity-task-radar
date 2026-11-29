<div align="center">

<img src="plugin/assets/logo.svg" width="72" alt="Antigravity Task Radar 图标" />

# Antigravity Task Radar

**一个小小的悬浮窗：看清 Google Antigravity 2.0 里每个智能体在做什么，需要你的时候第一时间提醒你。**

[English](README.md) · **简体中文**

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey)
![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB)
[![Release](https://img.shields.io/github/v/release/Yobitye/antigravity-task-radar)](https://github.com/Yobitye/antigravity-task-radar/releases)

<img src="docs/screenshot-dark.png" width="360" alt="深色模式" />
<img src="docs/screenshot-light.png" width="360" alt="浅色模式" />

</div>

## 为什么做它

同时开好几个 Antigravity 会话和子智能体时，很容易漏掉那个正安静等你审批的任务。Task Radar 浮在其他窗口上面，
一眼回答两个问题：**哪些在跑**，**哪个现在需要我**。

## 功能

- **实时主 / 子智能体树**：运行中、子智能体运行中、等待审批、取消中、已完成、异常。
- **零误报审批圆点**：橙黄色圆点（`#F59E0B`）只在真正需要人来决定时亮起，即 `ask_question`、`ask_permission`
  和待确认方案（`RequestFeedback === true`）；自动放行的长命令不会误报。折叠的子智能体需要确认时，会冒泡到父任务和托盘图标。
- **一键回到 Antigravity**：点任务行或顶部横幅，Antigravity 窗口立即置前。
- **隐私优先**：只显示状态、耗时和你自己的备注，AI 回复、Prompt、思维链、命令和代码 diff 一律不离开 Antigravity。
- **编号模式**：隐藏所有会话标题，只显示 `Task #XXXX`，适合录屏或共享屏幕。
- **本地备注**：备注只存在你的电脑上，可以一键写入 Antigravity 会话标题。
- **macOS 原生质感**：macOS 26+ 使用 Liquid Glass（老系统退回毛玻璃），跟随深浅色，弹簧动效，尊重「减弱动态效果」。

## 工作原理

```mermaid
flowchart LR
  AG["Antigravity 2.0"] -- "生命周期 Hooks" --> P["配套插件<br/>(Hooks + Sidecar 桥接)"]
  AG -- "ConversationService<br/>(官方本地接口)" --> P
  P -- "脱敏状态<br/>本地 WebSocket" --> D["Task Radar 桌面端<br/>(Tauri v2 + React)"]
```

项目由两部分组成：

| 部分 | 目录 | 作用 |
|---|---|---|
| 配套插件 | `plugin/` | 只使用 Antigravity 官方插件 Hooks（`hooks.json`）、一个 Sidecar 和本地 `ConversationService` 接口。不往 Prompt 里加 MCP 工具，不探测未公开端口，不修改 `~/.gemini/config/config.json`。 |
| 桌面端 | `desktop/` | 基于 Tauri v2、React、Tailwind 的悬浮窗和托盘图标。 |

## 安装

### 1. 安装配套插件

需要 [Node.js](https://nodejs.org/) 18 或更高版本。

```bash
git clone https://github.com/Yobitye/antigravity-task-radar.git
cd antigravity-task-radar
npm run plugin:install
```

插件会被复制到 `~/.gemini/config/plugins/antigravity-task-radar/`，Antigravity 会自动发现它，
可以在 **Customizations › Installed** 里随时启用或停用。

### 2. 安装桌面端

从 [Releases 页面](https://github.com/Yobitye/antigravity-task-radar/releases) 下载对应系统的安装包：

| 系统 | 文件 |
|---|---|
| macOS（Apple 芯片和 Intel） | `.dmg` |
| Windows 10 / 11 | `-setup.exe`（或 `.msi`） |
| Linux | `.AppImage`（通用）或 `.deb`（Debian / Ubuntu） |

> [!NOTE]
> 目前安装包还没有做代码签名。
> - **macOS**：如果提示「已损坏，无法打开」，运行
>   `xattr -dr com.apple.quarantine "/Applications/Antigravity Task Radar.app"`。
> - **Windows**：SmartScreen 弹窗里选择「更多信息 › 仍要运行」。
> - **Linux**：运行前先 `chmod +x *.AppImage`；唤起 Antigravity 窗口需要装有 `wmctrl` 或 `xdotool`。

## 使用

| 操作 | 作用 |
|---|---|
| 点击任务行或橙色横幅 | 把 Antigravity 窗口置前 |
| 行尾的 **确认 ›** | 跳到 Antigravity 去审批 |
| 铅笔（悬停出现） | 添加或修改本地备注 |
| 云朵（悬停出现） | 把备注同步为 Antigravity 会话标题 |
| `#` | 编号模式：隐藏标题，只显示 `Task #XXXX` |
| 图钉 | 窗口置顶 |
| `–` | 收起到菜单栏 / 托盘（监控继续运行） |

## 从源码构建

需要 Node.js 22+、Rust（stable）以及对应系统的 [Tauri v2 依赖](https://v2.tauri.app/start/prerequisites/)。

```bash
npm --prefix desktop install
npm run desktop:dev      # 开发模式运行
npm run desktop:build    # 打包，产物在 desktop/src-tauri/target/release/bundle/
npm run plugin:test      # 插件单元与合规测试
```

想在浏览器里用示例数据预览界面：运行 `npm --prefix desktop run dev`，打开 `http://127.0.0.1:1420/?demo`。

三个系统的正式安装包由 GitHub Actions（[`.github/workflows/release.yml`](.github/workflows/release.yml)）
在推送 `v*` 标签时自动构建并发布。

## 目录结构

```text
antigravity-task-radar/
├── plugin/                  # Antigravity 配套插件（零第三方依赖）
│   ├── plugin.json          # 插件清单
│   ├── hooks.json           # 官方生命周期 Hooks
│   ├── sidecars/bridge/     # 唯一的 Sidecar 桥接服务
│   ├── hooks/               # 非阻塞、源头脱敏的 Hook 上报脚本
│   ├── bridge/              # 状态机、审批检测、本地回环 WebSocket 桥接
│   └── test/                # 单元与合规测试
├── desktop/                 # 桌面端（Tauri v2 + React + Tailwind）
│   ├── src/                 # 悬浮窗界面
│   └── src-tauri/           # Rust：托盘、窗口、本地备注、唤起 Antigravity
├── shared/                  # 脱敏协议定义
└── scripts/                 # 插件安装脚本
```

## 参与贡献

欢迎提 Issue 和 Pull Request，开始前请先读 [CONTRIBUTING.md](CONTRIBUTING.md)；版本变化见 [CHANGELOG.md](CHANGELOG.md)；安全问题请按 [SECURITY.md](SECURITY.md) 私密报告。

## 致谢

本项目与 AI 结对编程伙伴共同完成：[Claude](https://github.com/claude)（Anthropic）和 [Gemini](https://github.com/apps/gemini-code-assist)（Google），在 Google Antigravity 中协作开发。

## 声明

Antigravity Task Radar 是独立的社区项目，与 Google 没有关联，也未获其背书。

## 开源协议

[MIT](LICENSE) © 2026 Yobitye
