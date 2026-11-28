# pencil-cli-console

[中文](./README.md) · **English**

A local, dependency-free web console for [pen.dev](https://www.pen.dev) design agents.

It does two things:

1. **Chat replacement** — drive pen.dev's canvas-editing agents from your own chat loop, backed by any OpenAI-compatible relay endpoint you control (your API key, your models).
2. **Parallel / multi-process orchestration** — fan out multiple built-in pen.dev agents at once through pen.dev's local MCP server, sidestepping the per-plan parallel-agent cap of the official chat.

The console deliberately does **not** render the design canvas. You watch the live result in pen.dev's official desktop app; the console is strictly for conversation, tool calls, and orchestration.

## Why

pen.dev is an excellent AI-native design tool, but two constraints bite hard in practice:

- **Plan-level parallel-agent caps.** The official chat limits how many design agents may run concurrently, which makes "generate five layout directions side by side" awkward or impossible depending on your plan. The local MCP server exposes a `spawn_agents` primitive that fans out pen.dev's *built-in* agents against specific container frames — this console drives that primitive directly.
- **No external chat API.** pen.dev's agent chat is closed to third-party models. This console runs its **own** agent loop against an OpenAI-compatible endpoint (a relay/portal of your choice), so you pick the model, the price, and the provider, while the model operates the canvas through pen.dev's own MCP tools.

## Features

- **Bring-your-own model chat** — stream a full agent conversation (planning steps, tool calls, tool results) over SSE to a single-page web UI; swap relay base URL / key / model at any time.
- **Conversation history & records** — every chat is persisted locally (`.data/sessions/`, git-ignored) and shown in a sidebar of past sessions. Re-open any session to replay the full transcript: assistant text, thinking rounds, and the complete tool-call log.
- **Tool-call timeline** — each turn renders a collapsible "N tool calls" list with per-tool status (running / ok / error) and argument preview, mirroring pen.dev's own chat panel.
- **Usage stats** — a live stats bar reports wall-clock working time, input/output/cache tokens, context used, and model rounds per run (read from the relay's `usage` field).
- **Parallel agent fan-out** — one request spawns N built-in pen.dev designer agents, each targeting its own container nodes, not limited by the plan's chat parallelism.
- **Canvas state & inspection** — list top-level frames of the open document, run raw canvas DSL snippets (`execute`), and read app state.
- **Visual self-check loop** — screenshots taken by the agent are fed back into the conversation as image content, so a vision-capable model can inspect its own layout and iterate.
- **Zero npm dependencies** — Node.js builtins and global `fetch` only. No install step, no lockfile churn.
- **Canvas viewed in the official app** — the desktop app remains the single source of truth for rendering; the console never duplicates or caches canvas imagery server-side.
- **Full tool surface** — at runtime the agent auto-exposes every pen.dev MCP tool from `tools/list` (execute / save / get_style / open_canvas / start_task / browser / read_skill…; new pen.dev tools are inherited automatically) and adds local `read_file / list_dir / find_files / write_file / delete_file / run_shell`, so it can read and write your project source directly (e.g. "reproduce the current code's UI").
- **Guarded run_shell** — executes a single allowlisted command via argv with **no shell at all** (no pipes / redirection / `$()` / backticks / PowerShell / cmd), eliminating injection and the "models write PowerShell badly" problem. Interpreters (node/python/powershell/npm/make…), destructive (rm/del/format…) and network (curl/wget…) commands are refused.

## How it works

```
Browser UI ──HTTP/SSE──> local console server (127.0.0.1:8790)
                              │
                              ├── spawns pen.dev's mcp-server executable
                              │   (JSON-RPC over stdio → named pipe → desktop app)
                              │        │
                              │        ├── execute / get_app_state / read_skill
                              │        └── spawn_agents  ──►  N built-in pen.dev agents
                              │
                              └── agent loop ──OpenAI-compatible──> your relay endpoint
                                  (function calling: execute, get_app_state,
                                   screenshot, spawn_agents)
```

Three moving parts:

1. **MCP named-pipe bridge.** Each tool call spawns pen.dev's bundled `mcp-server` executable (with `-app desktop -enable_spawn_agents`), speaks JSON-RPC over its stdio, and the executable connects to the running desktop app over a local named pipe. Results (text, print output, images) are normalized and returned to the browser.
2. **`spawn_agents` fan-out.** The console exposes pen.dev's built-in multi-agent primitive as-is: a config array of `{ prompt, containerNodes }` entries, executed in parallel by pen.dev's own agents.
3. **Your own agent loop.** `/api/chat` runs a classic tool-calling loop against your relay: the model receives a design-agent system prompt plus pen.dev's skill documentation, may call up to 28 steps of tools per turn, and tool screenshots are returned as image parts for vision models.

## Project structure

```
index.html            page skeleton (links css/style.css and js/*.js)
css/style.css         styles
js/                   frontend modules (classic scripts sharing global scope)
  util.js state.js render.js sessions.js context.js chat.js documents.js config.js app.js
src/                  backend modules
  server.mjs agent.mjs mcp.mjs providers.mjs store.mjs
tools/mcp_call.mjs    debug MCP caller
test/                 test_providers.mjs (unit), e2e.mjs (headless Chrome CDP end-to-end)
design/               this project's own pen.dev design file
.data/                runtime data (sessions/config), git-ignored
```

## Requirements

- **Node.js ≥ 22** (ES modules + global `fetch`).
- **pen.dev desktop app running and signed in**, with the target **.pen document open** — the console drives the app, it does not replace it.
- **An OpenAI-compatible relay endpoint** that supports **function calling**; ideally the model also supports **vision** (image input), which is how the screenshot self-check loop works.
- Windows paths are assumed for the bundled MCP executable default (configurable — see below).

## Install & run

```bash
git clone <your-fork-url> pencil-cli-console
cd pencil-cli-console

# Only if the pen.dev install path differs from the default (see Configuration):
set PEN_MCP_EXE=C:\path\to\mcp-server-windows-x64.exe   # Windows cmd
# $env:PEN_MCP_EXE = "C:\path\to\mcp-server-windows-x64.exe"  # PowerShell

npm start
```

Then open **http://127.0.0.1:8790** in your browser. There is no `npm install` step to wait for — the project has zero dependencies (`npm start` just runs `node src/server.mjs`).

## Configuration

| Setting | Where | Notes |
| --- | --- | --- |
| Relay **Base URL** | Web UI settings row | e.g. `https://your-relay.example.com/v1`; `/v1` is appended automatically if missing |
| **API key** | Web UI settings row | Stored only in browser `localStorage`, forwarded per-request to the local server |
| **Model name** | Web UI settings row | Any relay model with function calling (vision strongly recommended) |
| MCP executable path | `PEN_MCP_EXE` env var | Fallback default: `%LOCALAPPDATA%\Programs\Pen\resources\app.asar.unpacked\out\mcp-server-windows-x64.exe` |

All three relay settings persist in `localStorage` and are reloaded on page open.

## API endpoints

| Method | Path | Request | Response |
| --- | --- | --- | --- |
| `GET` | `/` | — | The console UI (static HTML) |
| `GET` | `/api/state?uri=` | — | `{ appState: string, frames: [{ id, name }] }` — top-level frames for container selection (no images) |
| `POST` | `/api/execute` | `{ uri, input }` | `{ text, prints, images }` — raw canvas DSL execution |
| `POST` | `/api/spawn` | `{ uri, config: [{ prompt, containerNodes: [id] }] }` | `{ text }` — fans out N built-in agents; not limited by the plan's chat parallel cap |
| `GET` | `/api/documents` | — | `{ documents: [{ name, uri, active }] }` — the .pen tabs currently open in the pen.dev desktop app (from desktop-tabs.json, falls back to the active document), powering the document dropdown |
| `GET` | `/css/*`, `/js/*` | — | Static asset serving (the frontend is split into `css/style.css` and `js/*.js`), with path-traversal protection and correct MIME |
| `GET` | `/api/skill?force=1` | — | `{ chars, preview }` — pen.dev skill docs loaded into the system prompt (`force=1` re-reads) |
| `GET` | `/api/sessions` | — | `{ sessions: [{ id, title, createdAt, updatedAt, model, uri, messageCount }] }` |
| `POST` | `/api/sessions` | `{ title?, model?, uri? }` | the created session object |
| `GET` | `/api/sessions/:id` | — | full session incl. all messages (text / tool blocks / usage) |
| `PATCH` | `/api/sessions/:id` | `{ title?, uri? }` | updated session |
| `DELETE` | `/api/sessions/:id` | — | `{ ok: boolean }` |
| `POST` | `/api/chat` | `{ uri?, sessionId?, userText, model, apiKey, baseUrl }` | SSE stream: `{type:'session',sessionId,title}` · `{type:'meta'}` · `{type:'thinking',ms}` · `{type:'usage',usage,elapsedMs}` · `{type:'assistant',text}` · `{type:'tool',name,args}` · `{type:'tool_result',name,preview,ok}` · `{type:'done',message}` · `{type:'error',message}`. If `sessionId` is omitted a new session is created; the user and assistant messages are persisted server-side. |

> Note: the earlier `/api/shot` endpoint is **removed** — there is no canvas image display in the console by design. Session transcripts are stored under `.data/sessions/` (git-ignored); your relay API key is never written there.

## Security notes

- The HTTP server binds to **127.0.0.1 only**; it is never exposed to your network.
- Your relay API key lives in **browser `localStorage`** and is sent per-request to the local server, which forwards it to your relay. It is **never written to disk** by the server and never logged.
- The MCP executable is spawned per call with a hard timeout, and only the fixed argument set above is ever passed — no arbitrary command execution from the web layer.
- `write_file / delete_file` modify local files. By default there is no root restriction (single-user local tool), but you **should set `PEN_AGENT_FS_ROOTS`** (a `path.delimiter`-separated allowlist) to bound reads/writes to your projects; `delete_file` only removes files (refuses directories) and `write_file` caps at 1MB.
- `run_shell` runs a single allowlisted command with `spawn(shell:false)` (argv, **no shell**), so there are no pipes / redirection / command substitution / PowerShell / cmd and no injection. Interpreters (node/python/powershell/pwsh/cmd/sh/bash/npm/make/curl…) and destructive commands (rm/del/format/reg/taskkill…) are denied. Set `PEN_SHELL_DISABLE=1` to turn it off entirely, or `PEN_SHELL_ALLOW` / `PEN_SHELL_DENY` to override. Note: on Windows, cmd builtins (echo/dir/type…) are not standalone executables and thus won't run — a deliberate safety tradeoff. The allowlist is a guardrail, not a sandbox; for hard isolation use a container.

## Troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| `MCP timeout` or spawn failure | pen.dev desktop app not running, or not signed in; or `PEN_MCP_EXE` points to a non-existent executable |
| Empty frames / no document | Open a `.pen` file in the desktop app, then refresh `/api/state` |
| Model returns 4xx / "模型 HTTP …" | Relay base URL wrong, key invalid, or the model does not support function calling — try a tool-capable model |
| Agent ignores screenshots | Model lacks vision support; switch to a multimodal model on your relay |
| `EADDRINUSE` on 8790 | Another instance (or app) holds the port — stop it or change `PORT` in `src/server.mjs` |
| Skill preview empty | Check the desktop app is connected, then `GET /api/skill?force=1` to force a reload |

## Disclaimer

This is an **unofficial** community tool. It is **not affiliated with, endorsed by, or connected to pen.dev or High Agency**. It interacts with pen.dev's locally bundled MCP server on your own machine. You are responsible for ensuring your use of this tool complies with the **pen.dev Terms of Service** and any applicable laws. The software is provided under the MIT license, as-is, without warranty of any kind.

## License

[MIT](./LICENSE) © 2026 Adsryen
