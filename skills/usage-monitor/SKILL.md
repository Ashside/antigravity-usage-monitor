---
name: usage-monitor
description: Monitor Antigravity context window usage, token consumption (input, cache read, output), 5-hour and 7-day rolling quota windows, custom budgets, and estimated costs via the interactive Usage Monitor MCP App dashboard.
---

# Usage Monitor

Use this plugin's MCP tools when the user wants to inspect or visualize Antigravity context window occupancy, token usage, cache hit rates, compaction checkpoints, 5-hour/7-day rolling quota consumption, or cost estimates.

## Available Tools

- `open_usage_dashboard`: Opens the interactive **Usage Monitor** MCP App dashboard (in the side pane, inline, or full-page global view). Prefer this when the user asks to open/show the monitor, view charts, inspect context growth, or configure budgets/pricing.
- `get_usage_summary`: Returns a concise text and structured summary of current context window usage and token/budget stats without forcing the UI open. Useful when the user asks a quick question in chat.

## Notes on Official Quotas

Local transcripts provide exact per-step `input_tokens`, `cache_read_tokens`, `output_tokens`, model names, and `CHECKPOINT` (`/compact`) events. Official Google AI Pro/Ultra server-side remaining percentage and AI Credits balance are not exposed to plugins; users can view those in Antigravity **Settings**, while this dashboard tracks exact local 5-hour and 7-day rolling windows against customizable budgets.
