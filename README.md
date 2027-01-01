<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="96" height="96" alt="Gloss App Icon" />

# Gloss

**Read-only AI Source Code Reader & Architecture Workbench**  
**通用只读源码伴读与架构可视化工作台**

[![Release](https://img.shields.io/github/v/release/lazyalexander/ai-code-reader?display_name=tag&color=7aa2f7&style=flat-square)](https://github.com/lazyalexander/ai-code-reader/releases/latest)
[![Platform](https://img.shields.io/badge/macOS-Apple%20Silicon%20(aarch64)-182039?style=flat-square&logo=apple&logoColor=white)](https://github.com/lazyalexander/ai-code-reader/releases/latest)
[![Tauri](https://img.shields.io/badge/Tauri%20v2-Sidecar%20Bundled-73daca?style=flat-square)](src-tauri/tauri.conf.json)
[![Stack](https://img.shields.io/badge/Monaco%20%C2%B7%20Shiki%20%C2%B7%20Pyright%20%C2%B7%20MCP-bb9af7?style=flat-square)](#)

[Download macOS DMG (v0.1.0)](https://github.com/lazyalexander/ai-code-reader/releases/tag/v0.1.0) · [Releases](https://github.com/lazyalexander/ai-code-reader/releases)

> 💡 **单页双语原地切换**：点击下方语言栏即可在当前页面直接展开 / 收起对应语言文档（无需跳转页面）。  
> 💡 **Single-Page Bilingual Switch**: Click either language bar below to expand or collapse in place without leaving this page.

</div>

---

<details open>
<summary><strong>🇨🇳 简体中文文档 — 点击展开 / 收起</strong></summary>

## ✨ 为什么做 Gloss？

阅读中大型代码仓库（本地仓库或 GitHub 开源项目）时，传统编辑器常常带来两个痛点：**注释/笔记容易弄脏 Git 工作区**，以及**跨文件跳转、AI 问答与结构梳理割裂**。

**Gloss** 将代码阅读重新设计为一个**绝对只读**的伴读工作台：
- 零入侵目标仓库，所有阅读路线、行内虚拟注释、划词问答与架构图表都存储在本地 SQLite（`~/.codereader/study.db`，WAL 模式）或可选隔离目录（`.codereader/`）中；
- 开箱即用的 macOS `.dmg` 桌面端内嵌独立 Node Sidecar（`gloss-node`）与动态端口管理（`PORT=0`），无需手动配置运行环境即可双击启动。

---

## 🚀 核心特性

| 模块 | 能力亮点 |
| :--- | :--- |
| **高区分度语法 + 语义着色** | 基于 **Shiki TextMate** 语法引擎与跨语言 **SemanticTokensProvider**（支持 Rust、Python、TS/JS、Go、C/C++ 等），区分变量/参数/字段/类型/常量/宏/命名空间；内置 **Tokyo Slate（夜间）** 与 **Parchment Light（日间）** 双主题。 |
| **IDE 级代码导航** | 内置 **Pyright LSP** 与 ripgrep 符号回退：`Cmd/Ctrl + 点击` 或 `F12` 跨文件跳转定义、`Shift + F12` 查找全仓引用、类型签名悬停提示、符号大纲、前进/后退导航栈。 |
| **选区解释 & 行内虚拟注释** | 框选代码即弹出操作条（「解释这段 / 为什么这样写 / 谁调用它 / 数据怎么流动 / 自由追问」）；回答按代码哈希缓存，可一键固定为 Monaco **ViewZone 行内虚拟注释**。 |
| **Git 基线绑定与伴读叠加层** | 自动绑定基线 Commit；仓库更新后基于代码哈希自动重定位偏移行号；支持锁定远端只读视图与导出/导入 `.overlay.json` 只读伴读层。 |
| **多引擎可插拔 AI Harness** | 支持按全局或单个项目指定 AI CLI 接手：**Antigravity (`agy`)**、**Codex CLI**、**Claude Code**、**Gemini CLI** 或任意自定义 CLI（支持 JSONL / 纯文本模板与会话续接）。 |
| **阅读路线 & Mermaid 图表** | 一键生成基于 Python AST（Tarjan SCC 破环）的**自顶向下 / 自底向上**文件阅读顺序、AI 横切专题路线，以及节点可点击跳转源码的 AST 依赖图 / 时序图 / 流程图。 |
| **多窗口与通用启动器** | 默认进入通用欢迎启动页，不会强行跳入上次仓库；支持输入本地路径、选择目录或输入 GitHub `owner/repo`，并自由选择在 **当前窗口** 或 **新窗口** 打开。 |
| **中英双语可调 & 双向 MCP** | 顶栏一键切换 `中 / EN`，联动更新全界面、macOS 原生菜单栏与 AI 输出语言；内置 `/mcp` 端点与 stdio 桥接（`gloss-mcp.mjs`），外部 AI 客户端与桌面 UI 实时联动。 |

---

## 📦 发布产物与安装（Release Artifacts）

前往 [**Releases v0.1.0**](https://github.com/lazyalexander/ai-code-reader/releases/tag/v0.1.0) 下载最新桌面安装包：

| 产物文件 | 适用平台 | 说明 |
| :--- | :--- | :--- |
| `Gloss_0.1.0_aarch64.dmg` | macOS Apple Silicon (M1–M4) | 内含 `Gloss.app`、独立打包的 `gloss-node` Sidecar 运行时与 MCP 桥接脚本，拖入 `Applications` 即可使用。 |
| `SHA256SUMS.txt` | 校验文件 | 用于验证 `.dmg` 安装包完整性。 |

> **macOS 首次打开提示说明**：当前版本暂未经过 Apple Developer 公证签名；若系统提示无法验证开发者或文件损坏，请在终端执行：
>
> ```bash
> xattr -cr /Applications/Gloss.app
> ```

---

## ⌨️ 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `⌘ P` / `Ctrl P` | 快速模糊搜索并打开仓库文件 |
| `⌘ 点击` / `F12` | 转到符号定义（Pyright LSP） |
| `⇧ F12` | 查找符号全部引用 |
| `⌥ ←` / `⌥ →` | 代码导航历史后退 / 前进 |
| `⌥ [` / `⌥ ]` | 按当前阅读路线切换到上一步 / 下一步 |
| `⌘ K` | 对当前选区或文件快速提问 |
| `⌘ ⇧ M` | 为当前选区添加行内笔记 |
| `⌥ A` | 显示 / 隐藏全部行内虚拟注释 |
| `⌘ B` / `⌘ J` | 折叠或展开左侧栏 / 右侧栏 |

---

## 🛠️ 本地开发与源码构建

### 环境要求
- **Node.js** 22+（内置 `node:sqlite`）
- **Python** 3.10+（AST 依赖分析与 Pyright 辅助导航）
- **Rust**（仅构建桌面端时需要）

### 启动开发模式（Web 前后端联动）

```bash
npm --prefix server install
npm --prefix web install

# 同时启动 Express + MCP 后端与 Vite 前端
npm run dev
# Web UI: http://localhost:5173
# API / MCP: http://127.0.0.1:3456/mcp
```

### 测试、类型检查与桌面打包

```bash
npm run typecheck       # 前后端 TypeScript 检查
npm test                # 服务端 (32) + 前端 (9) 单元测试
npm run build           # 构建 server bundle 与 web 静态资源
npm run desktop:build   # 准备 Sidecar 并打包 Gloss.app 与 .dmg
```

---

## 🗂️ 仓库结构

```text
ai-code-reader/
├── dev.mjs                      # 一键并发启动开发期前后端
├── package.json                 # 根脚本（dev / test / typecheck / build / desktop:build）
├── server/
│   ├── prepare-sidecar.mjs      # 提取打包零依赖 gloss-node sidecar 二进制
│   ├── build-bundle.mjs         # esbuild 打包 server.mjs 与 gloss-mcp.mjs stdio 桥
│   ├── scripts/                 # Python AST 依赖提取与代码分析脚本
│   └── src/
│       ├── index.ts             # Express HTTP / SSE / REST 路由与内置 MCP Server
│       ├── harnessRunner.ts     # 多引擎可插拔 AI Harness 执行器（agy/codex/claude/gemini/custom）
│       ├── db.ts                # SQLite (WAL) 持久化层、设置与 Overlay 伴读层管理
│       ├── lspManager.ts        # Pyright LSP 客户端管理
│       ├── runtime.ts           # 动态端口分配（PORT=0）与 ~/.codereader/runtime.json 生命周期
│       └── mcpBridge.ts         # 桌面端 stdio MCP 桥接发现逻辑
├── web/
│   └── src/
│       ├── i18n.tsx             # 中英双语 Context 与持久化偏好
│       ├── highlighter.ts       # Shiki TextMate + Tokyo Slate / Parchment Light 主题
│       ├── semanticTokens.ts    # 跨语言语义着色标记提取器
│       ├── App.tsx              # 主工作台、通用启动器与多窗口路由协调
│       └── components/          # CodeViewer / QaDrawer / CurriculumPanel / DiagramPanel / HarnessModal 等
└── src-tauri/                   # Tauri v2 macOS 原生窗口、动态菜单栏与 Sidecar 守护进程
```

---

## 🔒 隐私与安全设计

- **只读源码访问**：服务端严格校验并限制文件读取路径，防止目录穿越与符号链接逃逸，绝不改写目标代码仓库。
- **本地存储隔离**：默认仅在 `~/.codereader/` 保存学习记录与运行描述文件，所有绑定路径仅监听 `127.0.0.1` 回环地址。
- **无头执行提示**：当用户在 UI 中主动触发 AI Harness（如 `agy` / `codex` / `claude`）自动调用只读工具链时，请在受信任的本地开发环境使用。

</details>

<details>
<summary><strong>🇺🇸 English Documentation — Click to expand / switch in place</strong></summary>

## ✨ Why Gloss?

Reading medium-to-large codebases often suffers from two frictions: **notes polluting your Git working tree**, and **disconnected jumps across definitions, diagrams, and AI explanations**.

**Gloss** turns any local repository or GitHub repo into a **strictly read-only** companion workbench:
- Zero writes to target repositories — reading plans, virtual inline annotations, Q&A threads, and Mermaid diagrams live cleanly in local SQLite (`~/.codereader/study.db`, WAL mode) or optional isolated storage (`.codereader/`).
- Out-of-the-box macOS `.dmg` desktop app ships with a standalone bundled Node sidecar (`gloss-node`) and dynamic port allocation (`PORT=0`), requiring no external runtime setup.

---

## 🚀 Key Features

| Area | Highlights |
| :--- | :--- |
| **High-Contrast Syntax + Semantic Tokens** | Powered by **Shiki TextMate** grammars plus a cross-language **SemanticTokensProvider** (Rust, Python, TS/JS, Go, C/C++, etc.) distinguishing types, parameters, fields, constants, macros, and namespaces. Includes **Tokyo Slate (Dark)** & **Parchment Light (Light)**. |
| **IDE-Grade Navigation** | Built-in **Pyright LSP** with ripgrep fallback: `Cmd/Ctrl + Click` or `F12` Go to Definition, `Shift + F12` Find References, type hover signatures, symbol outline, and back/forward history stack. |
| **Selection Popover & Virtual Annotations** | Highlight any code block for instant inline actions (*Explain / Why / Callers / Dataflow / Ask*). Useful answers pin straight into Monaco **ViewZone inline cards** anchored by code hashes. |
| **Git Baseline Pinning & Overlay Layers** | Re-anchors annotations automatically across commits, supports read-only remote commit locking, and exports/imports `.overlay.json` companion layers. |
| **Pluggable Multi-Harness AI Runner** | Assign any CLI globally or per project: **Antigravity (`agy`)**, **Codex CLI**, **Claude Code**, **Gemini CLI**, or custom CLI templates (JSONL / plain-text with session resume). |
| **Reading Routes & Mermaid Diagrams** | Generates deterministic Python AST dependency order (**Top-Down / Bottom-Up** with Tarjan SCC), AI cross-cutting topic guides, and interactive Mermaid diagrams with clickable source links. |
| **General Launcher & Multi-Window** | Opens cleanly to a generic launcher instead of jumping straight into your last repo. Open local folders or GitHub `owner/repo` explicitly in the **Current Window** or a **New Window**. |
| **Bilingual UI & Bidirectional MCP** | Switch **`中 / EN`** anytime in the top bar — updates UI labels, macOS native menus, and AI response language, while `/mcp` and `gloss-mcp.mjs` sync live with external AI clients. |

---

## 📦 Release Artifacts

Download the desktop release from [**Releases v0.1.0**](https://github.com/lazyalexander/ai-code-reader/releases/tag/v0.1.0):

| Artifact | Platform | Description |
| :--- | :--- | :--- |
| `Gloss_0.1.0_aarch64.dmg` | macOS Apple Silicon (M1–M4) | Self-contained macOS installer bundling `Gloss.app`, standalone `gloss-node` sidecar, server bundle, and stdio MCP bridge. |
| `SHA256SUMS.txt` | Checksums | SHA-256 checksums for verifying download integrity. |

> **First Launch on macOS**: Because this build is not yet notarized with an Apple Developer ID, run the following command if macOS Gatekeeper warns about an unidentified developer:
>
> ```bash
> xattr -cr /Applications/Gloss.app
> ```

---

## ⌨️ Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `⌘ P` / `Ctrl P` | Quick-open repository files |
| `⌘ Click` / `F12` | Go to symbol definition (Pyright LSP) |
| `⇧ F12` | Find all symbol references |
| `⌥ ←` / `⌥ →` | Navigate back / forward |
| `⌥ [` / `⌥ ]` | Step previous / next in active reading route |
| `⌘ K` | Ask AI about current selection or file |
| `⌘ ⇧ M` | Add inline note for current selection |
| `⌥ A` | Toggle inline virtual annotations |
| `⌘ B` / `⌘ J` | Toggle left / right sidebar |

---

## 🛠️ Local Development & Build

### Prerequisites
- **Node.js** 22+ (uses built-in `node:sqlite`)
- **Python** 3.10+ (for AST dependency graphs and Pyright navigation)
- **Rust** toolchain (only required for Tauri desktop builds)

### Run Dev Server (Web + Backend)

```bash
npm --prefix server install
npm --prefix web install

npm run dev
# Web UI: http://localhost:5173
# API / MCP: http://127.0.0.1:3456/mcp
```

### Verify & Package Desktop App

```bash
npm run typecheck       # TypeScript check across server & web
npm test                # Server (32) + Web (9) unit tests
npm run build           # Build server bundle & web production assets
npm run desktop:build   # Prepare sidecar and package Gloss.app + .dmg
```

---

## 🔒 Security & Privacy

- **Strictly Read-Only Source Access**: File reads are confined inside the active repository root with symlink-escape validation; target repositories are never modified.
- **Local-First Isolation**: Local study state stays under `~/.codereader/` and HTTP listeners bind exclusively to `127.0.0.1`.

</details>
