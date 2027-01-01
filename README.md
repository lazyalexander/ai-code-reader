# Gloss (AI Code Reader)

通用本地与桌面源码伴读工作台：面向中大型开源/本地仓库的只读源码浏览、AI 伴读与架构可视化工具。

所有阅读序列、行内虚拟注释、图表与阅读轨迹都存储在本地 SQLite（`~/.codereader/study.db`，WAL 模式），**绝不修改目标源码仓库一字节**。

## 核心能力

- **Python IDE 导航（内置 Pyright LSP）**：`Cmd/Ctrl + 点击` 或 `F12` 跨文件跳转定义、`Shift+F12` 全仓查找引用、悬停类型签名提示、文件符号大纲、前进/后退导航栈。
- **选区即解释弹窗**：框选代码松手后在选区上方弹出操作条，支持「解释这段 / 为什么这样写 / 谁调用它 / 数据怎么流动 / 自由追问」，独立会话不污染主对话，按代码哈希缓存，满意的回答可一键固定为行内注释。
- **行内虚拟注释 & 自动重定位**：以 Monaco ViewZone 卡片挂在代码行下方；绑定 Git 基线 Commit，仓库 `git pull` 后自动基于代码哈希与模糊行匹配重定位偏移行号。
- **文件级推荐阅读路线**：
  - **依赖图排序（AST）**：Python `ast` 提取 import 依赖图，支持 **自顶向下（默认）** 与 **自底向上（Tarjan SCC 破环）**；
  - **横切专题路线（`agy` + AST 地图）**：针对跨进程、动态注册等横切专题，由 `agy` 调研真实代码并通过 MCP 写入带路径校验的文件顺序与导读。
- **Mermaid 源码图表**：一键秒出确定性 AST 依赖图，或让 `agy` 绘制时序图 / 流程图 / 状态图 / 类图；支持缩放、全屏查看、导出 Markdown，点击节点直接跳到对应源码行。
- **持久化阅读轨迹**：自动记录跨文件跳转足迹，刷新不丢失，随时回跳。
- **双向 Streamable HTTP MCP**：本地后端内置 `/mcp` 端点，既可在 Web UI 点按钮触发 `agy -p`，也可在 Antigravity 桌面端直接对话读写同一份阅读状态，前端通过 SSE 实时刷新。

## 快速开始

### 1. 安装依赖（Node.js 22+ / Python 3）

```bash
npm --prefix server install
npm --prefix web install
```

### 2. 注册本地 MCP（首次使用）

确保已安装并登录 Antigravity CLI (`agy`)，然后注册本地 MCP 端点：

```bash
agy mcp add --type http codereader http://127.0.0.1:3456/mcp
```

### 3. 启动前后端

```bash
npm run dev
# 前端: http://localhost:5173
# 后端: http://127.0.0.1:3456   MCP: http://127.0.0.1:3456/mcp
```

### 4. 测试与构建

```bash
npm test
npm run typecheck
npm run build
```

## 项目结构

```text
ai-code-reader/
├── dev.mjs              # 一键启动前后端开发服务
├── server/              # Express + Streamable HTTP MCP + node:sqlite + Pyright LSP + agy 调度
│   ├── scripts/         # Python AST 依赖图提取脚本
│   └── src/
└── web/                 # React + TypeScript + Monaco Editor + Mermaid
    └── src/
```

## 安全说明

- 后端仅监听 `127.0.0.1:3456`，CORS 默认仅放行本地 `localhost` / `127.0.0.1` 端口（可通过 `ALLOWED_ORIGINS` 环境变量覆盖）。
- 文件读取严格限制在目标项目根目录内并校验符号链接真实路径。
- 后台调用 `agy` 使用 `--dangerously-skip-permissions` 以支持无头模式自动调用本地 MCP，请仅在受信任的本地环境运行。
