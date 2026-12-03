import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Antigravity Usage Monitor', version: '1.0.0' }, {});

const state = {
  data: null,
  tab: 'overview', // 'overview' | 'context' | 'sessions' | 'settings'
  timeRange: '7d',
  selectedConversationId: '',
  searchQuery: '',
  sortBy: 'lastActive', // 'lastActive' | 'totalTokens' | 'contextPct' | 'costUsd'
  loading: false,
  saving: false,
  toast: '',
  toastTimer: null,
  refreshTimer: null,
  autoRefreshSec: 15,
  canMessage: false,
  error: '',
};

const rootEl = document.getElementById('app');

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)}B`;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
}

function fmtExact(n) {
  return Math.round(Number(n) || 0).toLocaleString('en-US');
}

function fmtUsd(n) {
  const v = Number(n) || 0;
  if (v === 0) return '$0.00';
  if (v < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(2)}`;
}

function fmtDurationMs(ms) {
  if (ms === null || ms === undefined) return '—';
  const totalMin = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function fmtRelativeTime(ms) {
  if (!ms) return '—';
  const diff = Math.max(0, Date.now() - ms);
  if (diff < 60_000) return '刚刚';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function fmtClock(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function toneForPct(pct, warn = 70, crit = 85) {
  if (pct >= crit) return 'danger';
  if (pct >= warn) return 'warn';
  return 'ok';
}

function showToast(msg) {
  state.toast = msg;
  if (state.toastTimer) clearTimeout(state.toastTimer);
  render();
  state.toastTimer = setTimeout(() => {
    state.toast = '';
    render();
  }, 2600);
}

function scheduleAutoRefresh() {
  if (state.refreshTimer) {
    clearInterval(state.refreshTimer);
    state.refreshTimer = null;
  }
  const sec = Number(state.autoRefreshSec) || 0;
  if (sec > 0) {
    state.refreshTimer = setInterval(() => {
      if (!state.loading && state.tab !== 'settings') {
        refreshData({ silent: true });
      }
    }, sec * 1000);
  }
}

async function refreshData({ silent = false } = {}) {
  if (state.loading) return;
  state.loading = true;
  state.error = '';
  if (!silent) render();
  try {
    const res = await app.callServerTool({
      name: 'app_get_dashboard_data',
      arguments: {
        timeRange: state.timeRange,
        conversationId: state.selectedConversationId || undefined,
      },
    });
    const next = res?.structuredContent;
    if (next) {
      applyDashboardData(next);
    }
  } catch (err) {
    state.error = err?.message || '刷新数据失败';
  } finally {
    state.loading = false;
    render();
  }
}

async function selectConversation(conversationId, switchTab = false) {
  state.selectedConversationId = conversationId;
  if (switchTab) state.tab = 'context';
  state.loading = true;
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_get_conversation_detail',
      arguments: { conversationId },
    });
    if (res?.structuredContent?.activeConversation && state.data) {
      state.data.activeConversation = res.structuredContent.activeConversation;
    }
  } catch (err) {
    showToast(`加载会话详情失败: ${err?.message || err}`);
  } finally {
    state.loading = false;
    render();
  }
}

function applyDashboardData(payload) {
  state.data = payload;
  if (payload.timeRange) state.timeRange = payload.timeRange;
  if (payload.activeConversation?.id && !state.selectedConversationId) {
    state.selectedConversationId = payload.activeConversation.id;
  }
  const cfgSec = payload.config?.refreshIntervalSec;
  if (typeof cfgSec === 'number' && cfgSec !== state.autoRefreshSec) {
    state.autoRefreshSec = cfgSec;
    scheduleAutoRefresh();
  }
}

/* ---------------- Charts (Pure inline SVG) ---------------- */

