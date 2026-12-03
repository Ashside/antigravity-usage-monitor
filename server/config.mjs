import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_CONFIG = {
  plan: {
    name: 'Google AI Ultra',
    monthlyUsd: 200,
  },
  budgets: {
    fiveHourTokens: 50_000_000,
    sevenDayTokens: 250_000_000,
    monthlyUsd: 200,
    weeklyUsd: 50,
    contextWarnPct: 70,
    contextCriticalPct: 85,
  },
  refreshIntervalSec: 15,
  contextLimits: {
    'gemini-4-neon': 524_288,
    'gemini-4-carbon': 1_048_576,
    'gemini-4-hydrogen': 1_048_576,
    'gemini-4-argon': 1_048_576,
    'gemini-3': 1_048_576,
    'claude-opus': 200_000,
    'claude-sonnet': 200_000,
    default: 524_288,
  },
  pricing: {
    'gemini-4-neon': {
      label: 'Gemini 4 Neon',
      input: 2.5,
      cacheRead: 0.25,
      output: 15.0,
    },
    'gemini-4-carbon': {
      label: 'Gemini 4 Carbon',
      input: 2.0,
      cacheRead: 0.2,
      output: 12.0,
    },
    'gemini-4-hydrogen': {
      label: 'Gemini 4 Hydrogen',
      input: 0.5,
      cacheRead: 0.05,
      output: 3.0,
    },
    'gemini-4-argon': {
      label: 'Gemini 4 Argon',
      input: 0.5,
      cacheRead: 0.05,
      output: 3.0,
    },
    'gemini-3': {
      label: 'Gemini 3',
      input: 1.25,
      cacheRead: 0.125,
      output: 10.0,
    },
    'claude-opus': {
      label: 'Claude Opus',
      input: 15.0,
      cacheRead: 1.5,
      output: 75.0,
    },
    'claude-sonnet': {
      label: 'Claude Sonnet',
      input: 3.0,
      cacheRead: 0.3,
      output: 15.0,
    },
    default: {
      label: 'Other / Default',
      input: 1.5,
      cacheRead: 0.15,
      output: 8.0,
    },
  },
};

function clampNum(value, fallback, min = 0, max = 1e12) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function normalizeConfig(raw = {}) {
  const planRaw = raw.plan ?? {};
  const budgetsRaw = raw.budgets ?? {};

  const monthlyUsd = clampNum(
    budgetsRaw.monthlyUsd ?? planRaw.monthlyUsd,
    DEFAULT_CONFIG.budgets.monthlyUsd,
    0.1,
    100_000,
  );

  const plan = {
    name:
      typeof planRaw.name === 'string' && planRaw.name.trim()
        ? planRaw.name.trim().slice(0, 60)
        : DEFAULT_CONFIG.plan.name,
    monthlyUsd,
  };

  const budgets = {
    fiveHourTokens: clampNum(
      budgetsRaw.fiveHourTokens,
      DEFAULT_CONFIG.budgets.fiveHourTokens,
      10_000,
      1e11,
    ),
    sevenDayTokens: clampNum(
      budgetsRaw.sevenDayTokens,
      DEFAULT_CONFIG.budgets.sevenDayTokens,
      10_000,
      1e12,
    ),
    monthlyUsd,
    weeklyUsd: clampNum(budgetsRaw.weeklyUsd, DEFAULT_CONFIG.budgets.weeklyUsd, 0.1, 100_000),
    contextWarnPct: clampNum(budgetsRaw.contextWarnPct, DEFAULT_CONFIG.budgets.contextWarnPct, 10, 99),
    contextCriticalPct: clampNum(
      budgetsRaw.contextCriticalPct,
      DEFAULT_CONFIG.budgets.contextCriticalPct,
      15,
      100,
    ),
  };
  if (budgets.contextCriticalPct <= budgets.contextWarnPct) {
    budgets.contextCriticalPct = Math.min(100, budgets.contextWarnPct + 10);
  }

  const contextLimits = { ...DEFAULT_CONFIG.contextLimits };
  if (raw.contextLimits && typeof raw.contextLimits === 'object') {
    for (const [k, v] of Object.entries(raw.contextLimits)) {
      const key = String(k).trim().toLowerCase();
      if (!key) continue;
      contextLimits[key] = Math.round(
        clampNum(v, DEFAULT_CONFIG.contextLimits[key] ?? DEFAULT_CONFIG.contextLimits.default, 8192, 10_000_000),
      );
    }
  }

  const pricing = {};
  for (const [k, v] of Object.entries(DEFAULT_CONFIG.pricing)) {
    pricing[k] = { ...v };
  }
  if (raw.pricing && typeof raw.pricing === 'object') {
    for (const [k, v] of Object.entries(raw.pricing)) {
      const key = String(k).trim().toLowerCase();
      if (!key || !v || typeof v !== 'object') continue;
      const base = pricing[key] ?? DEFAULT_CONFIG.pricing.default;
      pricing[key] = {
        label: typeof v.label === 'string' && v.label.trim() ? v.label.trim().slice(0, 60) : base.label,
        input: clampNum(v.input, base.input, 0, 1000),
        cacheRead: clampNum(v.cacheRead, base.cacheRead, 0, 1000),
        output: clampNum(v.output, base.output, 0, 1000),
      };
    }
  }

  const refreshIntervalSec = [0, 5, 10, 15, 30, 60].includes(Number(raw.refreshIntervalSec))
    ? Number(raw.refreshIntervalSec)
    : DEFAULT_CONFIG.refreshIntervalSec;

  return {
    plan,
    budgets,
    refreshIntervalSec,
    contextLimits,
    pricing,
  };
}

