import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  estimateCostUsd,
  formatModelDisplayName,
  getModelContextLimit,
  matchModelKey,
} from './config.mjs';

const BRAIN_ROOTS = [
  { surface: 'app', dir: path.join(os.homedir(), '.gemini', 'antigravity', 'brain') },
  { surface: 'cli', dir: path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain') },
  { surface: 'ide', dir: path.join(os.homedir(), '.gemini', 'antigravity-ide', 'brain') },
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractPromptPreview(content) {
  if (!content || typeof content !== 'string') return '';
  const match = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  const raw = match ? match[1] : content;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  return cleaned.length > 96 ? `${cleaned.slice(0, 95)}…` : cleaned;
}

function parseTimestampMs(ts, fallbackMs) {
  if (!ts) return fallbackMs;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : fallbackMs;
}

export class TelemetryCollector {
  constructor() {
    // Map<filePath, { mtimeMs, size, parsed }>
    this.fileCache = new Map();
    this.metaCache = { fetchedAt: 0, byId: new Map() };
  }

  async fetchConversationMetadata() {
    const now = Date.now();
    if (now - this.metaCache.fetchedAt < 4000) {
      return this.metaCache.byId;
    }

    const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
    const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN;
    if (!lsAddr || !csrfToken) {
      return this.metaCache.byId;
    }

    const byId = new Map();
    try {
      let pageToken = '';
      for (let page = 0; page < 3; page++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1200);
        const body = { pageSize: 100, includeArchived: true };
        if (pageToken) body.pageToken = pageToken;
        const resp = await fetch(
          `http://${lsAddr}/product.v1.ConversationService/ListConversations`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Connect-Protocol-Version': '1',
              'x-antigravity-csrf-token': csrfToken,
            },
            body: JSON.stringify(body),
            signal: controller.signal,
          },
        );
        clearTimeout(timer);
        if (!resp.ok) break;
        const data = await resp.json();
        for (const conv of data.conversations ?? []) {
          if (!conv?.id) continue;
          byId.set(conv.id, {
            title: conv.annotations?.title || '',
            summary: conv.state?.summary || '',
            runState: conv.state?.runState || '',
            updateTime: conv.state?.updateTime || '',
            archived: Boolean(conv.annotations?.archived),
            projectId: conv.metadata?.projectId || '',
            parentConversationId: conv.metadata?.parentConversationId || '',
          });
        }
        if (!data.nextPageToken) break;
        pageToken = data.nextPageToken;
      }
      this.metaCache = { fetchedAt: now, byId };
    } catch {
      // Gracefully fall back to transcript-derived titles
      this.metaCache.fetchedAt = now;
    }
    return this.metaCache.byId;
  }

  discoverTranscriptFiles() {
    const found = [];
    for (const root of BRAIN_ROOTS) {
      if (!fs.existsSync(root.dir)) continue;
      let entries;
      try {
        entries = fs.readdirSync(root.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (!UUID_RE.test(entry.name)) continue;
        const transcriptPath = path.join(
          root.dir,
          entry.name,
          '.system_generated',
          'logs',
          'transcript.jsonl',
        );
        try {
          const stat = fs.statSync(transcriptPath);
          if (stat.isFile()) {
            found.push({
              id: entry.name,
              surface: root.surface,
              filePath: transcriptPath,
              mtimeMs: stat.mtimeMs,
              size: stat.size,
            });
          }
        } catch {
          // Ignore directories without transcript.jsonl
        }
      }
    }
    return found;
  }

  parseTranscript(fileInfo) {
    const cached = this.fileCache.get(fileInfo.filePath);
    if (cached && cached.mtimeMs === fileInfo.mtimeMs && cached.size === fileInfo.size) {
      return cached.parsed;
    }

    const raw = fs.readFileSync(fileInfo.filePath, 'utf8');
    const lines = raw.split('\n');

    let firstPrompt = '';
    let firstTs = null;
    let lastTs = fileInfo.mtimeMs;
    let lastModel = 'unknown';
    let userTurns = 0;
    let errorCount = 0;

    const events = [];
    const modelCounts = new Map();

    for (const line of lines) {
      if (!line || !line.trim()) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }

      const tsMs = parseTimestampMs(rec.created_at, fileInfo.mtimeMs);
      if (firstTs === null || tsMs < firstTs) firstTs = tsMs;
      if (tsMs > lastTs) lastTs = tsMs;

      if (rec.type === 'USER_INPUT') {
        userTurns += 1;
        if (!firstPrompt) {
          firstPrompt = extractPromptPreview(rec.content);
        }
      }

      if (rec.type === 'ERROR_MESSAGE' || rec.error) {
        errorCount += 1;
      }

      const isPlanner = rec.type === 'PLANNER_RESPONSE';
      const isCheckpoint = rec.type === 'CHECKPOINT';

      if (isPlanner || isCheckpoint) {
        const inputTokens = Number(rec.input_tokens) || 0;
        const cacheReadTokens = Number(rec.cache_read_tokens) || 0;
        const outputTokens = Number(rec.output_tokens) || 0;
        const model = rec.model || (isCheckpoint ? lastModel : 'unknown');

        if (rec.model) {
          lastModel = rec.model;
          modelCounts.set(rec.model, (modelCounts.get(rec.model) || 0) + 1);
        }

        const toolCalls = Array.isArray(rec.tool_calls)
          ? rec.tool_calls.map((tc) => tc?.name).filter(Boolean)
          : [];

        // Keep checkpoint events even if token fields are missing (to show compaction marker)
        if (isCheckpoint || inputTokens > 0 || cacheReadTokens > 0 || outputTokens > 0) {
          events.push({
            stepIndex: Number(rec.step_index) || 0,
            type: rec.type,
            tsMs,
            model,
            inputTokens,
            cacheReadTokens,
            outputTokens,
            contextTokens: inputTokens + cacheReadTokens,
            totalTokens: inputTokens + cacheReadTokens + outputTokens,
            toolCalls,
            hasError: Boolean(rec.error),
          });
        }
      }
    }

    // Determine primary model (most frequent, fallback to lastModel)
    let primaryModel = lastModel;
    let bestCount = -1;
    for (const [m, count] of modelCounts.entries()) {
      if (count > bestCount) {
        bestCount = count;
        primaryModel = m;
      }
    }

    // Current context window = latest PLANNER_RESPONSE (since CHECKPOINT compresses right before next turn)
    let currentContextTokens = 0;
    let currentContextModel = lastModel;
    let peakContextTokens = 0;
    let peakContextModel = lastModel;
    let compactionCount = 0;
    let totalSavedByCompaction = 0;
    const compactions = [];
    const spikes = [];

    let prevPlanner = null;
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'PLANNER_RESPONSE') {
        if (ev.contextTokens > peakContextTokens) {
          peakContextTokens = ev.contextTokens;
          peakContextModel = ev.model;
        }
        currentContextTokens = ev.contextTokens;
        currentContextModel = ev.model;

        if (prevPlanner && ev.contextTokens > prevPlanner.contextTokens) {
          const delta = ev.contextTokens - prevPlanner.contextTokens;
          spikes.push({
            stepIndex: ev.stepIndex,
            tsMs: ev.tsMs,
            model: ev.model,
            prevContext: prevPlanner.contextTokens,
            newContext: ev.contextTokens,
            delta,
            triggerTools: prevPlanner.toolCalls.slice(0, 6),
          });
        }
        prevPlanner = ev;
      } else if (ev.type === 'CHECKPOINT') {
        compactionCount += 1;
        const beforeCtx = prevPlanner ? prevPlanner.contextTokens : ev.contextTokens;
        // Find next PLANNER_RESPONSE
        let afterCtx = null;
        for (let j = i + 1; j < events.length; j++) {
          if (events[j].type === 'PLANNER_RESPONSE') {
            afterCtx = events[j].contextTokens;
            break;
          }
        }
        const saved =
          afterCtx !== null && beforeCtx > afterCtx ? beforeCtx - afterCtx : 0;
        totalSavedByCompaction += saved;
        compactions.push({
          stepIndex: ev.stepIndex,
          tsMs: ev.tsMs,
          beforeContext: beforeCtx,
          afterContext: afterCtx,
          savedTokens: saved,
          checkpointTokens: ev.totalTokens,
        });
        prevPlanner = null;
      }
    }

    spikes.sort((a, b) => b.delta - a.delta);

    const parsed = {
      id: fileInfo.id,
      surface: fileInfo.surface,
      filePath: fileInfo.filePath,
      firstPrompt,
      createdAtMs: firstTs ?? fileInfo.mtimeMs,
      lastActiveMs: lastTs,
      userTurns,
      errorCount,
      primaryModel,
      currentContextModel,
      currentContextTokens,
      peakContextTokens,
      peakContextModel,
      compactionCount,
      totalSavedByCompaction,
      compactions,
      topSpikes: spikes.slice(0, 10),
      events,
    };

    this.fileCache.set(fileInfo.filePath, {
      mtimeMs: fileInfo.mtimeMs,
      size: fileInfo.size,
      parsed,
    });
    return parsed;
  }

  getTimeRangeCutoffMs(timeRange, nowMs) {
    switch (timeRange) {
      case '5h':
        return nowMs - 5 * 3600 * 1000;
      case '24h':
        return nowMs - 24 * 3600 * 1000;
      case '7d':
        return nowMs - 7 * 24 * 3600 * 1000;
      case '30d':
        return nowMs - 30 * 24 * 3600 * 1000;
      case 'all':
      default:
        return 0;
    }
  }

  buildTimeSeries(filteredEvents, timeRange, nowMs) {
    let bucketMs;
    let startMs;
    let count;

    if (timeRange === '5h') {
      bucketMs = 15 * 60 * 1000; // 20 buckets of 15 min
      count = 20;
      startMs = Math.floor(nowMs / bucketMs) * bucketMs - (count - 1) * bucketMs;
    } else if (timeRange === '24h') {
      bucketMs = 60 * 60 * 1000; // 24 hourly buckets
      count = 24;
      startMs = Math.floor(nowMs / bucketMs) * bucketMs - (count - 1) * bucketMs;
    } else if (timeRange === '7d') {
      bucketMs = 24 * 3600 * 1000; // 7 daily buckets
      count = 7;
      const d = new Date(nowMs);
      d.setHours(0, 0, 0, 0);
      startMs = d.getTime() - (count - 1) * bucketMs;
    } else if (timeRange === '30d') {
      bucketMs = 24 * 3600 * 1000; // 30 daily buckets
      count = 30;
      const d = new Date(nowMs);
      d.setHours(0, 0, 0, 0);
      startMs = d.getTime() - (count - 1) * bucketMs;
    } else {
      // 'all': daily buckets from earliest event (capped to 45 buckets max)
      const minTs = filteredEvents.reduce(
        (acc, e) => (e.tsMs < acc ? e.tsMs : acc),
        nowMs,
      );
      const spanDays = Math.max(1, Math.ceil((nowMs - minTs) / (24 * 3600 * 1000)) + 1);
      if (spanDays <= 45) {
        bucketMs = 24 * 3600 * 1000;
        count = Math.max(7, spanDays);
        const d = new Date(nowMs);
        d.setHours(0, 0, 0, 0);
        startMs = d.getTime() - (count - 1) * bucketMs;
      } else {
        count = 30;
        bucketMs = Math.ceil((nowMs - minTs) / count);
        startMs = minTs;
      }
    }

    const buckets = Array.from({ length: count }, (_, idx) => {
      const ts = startMs + idx * bucketMs;
      const dt = new Date(ts);
      const label =
        bucketMs < 24 * 3600 * 1000
          ? `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
          : `${dt.getMonth() + 1}/${dt.getDate()}`;
      return {
        tsMs: ts,
        label,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        calls: 0,
      };
    });

    for (const ev of filteredEvents) {
      const idx = Math.floor((ev.tsMs - startMs) / bucketMs);
      if (idx < 0 || idx >= buckets.length) continue;
      const b = buckets[idx];
      b.inputTokens += ev.inputTokens;
      b.cacheReadTokens += ev.cacheReadTokens;
      b.outputTokens += ev.outputTokens;
      b.totalTokens += ev.totalTokens;
      b.costUsd += ev.costUsd;
      b.calls += 1;
    }

    return buckets;
  }

  buildConversationDetail(conv, meta, config) {
    const modelLimit = getModelContextLimit(conv.currentContextModel, config);
    const contextPct = modelLimit > 0 ? (conv.currentContextTokens / modelLimit) * 100 : 0;

    let totalInput = 0;
    let totalCacheRead = 0;
    let totalOutput = 0;
    let totalCostUsd = 0;
    const perModel = new Map();

    for (const ev of conv.events) {
      const costUsd = estimateCostUsd(
        ev.model,
        ev.inputTokens,
        ev.cacheReadTokens,
        ev.outputTokens,
        config,
      );
      totalInput += ev.inputTokens;
      totalCacheRead += ev.cacheReadTokens;
      totalOutput += ev.outputTokens;
      totalCostUsd += costUsd;

      const m = ev.model || 'unknown';
      const entry = perModel.get(m) ?? {
        model: m,
        displayName: formatModelDisplayName(m),
        calls: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
      };
      entry.calls += 1;
      entry.inputTokens += ev.inputTokens;
      entry.cacheReadTokens += ev.cacheReadTokens;
      entry.outputTokens += ev.outputTokens;
      entry.totalTokens += ev.totalTokens;
      entry.costUsd += costUsd;
      perModel.set(m, entry);
    }

    // Downsample timeline only if extremely long (>240 points) while always preserving checkpoints & latest point
    let timeline = conv.events.map((ev, idx) => ({
      idx: idx + 1,
      stepIndex: ev.stepIndex,
      type: ev.type,
      tsMs: ev.tsMs,
      model: ev.model,
      modelDisplay: formatModelDisplayName(ev.model),
      inputTokens: ev.inputTokens,
      cacheReadTokens: ev.cacheReadTokens,
      outputTokens: ev.outputTokens,
      contextTokens: ev.contextTokens,
      contextLimit: getModelContextLimit(ev.model, config),
      toolCalls: ev.toolCalls.slice(0, 5),
    }));

    if (timeline.length > 240) {
      const stride = Math.ceil(timeline.length / 200);
      timeline = timeline.filter(
        (pt, i) =>
          i === 0 ||
          i === timeline.length - 1 ||
          pt.type === 'CHECKPOINT' ||
          i % stride === 0,
      );
    }

    const totalPrompt = totalInput + totalCacheRead;
    const cacheHitRate = totalPrompt > 0 ? (totalCacheRead / totalPrompt) * 100 : 0;

    return {
      id: conv.id,
      surface: conv.surface,
      title: meta?.title || meta?.summary || conv.firstPrompt || conv.id.slice(0, 8),
      runState: meta?.runState || (Date.now() - conv.lastActiveMs < 25_000 ? 'RUN_STATE_RUNNING' : 'RUN_STATE_IDLE'),
      createdAtMs: conv.createdAtMs,
      lastActiveMs: conv.lastActiveMs,
      userTurns: conv.userTurns,
      errorCount: conv.errorCount,
      primaryModel: conv.primaryModel,
      primaryModelDisplay: formatModelDisplayName(conv.primaryModel),
      currentContextModel: conv.currentContextModel,
      currentContextModelDisplay: formatModelDisplayName(conv.currentContextModel),
      currentContextTokens: conv.currentContextTokens,
      contextLimit: modelLimit,
      contextPct: Number(contextPct.toFixed(1)),
      peakContextTokens: conv.peakContextTokens,
      peakContextModelDisplay: formatModelDisplayName(conv.peakContextModel),
      compactionCount: conv.compactionCount,
      totalSavedByCompaction: conv.totalSavedByCompaction,
      compactions: conv.compactions,
      topSpikes: conv.topSpikes.map((s) => ({
        ...s,
        modelDisplay: formatModelDisplayName(s.model),
      })),
      totals: {
        calls: conv.events.length,
        inputTokens: totalInput,
        cacheReadTokens: totalCacheRead,
        outputTokens: totalOutput,
        totalTokens: totalInput + totalCacheRead + totalOutput,
        cacheHitRate: Number(cacheHitRate.toFixed(1)),
        costUsd: Number(totalCostUsd.toFixed(4)),
      },
      modelMix: Array.from(perModel.values()).sort((a, b) => b.totalTokens - a.totalTokens),
      timeline,
    };
  }

  async collectDashboard({ timeRange = '7d', conversationId = '', config }) {
    const nowMs = Date.now();
    const files = this.discoverTranscriptFiles();
    const metaById = await this.fetchConversationMetadata();

    const parsedList = [];
    for (const f of files) {
      try {
        parsedList.push(this.parseTranscript(f));
      } catch {
        // Skip unreadable files
      }
    }

    parsedList.sort((a, b) => b.lastActiveMs - a.lastActiveMs);

    const fiveHourCutoff = nowMs - 5 * 3600 * 1000;
    const sevenDayCutoff = nowMs - 7 * 24 * 3600 * 1000;
    const thirtyDayCutoff = nowMs - 30 * 24 * 3600 * 1000;
    const rangeCutoff = this.getTimeRangeCutoffMs(timeRange, nowMs);

    const window5h = {
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      calls: 0,
      oldestTsMs: null,
    };
    const window7d = {
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      calls: 0,
      oldestTsMs: null,
    };
    const window30d = {
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      calls: 0,
      oldestTsMs: null,
    };
    const rangeTotals = {
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      calls: 0,
      compactions: 0,
    };

    const rangeEvents = [];
    const modelBreakdownMap = new Map();
    const sessions = [];

    for (const conv of parsedList) {
      const meta = metaById.get(conv.id);
      let convAllInput = 0;
      let convAllCache = 0;
      let convAllOutput = 0;
      let convAllCost = 0;
      let convRangeTokens = 0;
      let convRangeCost = 0;
      let convCalls = 0;

      for (const ev of conv.events) {
        const costUsd = estimateCostUsd(
          ev.model,
          ev.inputTokens,
          ev.cacheReadTokens,
          ev.outputTokens,
          config,
        );
        convAllInput += ev.inputTokens;
        convAllCache += ev.cacheReadTokens;
        convAllOutput += ev.outputTokens;
        convAllCost += costUsd;
        convCalls += 1;

        if (ev.tsMs >= fiveHourCutoff) {
          window5h.inputTokens += ev.inputTokens;
          window5h.cacheReadTokens += ev.cacheReadTokens;
          window5h.outputTokens += ev.outputTokens;
          window5h.totalTokens += ev.totalTokens;
          window5h.costUsd += costUsd;
          window5h.calls += 1;
          if (window5h.oldestTsMs === null || ev.tsMs < window5h.oldestTsMs) {
            window5h.oldestTsMs = ev.tsMs;
          }
        }

        if (ev.tsMs >= sevenDayCutoff) {
          window7d.inputTokens += ev.inputTokens;
          window7d.cacheReadTokens += ev.cacheReadTokens;
          window7d.outputTokens += ev.outputTokens;
          window7d.totalTokens += ev.totalTokens;
          window7d.costUsd += costUsd;
          window7d.calls += 1;
          if (window7d.oldestTsMs === null || ev.tsMs < window7d.oldestTsMs) {
            window7d.oldestTsMs = ev.tsMs;
          }
        }

        if (ev.tsMs >= thirtyDayCutoff) {
          window30d.inputTokens += ev.inputTokens;
          window30d.cacheReadTokens += ev.cacheReadTokens;
          window30d.outputTokens += ev.outputTokens;
          window30d.totalTokens += ev.totalTokens;
          window30d.costUsd += costUsd;
          window30d.calls += 1;
          if (window30d.oldestTsMs === null || ev.tsMs < window30d.oldestTsMs) {
            window30d.oldestTsMs = ev.tsMs;
          }
        }

        if (ev.tsMs >= rangeCutoff) {
          rangeTotals.inputTokens += ev.inputTokens;
          rangeTotals.cacheReadTokens += ev.cacheReadTokens;
          rangeTotals.outputTokens += ev.outputTokens;
          rangeTotals.totalTokens += ev.totalTokens;
          rangeTotals.costUsd += costUsd;
          rangeTotals.calls += 1;
          if (ev.type === 'CHECKPOINT') rangeTotals.compactions += 1;

          convRangeTokens += ev.totalTokens;
          convRangeCost += costUsd;

          rangeEvents.push({
            tsMs: ev.tsMs,
            inputTokens: ev.inputTokens,
            cacheReadTokens: ev.cacheReadTokens,
            outputTokens: ev.outputTokens,
            totalTokens: ev.totalTokens,
            costUsd,
          });

          const m = ev.model || 'unknown';
          const bucket = modelBreakdownMap.get(m) ?? {
            model: m,
            familyKey: matchModelKey(m, config.pricing),
            displayName: formatModelDisplayName(m),
            calls: 0,
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            costUsd: 0,
          };
          bucket.calls += 1;
          bucket.inputTokens += ev.inputTokens;
          bucket.cacheReadTokens += ev.cacheReadTokens;
          bucket.outputTokens += ev.outputTokens;
          bucket.totalTokens += ev.totalTokens;
          bucket.costUsd += costUsd;
          modelBreakdownMap.set(m, bucket);
        }
      }

      const ctxLimit = getModelContextLimit(conv.currentContextModel, config);
      const ctxPct = ctxLimit > 0 ? (conv.currentContextTokens / ctxLimit) * 100 : 0;
      const totalPrompt = convAllInput + convAllCache;

      sessions.push({
        id: conv.id,
        surface: conv.surface,
        title: meta?.title || meta?.summary || conv.firstPrompt || conv.id.slice(0, 8),
        runState:
          meta?.runState ||
          (nowMs - conv.lastActiveMs < 25_000 ? 'RUN_STATE_RUNNING' : 'RUN_STATE_IDLE'),
        lastActiveMs: conv.lastActiveMs,
        createdAtMs: conv.createdAtMs,
        primaryModel: conv.primaryModel,
        primaryModelDisplay: formatModelDisplayName(conv.primaryModel),
        currentContextModelDisplay: formatModelDisplayName(conv.currentContextModel),
        currentContextTokens: conv.currentContextTokens,
        contextLimit: ctxLimit,
        contextPct: Number(ctxPct.toFixed(1)),
        peakContextTokens: conv.peakContextTokens,
        compactionCount: conv.compactionCount,
        calls: convCalls,
        inputTokens: convAllInput,
        cacheReadTokens: convAllCache,
        outputTokens: convAllOutput,
        totalTokens: convAllInput + convAllCache + convAllOutput,
        cacheHitRate: totalPrompt > 0 ? Number(((convAllCache / totalPrompt) * 100).toFixed(1)) : 0,
        costUsd: Number(convAllCost.toFixed(4)),
        rangeTokens: convRangeTokens,
        rangeCostUsd: Number(convRangeCost.toFixed(4)),
      });
    }

    const promptTotal = rangeTotals.inputTokens + rangeTotals.cacheReadTokens;
    const rangeCacheHitRate =
      promptTotal > 0 ? Number(((rangeTotals.cacheReadTokens / promptTotal) * 100).toFixed(1)) : 0;

    const modelBreakdown = Array.from(modelBreakdownMap.values())
      .map((m) => {
        const pTotal = m.inputTokens + m.cacheReadTokens;
        return {
          ...m,
          cacheHitRate: pTotal > 0 ? Number(((m.cacheReadTokens / pTotal) * 100).toFixed(1)) : 0,
          costUsd: Number(m.costUsd.toFixed(4)),
        };
      })
      .sort((a, b) => b.totalTokens - a.totalTokens);

    // Pick active conversation for detailed context monitor
    const preferredId =
      conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || parsedList[0]?.id || '';
    const activeConv =
      parsedList.find((c) => c.id === preferredId) || parsedList[0] || null;

    const activeConversation = activeConv
      ? this.buildConversationDetail(activeConv, metaById.get(activeConv.id), config)
      : null;

    const timeSeries = this.buildTimeSeries(rangeEvents, timeRange, nowMs);

    const fiveHourPct =
      config.budgets.fiveHourTokens > 0
        ? (window5h.totalTokens / config.budgets.fiveHourTokens) * 100
        : 0;
    const sevenDayPct =
      config.budgets.sevenDayTokens > 0
        ? (window7d.totalTokens / config.budgets.sevenDayTokens) * 100
        : 0;
    const weeklyUsdPct =
      config.budgets.weeklyUsd > 0 ? (window7d.costUsd / config.budgets.weeklyUsd) * 100 : 0;
    const monthlyUsdBudget = config.budgets.monthlyUsd ?? config.plan?.monthlyUsd ?? 200;
    const monthlyUsdPct =
      monthlyUsdBudget > 0 ? (window30d.costUsd / monthlyUsdBudget) * 100 : 0;

    const next5hRollOffMs =
      window5h.oldestTsMs !== null ? Math.max(0, window5h.oldestTsMs + 5 * 3600 * 1000 - nowMs) : null;

    return {
      generatedAtMs: nowMs,
      timeRange,
      totalSessions: sessions.length,
      quotaWindows: {
        fiveHour: {
          ...window5h,
          costUsd: Number(window5h.costUsd.toFixed(4)),
          budgetTokens: config.budgets.fiveHourTokens,
          pct: Number(fiveHourPct.toFixed(1)),
          nextRollOffMs: next5hRollOffMs,
        },
        sevenDay: {
          ...window7d,
          costUsd: Number(window7d.costUsd.toFixed(4)),
          budgetTokens: config.budgets.sevenDayTokens,
          pct: Number(sevenDayPct.toFixed(1)),
          weeklyUsdBudget: config.budgets.weeklyUsd,
          weeklyUsdPct: Number(weeklyUsdPct.toFixed(1)),
        },
        monthly: {
          ...window30d,
          costUsd: Number(window30d.costUsd.toFixed(4)),
          planName: config.plan?.name || 'Google AI Ultra',
          monthlyUsdBudget,
          monthlyUsdPct: Number(monthlyUsdPct.toFixed(1)),
        },
      },
      summary: {
        ...rangeTotals,
        costUsd: Number(rangeTotals.costUsd.toFixed(4)),
        cacheHitRate: rangeCacheHitRate,
      },
      timeSeries,
      modelBreakdown,
      sessions: sessions.slice(0, 60),
      activeConversation,
      config,
    };
  }

  async getConversationDetail(conversationId, config) {
    const files = this.discoverTranscriptFiles();
    const target = files.find((f) => f.id === conversationId) || null;
    if (!target) return null;
    const metaById = await this.fetchConversationMetadata();
    const parsed = this.parseTranscript(target);
    return this.buildConversationDetail(parsed, metaById.get(parsed.id), config);
  }
}