function renderUsageBarChart(series) {
  if (!series || series.length === 0) {
    return '<div class="empty">所选时间范围内暂无调用记录</div>';
  }
  const maxTotal = Math.max(1, ...series.map((b) => b.totalTokens));
  const W = 680;
  const H = 185;
  const padL = 44;
  const padR = 12;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const step = plotW / series.length;
  const barW = Math.max(4, Math.min(26, step * 0.68));

  const yTicks = [0, 0.5, 1];
  const gridLines = yTicks
    .map((f) => {
      const y = padT + plotH * (1 - f);
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"
              stroke="var(--border-subtle)" stroke-dasharray="${f === 0 ? '' : '3 3'}" />
        <text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end"
              fill="var(--text-muted)" font-size="10">${esc(fmtTokens(maxTotal * f))}</text>
      `;
    })
    .join('');

  const labelEvery = Math.max(1, Math.ceil(series.length / 7));

  const bars = series
    .map((b, i) => {
      const x = padL + i * step + (step - barW) / 2;
      const hIn = (b.inputTokens / maxTotal) * plotH;
      const hCache = (b.cacheReadTokens / maxTotal) * plotH;
      const hOut = (b.outputTokens / maxTotal) * plotH;
      const yOut = padT + plotH - hOut;
      const yCache = yOut - hCache;
      const yIn = yCache - hIn;
      const showLabel = i % labelEvery === 0 || i === series.length - 1;
      return `
        <g class="usage-bar-group" data-chart="usage" data-idx="${i}">
          <rect x="${(padL + i * step).toFixed(1)}" y="${padT}" width="${step.toFixed(1)}" height="${plotH}"
                fill="transparent" style="cursor:pointer" />
          ${hOut > 0.4 ? `<rect x="${x.toFixed(1)}" y="${yOut.toFixed(1)}" width="${barW.toFixed(1)}" height="${hOut.toFixed(1)}" fill="var(--c-output)" rx="1.5" />` : ''}
          ${hCache > 0.4 ? `<rect x="${x.toFixed(1)}" y="${yCache.toFixed(1)}" width="${barW.toFixed(1)}" height="${hCache.toFixed(1)}" fill="var(--c-cache)" rx="1.5" />` : ''}
          ${hIn > 0.4 ? `<rect x="${x.toFixed(1)}" y="${yIn.toFixed(1)}" width="${barW.toFixed(1)}" height="${hIn.toFixed(1)}" fill="var(--c-input)" rx="1.5" />` : ''}
          ${showLabel ? `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 7}" text-anchor="middle" fill="var(--text-muted)" font-size="10">${esc(b.label)}</text>` : ''}
        </g>
      `;
    })
    .join('');

  return `
    <div class="chart-wrap" id="usage-chart-wrap">
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
        ${gridLines}
        ${bars}
      </svg>
      <div class="chart-tooltip" id="usage-tooltip"></div>
    </div>
    <div class="legend">
      <span class="legend-item"><span class="dot" style="background:var(--c-input)"></span>Uncached Input</span>
      <span class="legend-item"><span class="dot" style="background:var(--c-cache)"></span>Cache Read</span>
      <span class="legend-item"><span class="dot" style="background:var(--c-output)"></span>Output</span>
    </div>
  `;
}

function renderContextTimelineChart(conv, budgets) {
  const tl = conv?.timeline || [];
  if (tl.length === 0) {
    return '<div class="empty">该会话暂无上下文步骤记录</div>';
  }
  const limit = conv.contextLimit || 524_288;
  const maxPoint = Math.max(...tl.map((p) => p.contextTokens), 1);
  // Show headroom nicely: scale up to at least maxPoint * 1.15, or limit if close
  const yMax = maxPoint > limit * 0.65 ? Math.max(limit * 1.05, maxPoint * 1.08) : Math.max(maxPoint * 1.25, limit * 0.25);

  const W = 700;
  const H = 220;
  const padL = 48;
  const padR = 14;
  const padT = 18;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xAt = (i) =>
    tl.length === 1 ? padL + plotW / 2 : padL + (i / (tl.length - 1)) * plotW;
  const yAt = (val) => padT + plotH * (1 - Math.min(val, yMax) / yMax);

  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const grid = yTicks
    .map((f) => {
      const v = yMax * f;
      const y = padT + plotH * (1 - f);
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"
              stroke="var(--border-subtle)" stroke-dasharray="${f === 0 ? '' : '3 3'}" />
        <text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end"
              fill="var(--text-muted)" font-size="10">${esc(fmtTokens(v))}</text>
      `;
    })
    .join('');

  // Threshold reference lines if visible inside yMax
  const refLines = [];
  const warnVal = limit * ((budgets?.contextWarnPct ?? 70) / 100);
  const critVal = limit * ((budgets?.contextCriticalPct ?? 85) / 100);
  if (warnVal <= yMax) {
    const y = yAt(warnVal);
    refLines.push(`
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"
            stroke="var(--accent-warn)" stroke-width="1" stroke-dasharray="4 4" opacity="0.7" />
      <text x="${W - padR - 2}" y="${(y - 3).toFixed(1)}" text-anchor="end"
            fill="var(--accent-warn)" font-size="9.5">预警 ${budgets.contextWarnPct}% (${fmtTokens(warnVal)})</text>
    `);
  }
  if (critVal <= yMax) {
    const y = yAt(critVal);
    refLines.push(`
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"
            stroke="var(--accent-danger)" stroke-width="1" stroke-dasharray="4 4" opacity="0.8" />
      <text x="${W - padR - 2}" y="${(y - 3).toFixed(1)}" text-anchor="end"
            fill="var(--accent-danger)" font-size="9.5">临界 ${budgets.contextCriticalPct}% (${fmtTokens(critVal)})</text>
    `);
  }
  if (limit <= yMax) {
    const y = yAt(limit);
    refLines.push(`
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"
            stroke="var(--text-muted)" stroke-width="1.2" stroke-dasharray="2 2" />
      <text x="${W - padR - 2}" y="${(y - 3).toFixed(1)}" text-anchor="end"
            fill="var(--text-sub)" font-size="9.5">上限 ${fmtTokens(limit)}</text>
    `);
  }

  // Area & line paths (total context + cached portion)
  const totalPts = tl.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.contextTokens).toFixed(1)}`);
  const cachePts = tl.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.cacheReadTokens).toFixed(1)}`);
  const baseLineY = (padT + plotH).toFixed(1);

  const totalArea =
    tl.length > 1
      ? `M ${xAt(0).toFixed(1)},${baseLineY} L ${totalPts.join(' L ')} L ${xAt(tl.length - 1).toFixed(1)},${baseLineY} Z`
      : '';
  const cacheArea =
    tl.length > 1
      ? `M ${xAt(0).toFixed(1)},${baseLineY} L ${cachePts.join(' L ')} L ${xAt(tl.length - 1).toFixed(1)},${baseLineY} Z`
      : '';

  const checkpoints = tl
    .map((p, i) => {
      if (p.type !== 'CHECKPOINT') return '';
      const x = xAt(i).toFixed(1);
      return `
        <line x1="${x}" y1="${padT}" x2="${x}" y2="${padT + plotH}"
              stroke="var(--c-cost)" stroke-width="1.4" stroke-dasharray="3 3" />
        <rect x="${Number(x) - 24}" y="${padT - 13}" width="48" height="14" rx="4" fill="var(--c-cost)" />
        <text x="${x}" y="${padT - 3}" text-anchor="middle" fill="#fff" font-size="9" font-weight="600">COMPACT</text>
      `;
    })
    .join('');

  const stepW = tl.length > 1 ? plotW / (tl.length - 1) : plotW;
  const hitTargets = tl
    .map((p, i) => {
      const cx = xAt(i);
      const cy = yAt(p.contextTokens);
      const xStart = i === 0 ? padL : cx - stepW / 2;
      const w = i === 0 || i === tl.length - 1 ? stepW / 2 : stepW;
      return `
        <g data-chart="context" data-idx="${i}">
          <rect x="${xStart.toFixed(1)}" y="${padT}" width="${Math.max(4, w).toFixed(1)}" height="${plotH}"
                fill="transparent" style="cursor:crosshair" />
          <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${p.type === 'CHECKPOINT' ? 4 : tl.length > 80 ? 2 : 3}"
                  fill="${p.type === 'CHECKPOINT' ? 'var(--c-cost)' : 'var(--c-input)'}" />
        </g>
      `;
    })
    .join('');

  const xLabelIdx =
    tl.length <= 6
      ? tl.map((_, i) => i)
      : [0, Math.floor(tl.length * 0.25), Math.floor(tl.length * 0.5), Math.floor(tl.length * 0.75), tl.length - 1];
  const xLabels = [...new Set(xLabelIdx)]
    .map(
      (i) =>
        `<text x="${xAt(i).toFixed(1)}" y="${H - 7}" text-anchor="middle" fill="var(--text-muted)" font-size="10">#${tl[i].stepIndex}</text>`,
    )
    .join('');

  return `
    <div class="chart-wrap" id="context-chart-wrap">
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
        ${grid}
        ${refLines.join('')}
        ${totalArea ? `<path d="${totalArea}" fill="var(--c-input)" opacity="0.16" />` : ''}
        ${cacheArea ? `<path d="${cacheArea}" fill="var(--c-cache)" opacity="0.22" />` : ''}
        ${tl.length > 1 ? `<polyline points="${totalPts.join(' ')}" fill="none" stroke="var(--c-input)" stroke-width="2" stroke-linejoin="round" />` : ''}
        ${tl.length > 1 ? `<polyline points="${cachePts.join(' ')}" fill="none" stroke="var(--c-cache)" stroke-width="1.5" stroke-dasharray="3 2" />` : ''}
        ${checkpoints}
        ${hitTargets}
        ${xLabels}
      </svg>
      <div class="chart-tooltip" id="context-tooltip"></div>
    </div>
    <div class="legend">
      <span class="legend-item"><span class="dot" style="background:var(--c-input)"></span>总上下文占用 (Input + Cache)</span>
      <span class="legend-item"><span class="dot" style="background:var(--c-cache)"></span>其中缓存命中 (Cache Read)</span>
      <span class="legend-item"><span class="dot" style="background:var(--c-cost)"></span>Checkpoint / Compact 压缩点</span>
    </div>
  `;
}