export class ConfigStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'config.json');
  }

  load() {
    try {
      if (!fs.existsSync(this.filePath)) {
        return normalizeConfig({});
      }
      const text = fs.readFileSync(this.filePath, 'utf8');
      return normalizeConfig(JSON.parse(text));
    } catch {
      return normalizeConfig({});
    }
  }

  save(partialOrFull) {
    const normalized = normalizeConfig(partialOrFull);
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, this.filePath);
    return normalized;
  }

  reset() {
    return this.save(DEFAULT_CONFIG);
  }
}

export function matchModelKey(modelName, mapObj) {
  const lower = String(modelName || '').toLowerCase();
  if (!lower) return 'default';
  if (mapObj[lower] !== undefined) return lower;
  const keys = Object.keys(mapObj)
    .filter((k) => k !== 'default')
    .sort((a, b) => b.length - a.length);
  for (const key of keys) {
    if (lower.startsWith(key) || lower.includes(key)) {
      return key;
    }
  }
  return 'default';
}

export function getModelContextLimit(modelName, config) {
  const key = matchModelKey(modelName, config.contextLimits);
  return config.contextLimits[key] ?? config.contextLimits.default ?? 524_288;
}

export function getModelPricing(modelName, config) {
  const key = matchModelKey(modelName, config.pricing);
  return config.pricing[key] ?? config.pricing.default;
}

export function estimateCostUsd(modelName, inputTokens, cacheReadTokens, outputTokens, config) {
  const p = getModelPricing(modelName, config);
  const cost =
    (inputTokens / 1_000_000) * p.input +
    (cacheReadTokens / 1_000_000) * p.cacheRead +
    (outputTokens / 1_000_000) * p.output;
  return cost;
}

export function formatModelDisplayName(rawModel) {
  if (!rawModel || rawModel === 'unknown') return 'Unknown Model';
  const lower = String(rawModel).toLowerCase();
  const effortMap = {
    xhigh: 'Extra',
    high: 'High',
    medium: 'Medium',
    low: 'Low',
  };
  let effort = '';
  for (const [k, label] of Object.entries(effortMap)) {
    if (lower.endsWith(`-${k}`)) {
      effort = label;
      break;
    }
  }
  if (lower.startsWith('gemini-4-neon')) return `Gemini 4 Neon${effort ? ` (${effort})` : ''}`;
  if (lower.startsWith('gemini-4-carbon')) return `Gemini 4 Carbon${effort ? ` (${effort})` : ''}`;
  if (lower.startsWith('gemini-4-hydrogen')) return `Gemini 4 Hydrogen${effort ? ` (${effort})` : ''}`;
  if (lower.startsWith('gemini-4-argon')) return `Gemini 4 Argon${effort ? ` (${effort})` : ''}`;
  if (lower.startsWith('gemini-3')) {
    const m = lower.match(/^gemini-(3(?:\.\d+)?)-([a-z]+)/);
    if (m) {
      return `Gemini ${m[1]} ${m[2][0].toUpperCase()}${m[2].slice(1)}${effort ? ` (${effort})` : ''}`;
    }
  }
  if (lower.includes('claude')) {
    return rawModel
      .split('-')
      .map((s) => (s ? s[0].toUpperCase() + s.slice(1) : ''))
      .join(' ');
  }
  return rawModel;
}
