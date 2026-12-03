# Antigravity Usage Monitor

An interactive **MCP App** plugin for **Google Antigravity** to monitor context window occupancy, exact token consumption (Uncached Input / Cache Read / Output), 5-hour & 7-day rolling quota windows, and subscription budget estimation (defaults to **Google AI Ultra — \$200/month**).

一款专为 **Google Antigravity** 打造的原生 **MCP App** 监控插件，支持在右侧辅助栏（Side Pane）和左侧边栏全屏实时查看上下文窗口占用、Token 消耗明细、5 小时 / 7 天滑动窗口额度进度与月度订阅估算（默认配置 **Google AI Ultra \$200/月**）。

---

## Features / 核心功能

- **Real-Time Context Window Monitor / 上下文窗口实时监控**
  - Reads local Antigravity transcripts (`~/.gemini/antigravity*/brain/*/transcript.jsonl`) to compute exact per-step `input_tokens + cache_read_tokens` vs. model context limits (e.g. Gemini 4 Neon 512K, Gemini 4 Hydrogen/Carbon 1M, Claude 200K).
  - Interactive SVG context growth curve with warning/critical thresholds and `CHECKPOINT` (`/compact`) compaction markers showing reclaimed tokens.
  - **Top Context Spikes**: attributes the largest single-step context jumps to the tool calls that triggered them.
- **Token Usage Breakdown / Token 消耗明细**
  - Separates **Uncached Input**, **Cache Read** (with Cache Hit Rate %), and **Output** tokens across `5h`, `24h`, `7d`, `30d`, and `All` time ranges.
  - Stacked SVG time-series bar chart and per-model breakdown table.
- **Rolling Quota & Subscription Budgets / 额度窗口与订阅预算**
  - **5-Hour Rolling Window** (default 50M tokens) with earliest roll-off countdown.
  - **7-Day Weekly Window** (default 250M tokens / \$50 weekly equivalent).
  - **30-Day Subscription Reference** (default **Google AI Ultra — \$200/mo**), with one-click presets for `Google AI Ultra ($200/mo)`, `Google AI Pro ($20/mo)`, and `Free / Plus`.
- **Sessions Explorer & Persistent Settings / 会话排行与持久化配置**
  - Searchable, sortable session list across Antigravity App, CLI, and IDE logs.
  - Custom budgets, context limits, auto-refresh interval, and per-model pricing persisted in `${PLUGIN_DATA}/config.json`.

> **Note on Official Quotas**: Official Google AI Pro/Ultra server-side remaining percentage and AI Credits balance are not exposed to third-party plugins (view those in Antigravity **Settings** or CLI `/usage`). This plugin tracks exact local token consumption and rolling windows against customizable budgets.

---

## Installation / 安装方式

### Requirements
- Node.js >= 18
- Google Antigravity App (or CLI / IDE)

### One-Step Install (Recommended)

```bash
git clone https://github.com/Ashside/antigravity-usage-monitor.git
cd antigravity-usage-monitor
./install.sh
```

Antigravity automatically discovers plugins in `~/.gemini/config/plugins/usage-monitor/` with no restart required.

### Manual Install

```bash
git clone https://github.com/Ashside/antigravity-usage-monitor.git ~/.gemini/config/plugins/usage-monitor
cd ~/.gemini/config/plugins/usage-monitor
chmod +x bin/server.sh
npm install --omit=dev
```

---

## Usage / 使用方式

- **Side Pane**: Click `+` in the Antigravity auxiliary side pane and choose **Usage Monitor**.
- **Full-Page Sidebar**: Click **Usage Monitor** in the left sidebar.
- **In Chat**: Ask Antigravity *"Open Usage Monitor"* or *"Summarize my token usage and context window"*.

---

## Development / 二次开发

```bash
npm install
npm run build:ui   # Rebuilds self-contained ui/dist/app.html
```

To reload the MCP server after modifying server files inside an Antigravity terminal:

```bash
curl -sf -H "Content-Type: application/json" \
  -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
  -d '{"serverName": "usage-monitor_monitor"}' \
  "http://${ANTIGRAVITY_LS_ADDRESS:-localhost:5387}/exa.language_server_pb.LanguageServerService/RefreshMcpServers"
```

## License

[MIT](./LICENSE)