/* ---------------- Views ---------------- */

function renderOverview(data) {
  const { quotaWindows, summary, modelBreakdown, activeConversation, config } = data;
  const budgets = config.budgets;
  const q5 = quotaWindows.fiveHour;
  const q7 = quotaWindows.sevenDay;
  const q30 = quotaWindows.monthly || {
    planName: config.plan?.name || 'Google AI Ultra',
    costUsd: q7.costUsd,
    monthlyUsdBudget: budgets.monthlyUsd ?? 200,
    monthlyUsdPct: 0,
  };
  const t5 = toneForPct(q5.pct, budgets.contextWarnPct, budgets.contextCriticalPct);
  const t7 = toneForPct(q7.pct, budgets.contextWarnPct, budgets.contextCriticalPct);
  const tMonth = toneForPct(q30.monthlyUsdPct, budgets.contextWarnPct, budgets.contextCriticalPct);

  const activeHtml = activeConversation
    ? (() => {
        const ctxTone = toneForPct(
          activeConversation.contextPct,
          budgets.contextWarnPct,
          budgets.contextCriticalPct,
        );
        const latest =
          activeConversation.timeline[activeConversation.timeline.length - 1] || null;
        const cacheRatio =
          activeConversation.currentContextTokens > 0 && latest
            ? Math.min(100, (latest.cacheReadTokens / activeConversation.contextLimit) * 100)
            : 0;
        const freshRatio = Math.max(0, Math.min(100 - cacheRatio, activeConversation.contextPct - cacheRatio));
        return `
          <div class="card">
            <div class="card-head">
              <div class="card-title">
                当前上下文窗口
                <span class="badge ${activeConversation.runState === 'RUN_STATE_RUNNING' ? 'running' : ''}">
                  ${activeConversation.runState === 'RUN_STATE_RUNNING' ? '运行中' : '空闲'}
                </span>
                <span class="badge">${esc(activeConversation.currentContextModelDisplay)}</span>
              </div>
              <div style="display:flex;gap:6px;align-items:center;">
                <button class="btn small" data-action="go-context">上下文趋势 →</button>
              </div>
            </div>
            <div class="picker-row">
              <select class="select" data-action="pick-session" aria-label="切换会话">
                ${data.sessions
                  .map(
                    (s) =>
                      `<option value="${esc(s.id)}" ${s.id === activeConversation.id ? 'selected' : ''}>${esc(s.title)} (${s.contextPct}% · ${esc(s.currentContextModelDisplay)})</option>`,
                  )
                  .join('')}
              </select>
            </div>
            <div class="row-between">
              <div>
                <span class="kpi-val text-${ctxTone}">${activeConversation.contextPct}%</span>
                <span class="card-sub num" style="margin-left:8px;">
                  ${fmtTokens(activeConversation.currentContextTokens)} / ${fmtTokens(activeConversation.contextLimit)} tokens
                </span>
              </div>
              <div class="card-sub num">
                峰值 ${fmtTokens(activeConversation.peakContextTokens)} · 压缩 ${activeConversation.compactionCount} 次
              </div>
            </div>
            <div class="bar-track" title="深蓝/紫为缓存读取，天蓝为新增输入">
              <div class="bar-seg" style="width:${cacheRatio.toFixed(1)}%;background:var(--c-cache);"></div>
              <div class="bar-seg" style="width:${freshRatio.toFixed(1)}%;background:${ctxTone === 'danger' ? 'var(--accent-danger)' : ctxTone === 'warn' ? 'var(--accent-warn)' : 'var(--c-input)'};"></div>
            </div>
            <div class="row-between card-sub">
              <span>本会话累计：${fmtTokens(activeConversation.totals.totalTokens)} tokens（缓存命中率 ${activeConversation.totals.cacheHitRate}%）</span>
              <span>本地估算：${fmtUsd(activeConversation.totals.costUsd)}</span>
            </div>
          </div>
        `;
      })()
    : '<div class="card"><div class="empty">暂未检测到本地 Antigravity 会话日志</div></div>';

  const maxModelTok = Math.max(1, ...modelBreakdown.map((m) => m.totalTokens));

  return `
    ${activeHtml}

    <div class="grid-3">
      <div class="card">
        <div class="card-head">
          <div class="card-title">5 小时滑动窗口</div>
          <span class="badge ${t5 === 'ok' ? '' : t5}">${q5.pct}%</span>
        </div>
        <div class="kpi-val num">${fmtTokens(q5.totalTokens)} <span class="card-sub">/ ${fmtTokens(q5.budgetTokens)}</span></div>
        <div class="bar-track"><div class="bar-fill tone-${t5}" style="width:${Math.min(100, q5.pct)}%"></div></div>
        <div class="row-between card-sub num">
          <span>${q5.calls} 次调用 · 约 ${fmtUsd(q5.costUsd)}</span>
          <span>${q5.nextRollOffMs !== null ? `最早释放 ${fmtDurationMs(q5.nextRollOffMs)}` : '窗口为空'}</span>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div class="card-title">7 天周滑动窗口</div>
          <span class="badge ${t7 === 'ok' ? '' : t7}">${q7.pct}%</span>
        </div>
        <div class="kpi-val num">${fmtTokens(q7.totalTokens)} <span class="card-sub">/ ${fmtTokens(q7.budgetTokens)}</span></div>
        <div class="bar-track"><div class="bar-fill tone-${t7}" style="width:${Math.min(100, q7.pct)}%"></div></div>
        <div class="row-between card-sub num">
          <span>${q7.calls} 次调用</span>
          <span>输入 ${fmtTokens(q7.inputTokens)} · 输出 ${fmtTokens(q7.outputTokens)}</span>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div class="card-title">${esc(q30.planName)}（近 30 天估算）</div>
          <span class="badge ${tMonth === 'ok' ? '' : tMonth}">${q30.monthlyUsdPct}%</span>
        </div>
        <div class="kpi-val num">${fmtUsd(q30.costUsd)} <span class="card-sub">/ ${fmtUsd(q30.monthlyUsdBudget)}</span></div>
        <div class="bar-track"><div class="bar-fill tone-${tMonth}" style="width:${Math.min(100, q30.monthlyUsdPct)}%"></div></div>
        <div class="row-between card-sub num">
          <span>近 7 天 ${fmtUsd(q7.costUsd)} / ${fmtUsd(q7.weeklyUsdBudget)}</span>
          <button class="btn small" data-action="go-settings">调整预算</button>
        </div>
      </div>
    </div>

    <div class="notice">
      <span>
        <strong>说明：</strong>Token 与上下文数据来自本地会话日志（精确值）；额度进度条基于你的自定义 5h / 7 天本地预算。官方 Google AI Pro/Ultra 实时剩余额度与 AI Credits 请在 Antigravity <strong>Settings</strong> 中查看。
      </span>
    </div>

    <div class="card">
      <div class="card-head">
        <div class="card-title">Token 消耗统计（范围：${esc(timeRangeLabel(data.timeRange))}）</div>
        <span class="card-sub num">${summary.calls} 次模型调用 · ${summary.compactions} 次压缩</span>
      </div>
      <div class="kpi-grid">
        <div class="kpi-box">
          <div class="kpi-label">总计 Tokens</div>
          <div class="kpi-val">${fmtTokens(summary.totalTokens)}</div>
          <div class="kpi-foot">${fmtExact(summary.totalTokens)}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label"><span class="dot" style="background:var(--c-input)"></span>Uncached Input</div>
          <div class="kpi-val">${fmtTokens(summary.inputTokens)}</div>
          <div class="kpi-foot">新增提示词输入</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label"><span class="dot" style="background:var(--c-cache)"></span>Cache Read</div>
          <div class="kpi-val">${fmtTokens(summary.cacheReadTokens)}</div>
          <div class="kpi-foot">缓存命中率 ${summary.cacheHitRate}%</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label"><span class="dot" style="background:var(--c-output)"></span>Output</div>
          <div class="kpi-val">${fmtTokens(summary.outputTokens)}</div>
          <div class="kpi-foot">含推理与回复输出</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label"><span class="dot" style="background:var(--c-cost)"></span>本地估算费用</div>
          <div class="kpi-val">${fmtUsd(summary.costUsd)}</div>
          <div class="kpi-foot">非官方账单</div>
        </div>
      </div>
      ${renderUsageBarChart(data.timeSeries)}
    </div>

    <div class="card">
      <div class="card-head">
        <div class="card-title">模型消耗分布</div>
        <span class="card-sub">${modelBreakdown.length} 个模型</span>
      </div>
      ${
        modelBreakdown.length === 0
          ? '<div class="empty">当前时间范围内暂无模型调用</div>'
          : `
            <div class="table-wrap">
              <table class="tbl">
                <thead>
                  <tr>
                    <th>模型</th>
                    <th class="right">调用</th>
                    <th class="right">Input</th>
                    <th class="right">Cache Read</th>
                    <th class="right">命中率</th>
                    <th class="right">Output</th>
                    <th class="right">估算费用</th>
                  </tr>
                </thead>
                <tbody>
                  ${modelBreakdown
                    .map((m) => {
                      const share = Math.max(3, (m.totalTokens / maxModelTok) * 100);
                      return `
                        <tr>
                          <td>
                            <div style="font-weight:550;">${esc(m.displayName)}</div>
                            <div class="bar-track thin" style="margin-top:4px;max-width:160px;">
                              <div class="bar-fill tone-info" style="width:${share.toFixed(1)}%"></div>
                            </div>
                          </td>
                          <td class="right num">${m.calls}</td>
                          <td class="right num">${fmtTokens(m.inputTokens)}</td>
                          <td class="right num">${fmtTokens(m.cacheReadTokens)}</td>
                          <td class="right num">${m.cacheHitRate}%</td>
                          <td class="right num">${fmtTokens(m.outputTokens)}</td>
                          <td class="right num">${fmtUsd(m.costUsd)}</td>
                        </tr>
                      `;
                    })
                    .join('')}
                </tbody>
              </table>
            </div>
          `
      }
    </div>
  `;
}

