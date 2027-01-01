<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="96" height="96" alt="Gloss App Icon" />

# Gloss

**Read-only AI Source Code Reader & Architecture Workbench**

[![Release](https://img.shields.io/github/v/release/lazyalexander/ai-code-reader?display_name=tag&color=7aa2f7&style=flat-square)](https://github.com/lazyalexander/ai-code-reader/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-182039?style=flat-square)](#release-artifacts)
[![Tauri](https://img.shields.io/badge/Tauri%20v2-Sidecar%20Bundled-73daca?style=flat-square)](src-tauri/tauri.conf.json)
[![Stack](https://img.shields.io/badge/Monaco%20%C2%B7%20Shiki%20%C2%B7%20Pyright%20%C2%B7%20MCP-bb9af7?style=flat-square)](#)
[![License: MIT](https://img.shields.io/badge/License-MIT-9ece6a?style=flat-square)](LICENSE)

<p>
  <a href="./README.zh-CN.md">中文</a> &nbsp;|&nbsp; <a href="./README.md"><strong>English</strong></a> &nbsp;·&nbsp; <a href="https://github.com/lazyalexander/ai-code-reader/releases/latest">Download Installers (v0.1.1)</a>
</p>

</div>

---

## ✨ Why Gloss?

Reading medium-to-large codebases often brings two frictions: **notes polluting your Git working tree**, and **disconnected jumps across definitions, diagrams, and AI explanations**.

**Gloss** turns any local repository or GitHub repo into a **strictly read-only** companion workbench:
- **Zero Writes to Source**: Reading plans, virtual inline annotations, Q&A threads, and Mermaid diagrams live cleanly in local SQLite (`~/.codereader/study.db`, WAL mode) or optional isolated storage (`.codereader/`).
- **Zero-Dependency Desktop App**: Desktop installers for **macOS, Windows, and Linux** ship with a standalone bundled Node sidecar (`gloss-node` / `gloss-node.exe`) and dynamic port allocation (`PORT=0`), launching cleanly with no manual runtime setup.

---

## 🚀 Key Features

| Area | Highlights |
| :--- | :--- |
| **High-Contrast Syntax + Semantic Tokens** | Powered by **Shiki TextMate** grammars plus a cross-language **SemanticTokensProvider** (Rust, Python, TS/JS, Go, C/C++, etc.) distinguishing variables, parameters, fields, types, constants, macros, and namespaces. Ships with **Tokyo Slate (Dark)** and **Parchment Light (Light)**. |
| **IDE-Grade Navigation** | Built-in **Pyright LSP** with ripgrep fallback: `Cmd/Ctrl + Click` or `F12` Go to Definition, `Shift + F12` Find References, type hover signatures, symbol outline, and back/forward navigation stack. |
| **Selection Popover & Virtual Annotations** | Highlight any code block for instant inline actions (*Explain / Why / Callers / Dataflow / Ask*). Answers are cached by code hash and pin directly into Monaco **ViewZone inline cards**. |
| **Git Baseline Pinning & Overlay Layers** | Re-anchors annotations automatically across commits, supports read-only remote commit locking, and exports/imports `.overlay.json` companion layers. |
| **Pluggable Multi-Harness AI Runner** | Assign any AI CLI globally or per project: **Antigravity (`agy`)**, **Codex CLI**, **Claude Code**, **Gemini CLI**, or custom CLI templates (JSONL / plain-text with session resume). |
| **Reading Routes & Mermaid Diagrams** | Generates deterministic Python AST dependency order (**Top-Down / Bottom-Up** with Tarjan SCC), AI cross-cutting topic guides, and interactive Mermaid diagrams with clickable source links. |
| **Generic Launcher & Multi-Window** | Launches on a clean welcome screen instead of auto-opening your last repository. Open local folders or GitHub `owner/repo` explicitly in the **Current Window** or a **New Window**. |
| **Bilingual UI & Bidirectional MCP** | Toggle **`中 / EN`** in the top bar to switch UI labels, macOS native menus, and AI response language, while `/mcp` and `gloss-mcp.mjs` keep external AI clients synced in real time. |

---

## 📦 Release Artifacts

Download the desktop installers for macOS, Windows, and Linux from [**Releases v0.1.1**](https://github.com/lazyalexander/ai-code-reader/releases/latest):

| Platform | Artifact Format | Notes |
| :--- | :--- | :--- |
| **macOS** (Apple Silicon) | `.dmg` | Bundles `Gloss.app`, standalone `gloss-node` sidecar, server bundle, and stdio MCP bridge. |
| **Windows** (x64) | `.exe` (NSIS) / `.msi` | Standalone installer bundling `gloss-node.exe` sidecar (requires WebView2, preinstalled on Windows 10/11). |
| **Linux** (x64) | `.AppImage` / `.deb` | Self-contained bundle for Ubuntu / Debian & general Linux desktops. |
| Checksums | `SHA256SUMS.txt` | SHA-256 checksums for verifying download integrity. |

> **First Launch on macOS**: Because this build is not yet notarized with an Apple Developer ID, run the following command if Gatekeeper warns about an unidentified developer:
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
- **Python** 3.10+ (for AST dependency analysis and Pyright navigation)
- **Rust** toolchain (only required for Tauri desktop builds)

### Run Dev Server (Web + Backend)

```bash
npm --prefix server install
npm --prefix web install

# Start Express + MCP backend and Vite frontend together
npm run dev
# Web UI: http://localhost:5173
# API / MCP: http://127.0.0.1:3456/mcp
```

### Verify & Package Desktop App

```bash
npm run typecheck       # TypeScript check across server & web
npm test                # Server (33) + Web (9) unit tests
npm run build           # Build server bundle & web production assets
npm run desktop:build   # Prepare sidecar and package desktop installers
```

---

## 🗂️ Repository Structure

```text
ai-code-reader/
├── dev.mjs                      # Unified dev launcher for server + web
├── package.json                 # Root scripts (dev / test / typecheck / build / desktop:build)
├── server/
│   ├── prepare-sidecar.mjs      # Bundles standalone gloss-node sidecar binary
│   ├── build-bundle.mjs         # esbuild bundles for server.mjs & gloss-mcp.mjs stdio bridge
│   ├── scripts/                 # Python AST dependency & code analysis scripts
│   └── src/
│       ├── index.ts             # Express HTTP / SSE / REST API + built-in MCP server
│       ├── harnessRunner.ts     # Pluggable multi-harness runner (agy/codex/claude/gemini/custom)
│       ├── db.ts                # SQLite (WAL) persistence, settings & overlay layer store
│       ├── lspManager.ts        # Pyright LSP client lifecycle
│       ├── runtime.ts           # Dynamic port allocation (PORT=0) & ~/.codereader/runtime.json
│       └── mcpBridge.ts         # Stdio MCP bridge discovery for desktop launches
├── web/
│   └── src/
│       ├── i18n.tsx             # Bilingual locale context & localStorage persistence
│       ├── highlighter.ts       # Shiki TextMate + Tokyo Slate / Parchment Light themes
│       ├── semanticTokens.ts    # Cross-language semantic token extractor
│       ├── App.tsx              # Main workbench, generic launcher & multi-window state
│       └── components/          # CodeViewer / QaDrawer / CurriculumPanel / DiagramPanel / HarnessModal
└── src-tauri/                   # Tauri v2 cross-platform windowing, native menus & sidecar lifecycle
```

---

## 🔒 Security & Privacy

- **Strictly Read-Only Source Access**: File reads are confined inside the active repository root with symlink-escape validation; target repositories are never modified.
- **Local-First Isolation**: Local study state stays under `~/.codereader/` and HTTP listeners bind exclusively to `127.0.0.1`.
- **Headless Tool Execution**: When triggering headless AI Harnesses (`agy` / `codex` / `claude`) from the UI, run Gloss only in trusted local environments.

---

## 📄 License

[MIT](./LICENSE)
