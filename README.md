<div align="center">

<img src="plugin/assets/logo.svg" width="72" alt="Antigravity Task Radar logo" />

# Antigravity Task Radar

**A tiny floating window that shows what every Google Antigravity 2.0 agent is doing, and tells you the moment one needs you.**

**English** · [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey)
![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB)
[![Release](https://img.shields.io/github/v/release/Yobitye/antigravity-task-radar)](https://github.com/Yobitye/antigravity-task-radar/releases)

<img src="docs/screenshot-dark.png" width="360" alt="Task Radar in dark mode" />
<img src="docs/screenshot-light.png" width="360" alt="Task Radar in light mode" />

</div>

## Why

When you run several Antigravity conversations and subagents at once, it is easy to miss the one that is
quietly waiting for your approval. Task Radar sits on top of your other windows and answers two questions
at a glance: **what is running** and **what needs me now**.

## Features

- **Live main-agent and subagent tree.** States: running, subagents running, waiting for approval, cancelling, done, error.
- **Approval dot with no false alarms.** The amber dot (`#F59E0B`) lights only for real human decisions:
  `ask_question`, `ask_permission`, and plans marked for review (`RequestFeedback === true`). Long
  auto-approved commands never trigger it. A hidden subagent's request bubbles up to its parent and to the tray.
- **One click back to Antigravity.** Click a row or the banner and Antigravity comes to the front.
- **Private by design.** Only status, timing and your own notes are shown. No replies, prompts, chain of thought, commands or diffs ever leave Antigravity.
- **Numbered mode.** Hide every conversation title and show `Task #XXXX` instead, for screen sharing.
- **Local notes.** Notes are stored on your machine. You can push one to the Antigravity conversation title with one click.
- **Native look on macOS.** Liquid Glass on macOS 26+ (vibrancy on older versions), follows light and dark mode, spring animations, and respects *Reduce Motion*.

## How it works

```mermaid
flowchart LR
  AG["Antigravity 2.0"] -- "lifecycle hooks" --> P["Companion plugin<br/>(hooks + sidecar bridge)"]
  AG -- "ConversationService<br/>(official local API)" --> P
  P -- "sanitized status over<br/>local WebSocket" --> D["Task Radar desktop app<br/>(Tauri v2 + React)"]
```

The project has two parts:

| Part | Folder | What it does |
|---|---|---|
| Companion plugin | `plugin/` | Uses only official Antigravity plugin hooks (`hooks.json`), one sidecar and the local `ConversationService` API. Adds no MCP tools to your prompts, never probes undocumented ports, and never edits `~/.gemini/config/config.json`. |
| Desktop app | `desktop/` | A floating window and tray icon built with Tauri v2, React and Tailwind. |

## Install

### 1. Install the companion plugin

The plugin needs [Node.js](https://nodejs.org/) 18 or newer.

```bash
git clone https://github.com/Yobitye/antigravity-task-radar.git
cd antigravity-task-radar
npm run plugin:install
```

This copies the plugin to `~/.gemini/config/plugins/antigravity-task-radar/`. Antigravity finds it on its own;
you can turn it on or off in **Customizations › Installed**.

### 2. Install the desktop app

Download the file for your system from the [Releases page](https://github.com/Yobitye/antigravity-task-radar/releases):

| System | File |
|---|---|
| macOS (Apple Silicon and Intel) | `.dmg` |
| Windows 10 / 11 | `-setup.exe` (or `.msi`) |
| Linux | `.AppImage` (any distro) or `.deb` (Debian / Ubuntu) |

> [!NOTE]
> The builds are not code-signed yet.
> - **macOS:** if you see *"is damaged and can't be opened"*, run
>   `xattr -dr com.apple.quarantine "/Applications/Antigravity Task Radar.app"`.
> - **Windows:** in the SmartScreen prompt, choose *More info › Run anyway*.
> - **Linux:** `chmod +x *.AppImage` before running. Focusing Antigravity uses `wmctrl` or `xdotool` if installed.

## Usage

| Control | What it does |
|---|---|
| Click a row or the amber banner | Bring Antigravity to the front |
| **Confirm ›** on a row | Jump to Antigravity to approve |
| Pencil (on hover) | Add or edit a local note |
| Cloud (on hover) | Sync the note to the Antigravity conversation title |
| `#` | Numbered mode: hide titles and show `Task #XXXX` |
| Pin | Keep the window on top |
| `–` | Hide to the menu bar / tray (monitoring continues) |

## Build from source

You need Node.js 22+, Rust (stable) and the [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your system.

```bash
npm --prefix desktop install
npm run desktop:dev      # run in development
npm run desktop:build    # build installers into desktop/src-tauri/target/release/bundle/
npm run plugin:test      # plugin unit and compliance tests
```

To preview the interface in a browser with sample data, run `npm --prefix desktop run dev` and open
`http://127.0.0.1:1420/?demo`.

Release builds for all three systems are produced by GitHub Actions
([`.github/workflows/release.yml`](.github/workflows/release.yml)) whenever a `v*` tag is pushed.

## Project layout

```text
antigravity-task-radar/
├── plugin/                  # Companion Antigravity plugin (no third-party dependencies)
│   ├── plugin.json          # Plugin manifest
│   ├── hooks.json           # Official lifecycle hooks
│   ├── sidecars/bridge/     # The single sidecar bridge
│   ├── hooks/               # Non-blocking, sanitizing hook reporter
│   ├── bridge/              # State machine, approval detection, loopback WebSocket bridge
│   └── test/                # Unit and compliance tests
├── desktop/                 # Desktop app (Tauri v2 + React + Tailwind)
│   ├── src/                 # Floating window UI
│   └── src-tauri/           # Rust: tray, window, local notes, focusing Antigravity
├── shared/                  # Sanitized protocol definitions
└── scripts/                 # Plugin install script
```

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first; release notes are in [CHANGELOG.md](CHANGELOG.md). Report security problems privately as described in [SECURITY.md](SECURITY.md).

## Acknowledgements

Built together with AI pair programmers: [Claude](https://github.com/claude) (Anthropic) and [Gemini](https://github.com/apps/gemini-code-assist) (Google), working inside Google Antigravity.

## Disclaimer

Antigravity Task Radar is an independent community project. It is not affiliated with or endorsed by Google.

## License

[MIT](LICENSE) © 2026 Yobitye
