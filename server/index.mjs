import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { ConfigStore } from './config.mjs';
import { TelemetryCollector } from './telemetry.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  let dataDir = path.join(PLUGIN_ROOT, '.data');
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      const val = arg.slice('--data-dir='.length).trim();
      if (val) dataDir = val;
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[i + 1].trim();
      i += 1;
    }
  }
  return { dataDir };
}

function fmtTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
}

function fmtUsd(n) {
  const v = Number(n) || 0;
  if (v === 0) return '$0.00';
  if (v < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(2)}`;
}

function formatSummaryText(data) {
  const lines = [];
  const active = data.activeConversation;
  if (active) {
    lines.push(
      `Current Context (${active.title}): ${fmtTokens(active.currentContextTokens)} / ${fmtTokens(active.contextLimit)} (${active.contextPct}%) on ${active.currentContextModelDisplay}` +
        (active.compactionCount > 0 ? `, ${active.compactionCount} compaction(s)` : ''),
    );
  }
  const q5 = data.quotaWindows.fiveHour;
  const q7 = data.quotaWindows.sevenDay;
  const q30 = data.quotaWindows.monthly;
  lines.push(
    `5h Rolling Window: ${fmtTokens(q5.totalTokens)} / ${fmtTokens(q5.budgetTokens)} (${q5.pct}%), est. ${fmtUsd(q5.costUsd)} (${q5.calls} calls)`,
  );
  lines.push(
    `7d Rolling Window: ${fmtTokens(q7.totalTokens)} / ${fmtTokens(q7.budgetTokens)} (${q7.pct}%), est. ${fmtUsd(q7.costUsd)} / ${fmtUsd(q7.weeklyUsdBudget)} (${q7.calls} calls)`,
  );
  if (q30) {
    lines.push(
      `30d Subscription (${q30.planName}): est. ${fmtUsd(q30.costUsd)} / ${fmtUsd(q30.monthlyUsdBudget)} (${q30.monthlyUsdPct}%)`,
    );
  }
  lines.push(
    `Selected Range (${data.timeRange}): ${fmtTokens(data.summary.totalTokens)} total (Input ${fmtTokens(data.summary.inputTokens)}, Cache Read ${fmtTokens(data.summary.cacheReadTokens)} [${data.summary.cacheHitRate}% hit], Output ${fmtTokens(data.summary.outputTokens)}), est. ${fmtUsd(data.summary.costUsd)}`,
  );
  return lines.join('\n');
}

const { dataDir } = parseArgs(process.argv.slice(2));
const configStore = new ConfigStore(dataDir);
const collector = new TelemetryCollector();

const APP_URI = 'ui://usage-monitor/app.html';
const APP_MIME = 'text/html;profile=mcp-app';

function loadAppHtml() {
  const htmlPath =
    process.env.USAGE_MONITOR_APP_HTML ||
    path.join(PLUGIN_ROOT, 'ui', 'dist', 'app.html');
  if (!fs.existsSync(htmlPath)) {
    return `<!doctype html><html><body style="font-family:system-ui;padding:24px;"><h3>Usage Monitor UI not built</h3><p>Expected bundle at ${htmlPath}</p></body></html>`;
  }
  return fs.readFileSync(htmlPath, 'utf8');
}

const server = new McpServer(
  {
    name: 'usage-monitor',
    version: '1.0.0',
  },
  {
    capabilities: {
      resources: {},
      tools: {},
    },
  },
);

server.registerResource(
  'usage-monitor-app',
  APP_URI,
  {
    title: 'Antigravity Usage Monitor Dashboard',
    description: 'Interactive dashboard for context windows, token usage, rolling quotas, and cost estimation.',
    mimeType: APP_MIME,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME,
        text: loadAppHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  }),
);

const TimeRangeSchema = z.enum(['5h', '24h', '7d', '30d', 'all']);

server.registerTool(
  'open_usage_dashboard',
  {
    title: 'Usage Monitor',
    description:
      'Open the interactive Antigravity Usage Monitor dashboard displaying real-time context window occupancy, token usage (input, cache read, output), 5-hour & 7-day rolling quota windows, and custom budgets.',
    inputSchema: {
      timeRange: TimeRangeSchema.optional().describe('Time range filter: 5h, 24h, 7d (default), 30d, or all.'),
      conversationId: z.string().optional().describe('Optional conversation ID to inspect in the context analyzer.'),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Usage Monitor' },
          { type: 'global', title: 'Usage Monitor' },
        ],
      },
    },
  },
  async (args = {}) => {
    const config = configStore.load();
    const data = await collector.collectDashboard({
      timeRange: args?.timeRange || '7d',
      conversationId: args?.conversationId || '',
      config,
    });
    return {
      content: [{ type: 'text', text: formatSummaryText(data) }],
      structuredContent: data,
    };
  },
);

server.registerTool(
  'get_usage_summary',
  {
    title: 'Get Usage Summary',
    description:
      'Retrieve a concise summary of Antigravity context window usage, token consumption, cache hit rate, 5-hour/7-day rolling quota windows, and estimated costs without opening the full dashboard.',
    inputSchema: {
      timeRange: TimeRangeSchema.optional().describe('Time range filter: 5h, 24h, 7d (default), 30d, or all.'),
      conversationId: z.string().optional().describe('Optional conversation ID to inspect.'),
    },
  },
  async (args = {}) => {
    const config = configStore.load();
    const data = await collector.collectDashboard({
      timeRange: args?.timeRange || '7d',
      conversationId: args?.conversationId || '',
      config,
    });
    const compactPayload = {
      generatedAtMs: data.generatedAtMs,
      timeRange: data.timeRange,
      quotaWindows: data.quotaWindows,
      summary: data.summary,
      modelBreakdown: data.modelBreakdown,
      activeConversation: data.activeConversation
        ? {
            id: data.activeConversation.id,
            title: data.activeConversation.title,
            currentContextModelDisplay: data.activeConversation.currentContextModelDisplay,
            currentContextTokens: data.activeConversation.currentContextTokens,
            contextLimit: data.activeConversation.contextLimit,
            contextPct: data.activeConversation.contextPct,
            peakContextTokens: data.activeConversation.peakContextTokens,
            compactionCount: data.activeConversation.compactionCount,
            topSpikes: data.activeConversation.topSpikes.slice(0, 5),
            totals: data.activeConversation.totals,
          }
        : null,
    };
    return {
      content: [{ type: 'text', text: formatSummaryText(data) }],
      structuredContent: compactPayload,
    };
  },
);

server.registerTool(
  'app_get_dashboard_data',
  {
    title: 'Refresh Dashboard Data',
    description: 'App-only tool to refresh dashboard telemetry.',
    inputSchema: {
      timeRange: TimeRangeSchema.optional(),
      conversationId: z.string().optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args = {}) => {
    const config = configStore.load();
    const data = await collector.collectDashboard({
      timeRange: args?.timeRange || '7d',
      conversationId: args?.conversationId || '',
      config,
    });
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: data,
    };
  },
);

server.registerTool(
  'app_get_conversation_detail',
  {
    title: 'Get Conversation Detail',
    description: 'App-only tool to inspect a specific conversation timeline and context spikes.',
    inputSchema: {
      conversationId: z.string(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args) => {
    const config = configStore.load();
    const detail = await collector.getConversationDetail(args.conversationId, config);
    return {
      content: [{ type: 'text', text: detail ? 'ok' : 'not_found' }],
      structuredContent: { activeConversation: detail },
    };
  },
);

server.registerTool(
  'app_save_config',
  {
    title: 'Save Monitor Config',
    description: 'App-only tool to persist budget, context limit, and model pricing settings.',
    inputSchema: {
      config: z.record(z.string(), z.any()).optional(),
      reset: z.boolean().optional(),
      timeRange: TimeRangeSchema.optional(),
      conversationId: z.string().optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args = {}) => {
    const nextConfig = args.reset
      ? configStore.reset()
      : configStore.save(args.config || {});
    const data = await collector.collectDashboard({
      timeRange: args?.timeRange || '7d',
      conversationId: args?.conversationId || '',
      config: nextConfig,
    });
    return {
      content: [{ type: 'text', text: 'saved' }],
      structuredContent: data,
    };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
