# pencil-cli-console

**中文** · [English](./README.en.md)

一个**本地、零依赖**的 Web 控制台，用于驱动 [pen.dev](https://www.pen.dev) 的设计 agent。

它做两件事：

1. **对话替代** —— 用你自己的对话循环驱动 pen.dev 的画布编辑 agent，后端接任意你可控的 OpenAI 兼容中转站（你自己的 Key、你自己的模型）。
2. **并行 / 多进程编排** —— 通过 pen.dev 本地 MCP 服务一次性扇出多个内置 agent，绕开官方 chat 按套餐限制的并发 agent 数。

本控制台刻意**不**渲染设计画布。实时效果请在 pen.dev 官方桌面 App 里查看；控制台只负责对话、工具调用与编排。

## 为什么要做这个

pen.dev 是一款优秀的 AI 原生设计工具，但实践中有两处限制很碍事：

- **套餐级并发 agent 上限。** 官方 chat 限制同时运行的设计 agent 数量，导致"并排出五个布局方案"在不同套餐下要么别扭、要么根本做不到。本地 MCP 服务暴露了一个 `spawn_agents` 原语，可对指定容器框扇出 pen.dev 的*内置* agent —— 本控制台直接驱动这个原语。
- **没有对外 chat API。** pen.dev 的 agent 对话不向第三方模型开放。本控制台跑**自己的** agent 循环，对接 OpenAI 兼容端点（你选的中转站/门户），于是模型、价格、供应商都由你定，而模型通过 pen.dev 自己的 MCP 工具操作画布。

## 特性

- **自带模型对话** —— 通过 SSE 把完整 agent 会话（规划步骤、工具调用、工具结果）流式推到单页 Web UI；随时切换中转站 Base URL / Key / 模型。
- **历史会话与记录** —— 每次对话都本地持久化（`.data/sessions/`，已 gitignore），并在侧栏列出过往会话。重开任意会话即可回放完整记录：agent 文本、思考轮次、以及全部工具调用日志。
- **工具调用时间线** —— 每一轮渲染一个可折叠的"N 次工具调用"列表，带每个工具的状态（运行中 / 成功 / 失败）和参数预览，对标 pen.dev 自家 chat 面板。
- **用量统计** —— 实时统计条显示墙上用时、输入/输出/缓存 token、已用上下文、模型轮次（取自中转站返回的 `usage` 字段）。
- **并行 agent 扇出** —— 一次请求扇出 N 个内置 pen.dev 设计 agent，各自瞄准自己的容器节点，不受套餐 chat 并发限制。
- **画布状态与检查** —— 列出当前文档的顶层框、运行原始画布 DSL 片段（`execute`）、读取 App 状态。
- **视觉自查闭环** —— agent 截取的图会作为图片内容回喂进对话，让支持视觉的模型能自查自己的布局并迭代。
- **零 npm 依赖** —— 只用 Node.js 内置模块和全局 `fetch`。无需安装步骤，没有 lockfile 烦恼。
- **画布在官方 App 里看** —— 桌面 App 始终是渲染的唯一真相源；控制台从不在服务端复制或缓存画布图像。
- **全量工具** —— agent 运行时从 `tools/list` 自动暴露 pen.dev MCP 的全部工具（execute / save / get_style / open_canvas / start_task / browser / read_skill…，pen.dev 以后新增工具会自动继承），并自带本地 `read_file / list_dir / find_files / write_file / delete_file / run_shell`，可直接读写本机项目源码（用于"照现有代码复现 UI"等任务）。
- **受控 run_shell** —— 以 argv 方式直接执行单个白名单命令，**不经过任何 shell**（无管道/重定向/`$()`/反引号/PowerShell/cmd），从根上杜绝注入与"模型写不好 PowerShell"的问题；解释器（node/python/powershell/npm/make…）、破坏性（rm/del/format）、网络（curl/wget）命令一律拒绝。

## 工作原理

```
浏览器 UI ──HTTP/SSE──> 本地控制台服务 (127.0.0.1:8790)
                              │
                              ├── 拉起 pen.dev 的 mcp-server 可执行文件
                              │   (stdio 上的 JSON-RPC → 命名管道 → 桌面 App)
                              │        │
                              │        ├── execute / get_app_state / read_skill
                              │        └── spawn_agents  ──►  N 个内置 pen.dev agent
                              │
                              └── agent 循环 ──OpenAI 兼容──> 你的中转站端点
                                  （函数调用：execute、get_app_state、
                                    screenshot、spawn_agents）
```

三个关键部件：

1. **MCP 命名管道桥。** 每次工具调用都会拉起 pen.dev 自带的 `mcp-server` 可执行文件（带 `-app desktop -enable_spawn_agents`），通过它的 stdio 走 JSON-RPC，该可执行文件再经本地命名管道连到运行中的桌面 App。结果（文本、print 输出、图片）被规范化后返回浏览器。
2. **`spawn_agents` 扇出。** 控制台原样暴露 pen.dev 的内置多 agent 原语：一个 `{ prompt, containerNodes }` 配置数组，由 pen.dev 自己的 agent 并行执行。
3. **你自己的 agent 循环。** `/api/chat` 对你的中转站跑一个经典工具调用循环：模型收到一份设计 agent 系统提示 + pen.dev 的技能文档，每轮最多调用 28 步工具，工具截图作为图片部分回喂给支持视觉的模型。

## 项目结构

```
index.html            页面骨架（引用 css/style.css 与 js/*.js）
css/style.css         样式
js/                   前端模块（经典脚本，共享全局作用域）
  util.js state.js render.js sessions.js context.js chat.js documents.js config.js app.js
src/                  后端模块
  server.mjs agent.mjs mcp.mjs providers.mjs store.mjs
tools/mcp_call.mjs    调试用 MCP 调用器
test/                 test_providers.mjs（单测）、e2e.mjs（无头 Chrome CDP 端到端）
design/               本项目自身的 pen.dev 设计稿
.data/                运行时数据（会话/配置），已 gitignore
```

## 环境要求

- **Node.js ≥ 22**（ES modules + 全局 `fetch`）。
- **pen.dev 桌面 App 正在运行并已登录**，且目标 **.pen 文档已打开** —— 控制台驱动 App，不替代它。
- **一个 OpenAI 兼容中转站端点**，需支持**函数调用（function calling）**；最好模型还支持**视觉（图像输入）**，截图自查闭环就靠它。
- 内置 MCP 可执行文件的默认路径按 Windows 假设（可配置，见下）。

## 安装与运行

```bash
git clone <你的仓库地址> pencil-cli-console
cd pencil-cli-console

# 仅当 pen.dev 安装路径与默认不同（见"配置"）时才需要：
set PEN_MCP_EXE=C:\path\to\mcp-server-windows-x64.exe   # Windows cmd
# $env:PEN_MCP_EXE = "C:\path\to\mcp-server-windows-x64.exe"  # PowerShell

npm start
```

然后在浏览器打开 **http://127.0.0.1:8790**。没有需要等待的 `npm install` 步骤 —— 项目零依赖（`npm start` 只是运行 `node src/server.mjs`）。

## 配置

| 设置项 | 位置 | 说明 |
| --- | --- | --- |
| 中转站 **Base URL** | Web UI 设置行 | 例如 `https://your-relay.example.com/v1`；缺 `/v1` 会自动补 |
| **API Key** | Web UI 设置行 | 仅存浏览器 `localStorage`，随每个请求转发给本地服务 |
| **模型名** | Web UI 设置行 | 任何支持函数调用的中转站模型（强烈建议支持视觉） |
| MCP 可执行文件路径 | `PEN_MCP_EXE` 环境变量 | 回退默认值：`%LOCALAPPDATA%\Programs\Pen\resources\app.asar.unpacked\out\mcp-server-windows-x64.exe` |

三个中转站设置都持久化在 `localStorage`，页面打开时自动载入。

## API 接口

| 方法 | 路径 | 请求 | 响应 |
| --- | --- | --- | --- |
| `GET` | `/` | — | 控制台 UI（静态 HTML） |
| `GET` | `/api/state?uri=` | — | `{ appState: string, frames: [{ id, name }] }` —— 用于选容器的顶层框（不含图片） |
| `POST` | `/api/execute` | `{ uri, input }` | `{ text, prints, images }` —— 原始画布 DSL 执行 |
| `POST` | `/api/spawn` | `{ uri, config: [{ prompt, containerNodes: [id] }] }` | `{ text }` —— 扇出 N 个内置 agent；不受套餐 chat 并发上限约束 |
| `GET` | `/api/documents` | — | `{ documents: [{ name, uri, active }] }` —— 读取 pen.dev 桌面 App 当前打开的 .pen 标签页（来自 desktop-tabs.json，缺失时回退活动文档），供顶部文档下拉选择 |
| `GET` | `/css/*`、`/js/*` | — | 静态资源服务（前端已拆分为 `css/style.css` 与 `js/*.js`），含路径遍历防护与正确 MIME |
| `GET` | `/api/skill?force=1` | — | `{ chars, preview }` —— 注入系统提示的 pen.dev 技能文档（`force=1` 重新读取） |
| `GET` | `/api/sessions` | — | `{ sessions: [{ id, title, createdAt, updatedAt, model, uri, messageCount }] }` |
| `POST` | `/api/sessions` | `{ title?, model?, uri? }` | 创建出的会话对象 |
| `GET` | `/api/sessions/:id` | — | 完整会话，含全部消息（文本 / 工具块 / 用量） |
| `PATCH` | `/api/sessions/:id` | `{ title?, uri? }` | 更新后的会话 |
| `DELETE` | `/api/sessions/:id` | — | `{ ok: boolean }` |
| `POST` | `/api/chat` | `{ uri?, sessionId?, userText, model, apiKey, baseUrl }` | SSE 流：`{type:'session',sessionId,title}` · `{type:'meta'}` · `{type:'thinking',ms}` · `{type:'usage',usage,elapsedMs}` · `{type:'assistant',text}` · `{type:'tool',name,args}` · `{type:'tool_result',name,preview,ok}` · `{type:'done',message}` · `{type:'error',message}`。省略 `sessionId` 时新建会话；用户与助手消息在服务端持久化。 |

> 注：早先的 `/api/shot` 接口已**移除** —— 控制台按设计不展示画布图片。会话记录存于 `.data/sessions/`（已 gitignore）；你的中转站 API Key 绝不写入其中。

## 安全说明

- HTTP 服务只绑定 **127.0.0.1**；绝不暴露到你的网络。
- 你的中转站 API Key 存放在**浏览器 `localStorage`**，随每个请求发给本地服务，由它转发给你的中转站。服务端**从不写盘**、也从不记录。
- MCP 可执行文件每次调用都带硬超时拉起，且只传上面那组固定参数 —— Web 层不存在任意命令执行。
- `write_file / delete_file` 会改动本机文件。默认不限根目录（本机单用户工具），**生产强烈建议设置 `PEN_AGENT_FS_ROOTS`**（`path.delimiter` 分隔的白名单目录）把读写限制在项目内；`delete_file` 只删文件、拒绝删目录，`write_file` 限 1MB。
- `run_shell` 用 `spawn(shell:false)` 以 argv 直接执行**单个白名单命令**，不启动任何 shell，因此没有管道/重定向/命令替换/PowerShell/cmd 语法，也杜绝注入。默认白名单为常见只读/安全 CLI；**解释器（node/python/powershell/pwsh/cmd/sh/bash/npm/make/curl… 等能跑任意代码或联网的命令）与破坏性命令（rm/del/format/reg/taskkill…）一律拒绝**。可用 `PEN_SHELL_DISABLE=1` 完全关闭，`PEN_SHELL_ALLOW` / `PEN_SHELL_DENY` 覆盖名单。注意 Windows 下 `echo/dir/type` 等 cmd 内建因不经 shell 而无法作为程序运行（这是安全取舍）。白名单是护栏而非沙箱——真正强隔离请用容器。

## 常见问题

| 症状 | 可能原因 / 解决 |
| --- | --- |
| `MCP timeout` 或拉起失败 | pen.dev 桌面 App 未运行或未登录；或 `PEN_MCP_EXE` 指向了不存在的可执行文件 |
| 顶层框为空 / 无文档 | 在桌面 App 里打开一个 `.pen` 文件，再刷新 `/api/state` |
| 模型返回 4xx / "模型 HTTP …" | 中转站 Base URL 不对、Key 无效，或模型不支持函数调用 —— 换一个支持工具调用的模型 |
| agent 忽略截图 | 模型不支持视觉；在中转站换成多模态模型 |
| 8790 端口 `EADDRINUSE` | 有另一个实例（或 App）占用端口 —— 关掉它，或在 `src/server.mjs` 改 `PORT` |
| 技能预览为空 | 确认桌面 App 已连接，然后 `GET /api/skill?force=1` 强制重载 |

## 免责声明

这是一个**非官方**社区工具。它与 pen.dev 或 High Agency **无任何关联、背书或连接**。它在你自己的机器上与 pen.dev 本地自带的 MCP 服务交互。你有责任确保你对本工具的使用符合 **pen.dev 服务条款**及任何适用法律。软件以 MIT 许可证"按原样"提供，不含任何形式的担保。

## 许可证

[MIT](./LICENSE) © 2026 Adsryen
