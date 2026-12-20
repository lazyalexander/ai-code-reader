# AI Code Reader

本地 Web 源码伴读器：浏览代码 + `agy` 生成阅读序列 / 行内虚拟注释 / 边读边问。源码只读，所有产出存 SQLite（`~/.codereader/study.db`）。

## 启动

```bash
node dev.mjs
# 前端:  http://localhost:5173
# 后端:  http://127.0.0.1:3456   MCP: http://127.0.0.1:3456/mcp
```

首次使用需注册 MCP（已注册过可跳过）：

```bash
agy mcp add --type http codereader http://127.0.0.1:3456/mcp
```

## 用法

- **阅读序列**：左栏「阅读序列」输入主题 → `agy` 探索仓库并调用 `save_reading_plan`，点击步骤跳转，圆圈切换状态，可导出 Markdown。
- **行内注释**：在代码区框选 → 「生成行内注释」→ `agy` 调用 `upsert_annotation`，注释以卡片形式插在代码下方（不改源码）。
- **边读边问**：右栏提问，自动带上当前文件 / 选区；回答可「转为行内注释」。
- **在 Antigravity 里联动**：直接对 agent 说「看一下我在 Code Reader 里选中的代码」，它可以调用 `get_reader_context` 读取选区，并把结果写回 UI（SSE 实时刷新）。

## 结构

```
server/  Express + MCP(Streamable HTTP) + node:sqlite + agy 调度
web/     React + Monaco
```