function renderContextView(data) {
  const conv = data.activeConversation;
  const budgets = data.config.budgets;
  if (!conv) {
    return '<div class="card"><div class="empty">暂无可分析的会话</div></div>';
  }
  const tone = toneForPct(conv.contextPct, budgets.contextWarnPct, budgets.contextCriticalPct);

  return `
    <div class="card">
      <div class="card-head">
        <div class="card-title">选择分析会话</div>
        <div style="display:flex;gap:6px;align-items:center;">
          ${
            state.canMessage && conv.contextPct >= budgets.contextWarnPct
              ? `<button class="btn small" data-action="send-compact">建议 /compact</button>`
              : ''
          }
          <span class="badge">${esc(conv.surface.toUpperCase())}</span>
        </div>
      </div>
      <div class="picker-row">
        <select class="select" data-action="pick-session">
          ${data.sessions
            .map(
              (s) =>
                `<option value="${esc(s.id)}" ${s.id === conv.id ? 'selected' : ''}>${esc(s.title)} — ${s.contextPct}% (${fmtTokens(s.currentContextTokens)} / ${fmtTokens(s.contextLimit)})</option>`,
            )
            .join('')}
        </select>
      </div>
      <div class="kpi-grid">
        <div class="kpi-box">
          <div class="kpi-label">当前上下文占用</div>
          <div class="kpi-val text-${tone}">${conv.contextPct}%</div>
          <div class="kpi-foot">${fmtTokens(conv.currentContextTokens)} / ${fmtTokens(conv.contextLimit)}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">会话历史峰值</div>
          <div class="kpi-val">${fmtTokens(conv.peakContextTokens)}</div>
          <div class="kpi-foot">${esc(conv.peakContextModelDisplay)}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">缓存命中率</div>
          <div class="kpi-val">${conv.totals.cacheHitRate}%</div>
          <div class="kpi-foot">共 ${conv.totals.calls} 步</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">压缩次数 (/compact)</div>
          <div class="kpi-val">${conv.compactionCount}</div>
          <div class="kpi-foot">累计释放 ${fmtTokens(conv.totalSavedByCompaction)}</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <div class="card-title">上下文窗口增长曲线</div>
        <span class="card-sub">悬停查看每步明细 · 当前模型 ${esc(conv.currentContextModelDisplay)}</span>
      </div>
      ${renderContextTimelineChart(conv, budgets)}
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-head">
          <div class="card-title">上下文激增 Top 步骤</div>
          <span class="card-sub">定位撑大上下文的工具调用</span>
        </div>
        ${
          conv.topSpikes.length === 0
            ? '<div class="empty">暂无明显增长记录</div>'
            : `
              <div class="table-wrap">
                <table class="tbl">
                  <thead>
                    <tr>
                      <th>步骤</th>
                      <th class="right">单步增量</th>
                      <th class="right">增长后</th>
                      <th>前序工具</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${conv.topSpikes
                      .slice(0, 8)
                      .map(
                        (s) => `
                          <tr>
                            <td class="mono">#${s.stepIndex}</td>
                            <td class="right num text-warn">+${fmtTokens(s.delta)}</td>
                            <td class="right num">${fmtTokens(s.newContext)}</td>
                            <td>
                              <div class="tool-pills">
                                ${
                                  s.triggerTools.length > 0
                                    ? s.triggerTools.map((t) => `<span class="tool-pill">${esc(t)}</span>`).join('')
                                    : '<span class="card-sub">用户输入/推理</span>'
                                }
                              </div>
                            </td>
                          </tr>
                        `,
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>
            `
        }
      </div>

      <div class="card">
        <div class="card-head">
          <div class="card-title">Checkpoint 压缩记录 & 模型构成</div>
          <span class="card-sub">${conv.modelMix.length} 个模型参与</span>
        </div>
        ${
          conv.compactions.length > 0
            ? `
              <div class="table-wrap">
                <table class="tbl">
                  <thead>
                    <tr>
                      <th>步骤</th>
                      <th class="right">压缩前</th>
                      <th class="right">压缩后</th>
                      <th class="right">释放</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${conv.compactions
                      .map(
                        (c) => `
                          <tr>
                            <td class="mono">#${c.stepIndex}</td>
                            <td class="right num">${fmtTokens(c.beforeContext)}</td>
                            <td class="right num">${c.afterContext !== null ? fmtTokens(c.afterContext) : '—'}</td>
                            <td class="right num text-ok">${c.savedTokens > 0 ? `-${fmtTokens(c.savedTokens)}` : '—'}</td>
                          </tr>
                        `,
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>
            `
            : '<div class="card-sub">本会话尚未触发过 Checkpoint 压缩。</div>'
        }
        <div class="table-wrap" style="margin-top:6px;">
          <table class="tbl">
            <thead>
              <tr>
                <th>会话内模型</th>
                <th class="right">步数</th>
                <th class="right">总 Tokens</th>
                <th class="right">估算</th>
              </tr>
            </thead>
            <tbody>
              ${conv.modelMix
                .map(
                  (m) => `
                    <tr>
                      <td>${esc(m.displayName)}</td>
                      <td class="right num">${m.calls}</td>
                      <td class="right num">${fmtTokens(m.totalTokens)}</td>
                      <td class="right num">${fmtUsd(m.costUsd)}</td>
                    </tr>
                  `,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function renderSessionsView(data) {
  const budgets = data.config.budgets;
  const q = state.searchQuery.trim().toLowerCase();
  let list = [...data.sessions];
  if (q) {
    list = list.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        s.primaryModelDisplay.toLowerCase().includes(q),
    );
  }
  list.sort((a, b) => {
    if (state.sortBy === 'totalTokens') return b.totalTokens - a.totalTokens;
    if (state.sortBy === 'contextPct') return b.contextPct - a.contextPct;
    if (state.sortBy === 'costUsd') return b.costUsd - a.costUsd;
    return b.lastActiveMs - a.lastActiveMs;
  });

  return `
    <div class="card">
      <div class="card-head">
        <div class="card-title">本地会话列表（共 ${data.totalSessions} 个）</div>
        <div class="controls">
          <input class="input" type="search" placeholder="搜索标题 / 模型 / ID…" value="${esc(state.searchQuery)}" data-action="search-sessions" />
          <select class="select" data-action="sort-sessions">
            <option value="lastActive" ${state.sortBy === 'lastActive' ? 'selected' : ''}>最近活跃</option>
            <option value="totalTokens" ${state.sortBy === 'totalTokens' ? 'selected' : ''}>总 Token 最多</option>
            <option value="contextPct" ${state.sortBy === 'contextPct' ? 'selected' : ''}>上下文占比最高</option>
            <option value="costUsd" ${state.sortBy === 'costUsd' ? 'selected' : ''}>估算费用最高</option>
          </select>
        </div>
      </div>
      ${
        list.length === 0
          ? '<div class="empty">没有匹配的会话</div>'
          : `
            <div class="table-wrap">
              <table class="tbl">
                <thead>
                  <tr>
                    <th>会话</th>
                    <th>模型</th>
                    <th>当前上下文</th>
                    <th class="right">总 Tokens</th>
                    <th class="right">缓存率</th>
                    <th class="right">估算</th>
                    <th class="right">最近活跃</th>
                  </tr>
                </thead>
                <tbody>
                  ${list
                    .map((s) => {
                      const tone = toneForPct(s.contextPct, budgets.contextWarnPct, budgets.contextCriticalPct);
                      return `
                        <tr class="clickable" data-action="open-session" data-id="${esc(s.id)}">
                          <td>
                            <div class="truncate" style="font-weight:550;" title="${esc(s.title)}">
                              ${s.runState === 'RUN_STATE_RUNNING' ? '<span class="dot" style="background:var(--accent-ok);margin-right:5px;"></span>' : ''}${esc(s.title)}
                            </div>
                            <div class="card-sub mono" style="font-size:10.5px;">${esc(s.id.slice(0, 8))} · ${s.calls} 步${s.compactionCount ? ` · 压缩 ${s.compactionCount} 次` : ''}</div>
                          </td>
                          <td><span class="badge">${esc(s.currentContextModelDisplay)}</span></td>
                          <td style="min-width:110px;">
                            <div class="row-between num" style="font-size:11px;margin-bottom:3px;">
                              <span class="text-${tone}" style="font-weight:600;">${s.contextPct}%</span>
                              <span class="card-sub">${fmtTokens(s.currentContextTokens)}</span>
                            </div>
                            <div class="bar-track thin"><div class="bar-fill tone-${tone}" style="width:${Math.min(100, s.contextPct)}%"></div></div>
                          </td>
                          <td class="right num">${fmtTokens(s.totalTokens)}</td>
                          <td class="right num">${s.cacheHitRate}%</td>
                          <td class="right num">${fmtUsd(s.costUsd)}</td>
                          <td class="right card-sub">${esc(fmtRelativeTime(s.lastActiveMs))}</td>
                        </tr>
                      `;
                    })
                    .join('')}
                </tbody>
              </table>
            </div>
          `
      }
    </div>
  `;
}

function renderSettingsView(data) {
  const cfg = data.config;
  const planName = cfg.plan?.name || 'Google AI Ultra';
  const monthlyUsd = cfg.budgets.monthlyUsd ?? cfg.plan?.monthlyUsd ?? 200;
  const pricingEntries = Object.entries(cfg.pricing);
  const limitEntries = Object.entries(cfg.contextLimits);

  return `
    <form id="settings-form" style="display:flex;flex-direction:column;gap:12px;">
      <div class="card">
        <div class="card-head">
          <div class="card-title">订阅方案与额度预算</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn small" data-action="apply-preset" data-preset="ultra">Google AI Ultra ($200/月)</button>
            <button type="button" class="btn small" data-action="apply-preset" data-preset="pro">Google AI Pro ($20/月)</button>
            <button type="button" class="btn small" data-action="apply-preset" data-preset="free">Free / Plus</button>
          </div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label>订阅方案名称</label>
            <input class="input" type="text" name="planName" value="${esc(planName)}" />
            <span class="hint">默认 Google AI Ultra ($200/月)</span>
          </div>
          <div class="field">
            <label>月度订阅预算 (USD)</label>
            <input class="input" type="number" step="5" min="1" name="monthlyUsd" value="${monthlyUsd}" />
            <span class="hint">近 30 天估算费用参考上限</span>
          </div>
          <div class="field">
            <label>每周参考预算 (USD)</label>
            <input class="input" type="number" step="1" min="1" name="weeklyUsd" value="${cfg.budgets.weeklyUsd}" />
            <span class="hint">按月度订阅折算（默认 $50/周）</span>
          </div>
          <div class="field">
            <label>5 小时 Token 预算 (百万 / M)</label>
            <input class="input" type="number" step="1" min="0.1" name="fiveHourTokensM" value="${(cfg.budgets.fiveHourTokens / 1_000_000).toFixed(2)}" />
            <span class="hint">对齐 Pro/Ultra 5h 刷新窗口</span>
          </div>
          <div class="field">
            <label>7 天 Token 预算 (百万 / M)</label>
            <input class="input" type="number" step="5" min="0.5" name="sevenDayTokensM" value="${(cfg.budgets.sevenDayTokens / 1_000_000).toFixed(2)}" />
            <span class="hint">对齐每周配额窗口</span>
          </div>
          <div class="field">
            <label>上下文预警阈值 (%)</label>
            <input class="input" type="number" step="1" min="10" max="95" name="contextWarnPct" value="${cfg.budgets.contextWarnPct}" />
          </div>
          <div class="field">
            <label>上下文危险阈值 (%)</label>
            <input class="input" type="number" step="1" min="20" max="100" name="contextCriticalPct" value="${cfg.budgets.contextCriticalPct}" />
          </div>
          <div class="field">
            <label>自动刷新频率</label>
            <select class="select" name="refreshIntervalSec">
              ${[0, 5, 10, 15, 30, 60]
                .map(
                  (s) =>
                    `<option value="${s}" ${cfg.refreshIntervalSec === s ? 'selected' : ''}>${s === 0 ? '关闭自动刷新' : `每 ${s} 秒`}</option>`,
                )
                .join('')}
            </select>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div class="card-title">模型上下文上限 (Tokens)</div>
          <span class="card-sub">用于计算上下文占用百分比</span>
        </div>
        <div class="form-grid">
          ${limitEntries
            .map(
              ([k, lim]) => `
                <div class="field">
                  <label class="mono">${esc(k)}</label>
                  <input class="input" type="number" step="8192" min="8192" name="limit:${esc(k)}" value="${lim}" />
                </div>
              `,
            )
            .join('')}
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div class="card-title">模型估算单价 ($ / 1M Tokens)</div>
          <span class="card-sub">仅用于本地成本参考，可按实际费率调整</span>
        </div>
        <div class="table-wrap">
          <table class="tbl">
            <thead>
              <tr>
                <th>模型组</th>
                <th>Input ($)</th>
                <th>Cache Read ($)</th>
                <th>Output ($)</th>
              </tr>
            </thead>
            <tbody>
              ${pricingEntries
                .map(
                  ([k, p]) => `
                    <tr>
                      <td>
                        <div style="font-weight:550;">${esc(p.label)}</div>
                        <div class="card-sub mono" style="font-size:10.5px;">${esc(k)}</div>
                      </td>
                      <td><input class="input" style="width:82px;" type="number" step="0.01" min="0" name="price:${esc(k)}:input" value="${p.input}" /></td>
                      <td><input class="input" style="width:82px;" type="number" step="0.005" min="0" name="price:${esc(k)}:cacheRead" value="${p.cacheRead}" /></td>
                      <td><input class="input" style="width:82px;" type="number" step="0.05" min="0" name="price:${esc(k)}:output" value="${p.output}" /></td>
                    </tr>
                  `,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="row-between">
        <button type="button" class="btn" data-action="reset-settings" ${state.saving ? 'disabled' : ''}>恢复默认设置</button>
        <button type="submit" class="btn primary" ${state.saving ? 'disabled' : ''}>${state.saving ? '保存中…' : '保存设置'}</button>
      </div>
    </form>
  `;
}

function timeRangeLabel(r) {
  return { '5h': '近 5 小时', '24h': '近 24 小时', '7d': '近 7 天', '30d': '近 30 天', all: '全部历史' }[r] || r;
}

function render() {
  if (!state.data) {
    rootEl.innerHTML = `
      <div class="boot-state">
        <div class="spinner"></div>
        <div class="boot-text">${state.error ? esc(state.error) : '正在加载 Antigravity 用量数据…'}</div>
        ${state.error ? '<button class="btn" data-action="refresh">重试</button>' : ''}
      </div>
    `;
    return;
  }

  const data = state.data;
  const ranges = [
    ['5h', '5h'],
    ['24h', '24h'],
    ['7d', '7d'],
    ['30d', '30d'],
    ['all', '全部'],
  ];

  let bodyHtml = '';
  if (state.tab === 'overview') bodyHtml = renderOverview(data);
  else if (state.tab === 'context') bodyHtml = renderContextView(data);
  else if (state.tab === 'sessions') bodyHtml = renderSessionsView(data);
  else if (state.tab === 'settings') bodyHtml = renderSettingsView(data);

  rootEl.innerHTML = `
    <div class="shell">
      <div class="topbar">
        <div class="brand">
          <span class="brand-title">Usage Monitor</span>
          <span class="live-pill" title="上次刷新时间">
            <span class="live-dot ${state.loading ? 'loading' : state.autoRefreshSec === 0 ? 'paused' : ''}"></span>
            <span>${state.loading ? '刷新中' : fmtClock(data.generatedAtMs)}</span>
          </span>
        </div>
        <div class="controls">
          <div class="seg" role="group" aria-label="时间范围">
            ${ranges
              .map(
                ([val, label]) =>
                  `<button class="seg-btn ${state.timeRange === val ? 'active' : ''}" data-action="set-range" data-range="${val}">${label}</button>`,
              )
              .join('')}
          </div>
          <button class="btn small" data-action="toggle-auto" title="切换自动刷新">
            ${state.autoRefreshSec > 0 ? `自动 ${state.autoRefreshSec}s` : '手动'}
          </button>
          <button class="btn small" data-action="refresh" ${state.loading ? 'disabled' : ''}>刷新</button>
        </div>
      </div>

      <div class="tabs" role="tablist">
        <button class="tab-btn ${state.tab === 'overview' ? 'active' : ''}" data-action="set-tab" data-tab="overview">概览 & 额度</button>
        <button class="tab-btn ${state.tab === 'context' ? 'active' : ''}" data-action="set-tab" data-tab="context">上下文分析</button>
        <button class="tab-btn ${state.tab === 'sessions' ? 'active' : ''}" data-action="set-tab" data-tab="sessions">会话列表 (${data.totalSessions})</button>
        <button class="tab-btn ${state.tab === 'settings' ? 'active' : ''}" data-action="set-tab" data-tab="settings">预算设置</button>
      </div>

      ${state.error ? `<div class="notice text-danger">${esc(state.error)}</div>` : ''}
      ${bodyHtml}
    </div>
    ${state.toast ? `<div class="toast">${esc(state.toast)}</div>` : ''}
  `;
}

/* ---------------- Event delegation & tooltips ---------------- */

rootEl.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;

  if (action === 'set-tab') {
    state.tab = el.dataset.tab;
    render();
  } else if (action === 'go-context') {
    state.tab = 'context';
    render();
  } else if (action === 'go-settings') {
    state.tab = 'settings';
    render();
  } else if (action === 'set-range') {
    state.timeRange = el.dataset.range;
    await refreshData();
  } else if (action === 'refresh') {
    await refreshData();
  } else if (action === 'toggle-auto') {
    const cycle = [0, 5, 15, 30];
    const nextIdx = (cycle.indexOf(state.autoRefreshSec) + 1) % cycle.length;
    state.autoRefreshSec = cycle[nextIdx];
    scheduleAutoRefresh();
    render();
    showToast(state.autoRefreshSec > 0 ? `已开启每 ${state.autoRefreshSec} 秒自动刷新` : '已切换为手动刷新');
  } else if (action === 'open-session') {
    const id = el.dataset.id;
    if (id) await selectConversation(id, true);
  } else if (action === 'apply-preset') {
    const presets = {
      ultra: {
        planName: 'Google AI Ultra',
        monthlyUsd: 200,
        weeklyUsd: 50,
        fiveHourTokensM: 50,
        sevenDayTokensM: 250,
      },
      pro: {
        planName: 'Google AI Pro',
        monthlyUsd: 20,
        weeklyUsd: 5,
        fiveHourTokensM: 12,
        sevenDayTokensM: 60,
      },
      free: {
        planName: 'Free / Google AI Plus',
        monthlyUsd: 10,
        weeklyUsd: 2.5,
        fiveHourTokensM: 3,
        sevenDayTokensM: 15,
      },
    };
    const p = presets[el.dataset.preset];
    const form = document.getElementById('settings-form');
    if (p && form) {
      form.elements.planName.value = p.planName;
      form.elements.monthlyUsd.value = p.monthlyUsd;
      form.elements.weeklyUsd.value = p.weeklyUsd;
      form.elements.fiveHourTokensM.value = p.fiveHourTokensM;
      form.elements.sevenDayTokensM.value = p.sevenDayTokensM;
      showToast(`已填入 ${p.planName} 预设，点击「保存设置」生效`);
    }
  } else if (action === 'reset-settings') {
    state.saving = true;
    render();
    try {
      const res = await app.callServerTool({
        name: 'app_save_config',
        arguments: {
          reset: true,
          timeRange: state.timeRange,
          conversationId: state.selectedConversationId || undefined,
        },
      });
      if (res?.structuredContent) applyDashboardData(res.structuredContent);
      showToast('已恢复默认预算与单价配置');
    } catch (err) {
      showToast(`重置失败: ${err?.message || err}`);
    } finally {
      state.saving = false;
      render();
    }
  } else if (action === 'send-compact') {
    if (!state.canMessage) return;
    try {
      await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: '/compact 保留关键决策、文件路径与下一步计划，压缩前期上下文。' }],
      });
      showToast('已发送 /compact 指令到当前对话');
    } catch (err) {
      showToast(`发送失败: ${err?.message || err}`);
    }
  }
});

rootEl.addEventListener('change', async (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  if (action === 'pick-session') {
    await selectConversation(el.value, false);
  } else if (action === 'sort-sessions') {
    state.sortBy = el.value;
    render();
  }
});

rootEl.addEventListener('input', (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el) return;
  if (el.dataset.action === 'search-sessions') {
    state.searchQuery = el.value;
    render();
    // Keep cursor focus in search input
    const nextInput = rootEl.querySelector('[data-action="search-sessions"]');
    if (nextInput) {
      nextInput.focus();
      nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length);
    }
  }
});

rootEl.addEventListener('submit', async (ev) => {
  if (ev.target?.id !== 'settings-form') return;
  ev.preventDefault();
  if (!state.data) return;

  const fd = new FormData(ev.target);
  const currentCfg = state.data.config;
  const monthlyUsdVal = Number(fd.get('monthlyUsd'));
  const nextCfg = {
    plan: {
      name: String(fd.get('planName') || 'Google AI Ultra').trim(),
      monthlyUsd: monthlyUsdVal,
    },
    budgets: {
      fiveHourTokens: Math.round(Number(fd.get('fiveHourTokensM')) * 1_000_000),
      sevenDayTokens: Math.round(Number(fd.get('sevenDayTokensM')) * 1_000_000),
      monthlyUsd: monthlyUsdVal,
      weeklyUsd: Number(fd.get('weeklyUsd')),
      contextWarnPct: Number(fd.get('contextWarnPct')),
      contextCriticalPct: Number(fd.get('contextCriticalPct')),
    },
    refreshIntervalSec: Number(fd.get('refreshIntervalSec')),
    contextLimits: {},
    pricing: {},
  };

  for (const k of Object.keys(currentCfg.contextLimits)) {
    nextCfg.contextLimits[k] = Number(fd.get(`limit:${k}`));
  }
  for (const [k, p] of Object.entries(currentCfg.pricing)) {
    nextCfg.pricing[k] = {
      label: p.label,
      input: Number(fd.get(`price:${k}:input`)),
      cacheRead: Number(fd.get(`price:${k}:cacheRead`)),
      output: Number(fd.get(`price:${k}:output`)),
    };
  }

  state.saving = true;
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_save_config',
      arguments: {
        config: nextCfg,
        timeRange: state.timeRange,
        conversationId: state.selectedConversationId || undefined,
      },
    });
    if (res?.structuredContent) applyDashboardData(res.structuredContent);
    showToast('预算与单价配置已保存');
  } catch (err) {
    showToast(`保存失败: ${err?.message || err}`);
  } finally {
    state.saving = false;
    render();
  }
});

// Hover tooltips for SVG charts
rootEl.addEventListener('mousemove', (ev) => {
  const g = ev.target.closest('[data-chart]');
  const usageTip = document.getElementById('usage-tooltip');
  const ctxTip = document.getElementById('context-tooltip');

  if (!g || !state.data) {
    if (usageTip) usageTip.classList.remove('visible');
    if (ctxTip) ctxTip.classList.remove('visible');
    return;
  }

  const chart = g.dataset.chart;
  const idx = Number(g.dataset.idx);

  if (chart === 'usage' && usageTip) {
    const b = state.data.timeSeries?.[idx];
    if (!b) return;
    const wrap = document.getElementById('usage-chart-wrap');
    const rect = wrap.getBoundingClientRect();
    const x = Math.min(rect.width - 190, Math.max(8, ev.clientX - rect.left + 12));
    const y = Math.max(6, ev.clientY - rect.top - 10);
    usageTip.style.left = `${x}px`;
    usageTip.style.top = `${y}px`;
    usageTip.innerHTML = `
      <div class="tt-title">${esc(b.label)} · ${b.calls} 次调用</div>
      <div class="tt-row"><span>Input</span><strong>${fmtTokens(b.inputTokens)}</strong></div>
      <div class="tt-row"><span>Cache Read</span><strong>${fmtTokens(b.cacheReadTokens)}</strong></div>
      <div class="tt-row"><span>Output</span><strong>${fmtTokens(b.outputTokens)}</strong></div>
      <div class="tt-row"><span>总计</span><strong>${fmtTokens(b.totalTokens)}</strong></div>
      <div class="tt-row"><span>估算费用</span><strong>${fmtUsd(b.costUsd)}</strong></div>
    `;
    usageTip.classList.add('visible');
  } else if (chart === 'context' && ctxTip) {
    const pt = state.data.activeConversation?.timeline?.[idx];
    if (!pt) return;
    const wrap = document.getElementById('context-chart-wrap');
    const rect = wrap.getBoundingClientRect();
    const x = Math.min(rect.width - 210, Math.max(8, ev.clientX - rect.left + 12));
    const y = Math.max(6, ev.clientY - rect.top - 10);
    const pct = pt.contextLimit > 0 ? ((pt.contextTokens / pt.contextLimit) * 100).toFixed(1) : '0.0';
    ctxTip.style.left = `${x}px`;
    ctxTip.style.top = `${y}px`;
    ctxTip.innerHTML = `
      <div class="tt-title">Step #${pt.stepIndex}${pt.type === 'CHECKPOINT' ? ' · COMPACT' : ''} (${fmtClock(pt.tsMs)})</div>
      <div class="tt-row"><span>模型</span><strong>${esc(pt.modelDisplay)}</strong></div>
      <div class="tt-row"><span>上下文</span><strong>${fmtTokens(pt.contextTokens)} (${pct}%)</strong></div>
      <div class="tt-row"><span>新增 Input</span><strong>${fmtTokens(pt.inputTokens)}</strong></div>
      <div class="tt-row"><span>Cache Read</span><strong>${fmtTokens(pt.cacheReadTokens)}</strong></div>
      <div class="tt-row"><span>Output</span><strong>${fmtTokens(pt.outputTokens)}</strong></div>
      ${pt.toolCalls?.length ? `<div class="tt-row"><span>工具</span><strong>${esc(pt.toolCalls.join(', '))}</strong></div>` : ''}
    `;
    ctxTip.classList.add('visible');
  }
});

rootEl.addEventListener('mouseleave', () => {
  document.getElementById('usage-tooltip')?.classList.remove('visible');
  document.getElementById('context-tooltip')?.classList.remove('visible');
});

/* ---------------- MCP Apps SDK handshake ---------------- */

function applyHostContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

app.ontoolinput = () => {
  if (!state.data) {
    state.loading = true;
    render();
  }
};

app.ontoolresult = (result) => {
  state.loading = false;
  if (result?.structuredContent) {
    applyDashboardData(result.structuredContent);
    render();
  }
};

app.onhostcontextchanged = (ctx) => {
  applyHostContext(ctx);
};

async function boot() {
  try {
    await app.connect();
    applyHostContext(app.getHostContext());
    const caps = app.getHostCapabilities();
    state.canMessage = Boolean(caps?.message);
    scheduleAutoRefresh();
    // If initial tool result hasn't populated data yet, pull directly via app-only tool
    setTimeout(() => {
      if (!state.data && !state.loading) {
        refreshData();
      }
    }, 350);
  } catch (err) {
    state.error = `连接宿主失败: ${err?.message || err}`;
    render();
  }
}

boot();
