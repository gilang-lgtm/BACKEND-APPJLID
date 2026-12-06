import http from "http";
import fs from "fs";
import path from "path";
import { URL, fileURLToPath } from "url";
import { makeExecutor } from "./executor.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const TERMINAL_EMAIL = String(process.env.TERMINAL_EMAIL || "jessicantik@gmail.com").trim().toLowerCase();
const TERMINAL_PASSWORD = String(process.env.TERMINAL_PASSWORD || "jessicantik");
const MIN_AI_SCORE = Number(process.env.MIN_AI_SCORE || 62);
const MT5_BRIDGE_TOKEN = String(process.env.MT5_BRIDGE_TOKEN || "").trim();

function resolveStateFilePath() {
  if (process.env.STATE_FILE_PATH && String(process.env.STATE_FILE_PATH).trim()) {
    return String(process.env.STATE_FILE_PATH).trim();
  }

  const candidates = [
    "/data/terminal-state.json",
    "/data/data/terminal-state.json",
    "/mnt/data/terminal-state.json",
    path.join(__dirname, "data", "terminal-state.json"),
  ];

  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        return p;
      }
    } catch {}
  }

  for (const mountDir of ["/data", "/mnt/data"]) {
    try {
      if (fs.existsSync(mountDir) && fs.statSync(mountDir).isDirectory()) {
        const entries = fs.readdirSync(mountDir, { withFileTypes: true });
        const jsonFiles = entries
          .filter((e) => e.isFile() && e.name.endsWith(".json") && !e.name.endsWith(".tmp"))
          .map((e) => {
            const full = path.join(mountDir, e.name);
            return { full, mtime: fs.statSync(full).mtimeMs };
          })
          .sort((a, b) => b.mtime - a.mtime);

        if (jsonFiles.length > 0) {
          return jsonFiles[0].full;
        }
        return path.join(mountDir, "terminal-state.json");
      }
    } catch {}
  }

  return path.join(__dirname, "data", "terminal-state.json");
}

const STATE_FILE_PATH = resolveStateFilePath();
const LOG_FILE_PATH = process.env.LOG_FILE_PATH || path.join(path.dirname(STATE_FILE_PATH), "terminal-events.log");
const MAX_LOG_BYTES = Number(process.env.MAX_LOG_BYTES || 5 * 1024 * 1024);

const LIVE_PRICE_API_KEY = String(
  process.env.FINNHUB_API_KEY || process.env.LIVE_PRICE_API_KEY || ""
).trim();
const LIVE_PRICE_PROVIDER = String(
  process.env.LIVE_PRICE_PROVIDER || "finnhub"
)
  .trim()
  .toLowerCase();
const LIVE_POLL_INTERVAL_MS = Math.max(1500, Number(process.env.LIVE_POLL_INTERVAL_MS || 2500));
const EXECUTION_MODE = String(process.env.EXECUTION_MODE || process.env.EXECUTION || "paper").trim().toLowerCase();

const SYMBOL_SPECS = {
  "XAU/USD": {
    symbol: "XAU/USD",
    brokerSymbol: process.env.BROKER_SYMBOL_XAU || process.env.BROKER_SYMBOL || "XAUUSDc",
    finnhubSymbol: process.env.FINNHUB_SYMBOL_XAU || "OANDA:XAU_USD",
    defaultPrice: 3630.4,
    pipsPerPoint: 10,
    usdPerPointPerLot: 100,
    defaultSpreadPips: 1.8,
    defaultSlPips: 10.0,
    defaultQuickClosePips: 5.0,
    maxSpreadPips: 3.5,
    emaGapThreshold: 0.06,
    emaPullbackTol: 0.15,
    swingNearTol: 0.15,
    minBodySize: 0.15,
    minWickSize: 0.25,
    simDrift: 1.1,
    simStep: 0.08,
  },
  "BTC/USD": {
    symbol: "BTC/USD",
    brokerSymbol: process.env.BROKER_SYMBOL_BTC || "BTCUSDc",
    finnhubSymbol: process.env.FINNHUB_SYMBOL_BTC || "BINANCE:BTCUSDT",
    defaultPrice: 96500.0,
    pipsPerPoint: 1,
    usdPerPointPerLot: 1,
    defaultSpreadPips: 18.0,
    defaultSlPips: 150.0,
    defaultQuickClosePips: 50.0,
    maxSpreadPips: 45.0,
    emaGapThreshold: 12.0,
    emaPullbackTol: 25.0,
    swingNearTol: 25.0,
    minBodySize: 18.0,
    minWickSize: 25.0,
    simDrift: 45.0,
    simStep: 14.0,
  },
};

function normalizeSymbol(rawSymbol) {
  const val = String(rawSymbol || "").trim().toUpperCase().replace(/[^A-Z0-9/]/g, "");
  if (val.includes("BTC")) return "BTC/USD";
  return "XAU/USD";
}

function getSymbolSpec(symbol) {
  return SYMBOL_SPECS[normalizeSymbol(symbol)];
}

function normalizeEnv(rawEnv) {
  const val = String(rawEnv || "").trim().toLowerCase();
  return val === "real" ? "real" : "demo";
}

function getTodayIsoWib() {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Jakarta" });
}

function getNowTimeWib() {
  return new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Jakarta", hour12: false }).slice(0, 5);
}

function getTimestampWibFull() {
  return new Date().toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function writeVpsLog(level, category, message, meta = null) {
  const ts = getTimestampWibFull();
  const metaStr = meta && typeof meta === "object" ? ` ${JSON.stringify(meta)}` : "";
  const line = `[${ts} WIB] [${level.toUpperCase()}] [${category}] ${message}${metaStr}`;

  if (level.toUpperCase() === "ERROR") {
    console.error(line);
  } else {
    console.log(line);
  }

  try {
    const logDir = path.dirname(LOG_FILE_PATH);
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
    if (fs.existsSync(LOG_FILE_PATH)) {
      const stat = fs.statSync(LOG_FILE_PATH);
      if (stat.size >= MAX_LOG_BYTES) {
        const archivePath = `${LOG_FILE_PATH}.prev`;
        if (fs.existsSync(archivePath)) fs.unlinkSync(archivePath);
        fs.renameSync(LOG_FILE_PATH, archivePath);
      }
    }
    fs.appendFileSync(LOG_FILE_PATH, `${line}\n`, "utf8");
  } catch (err) {
    console.error(`[${ts} WIB] [ERROR] [LOG_FILE] Gagal menulis log ke disk: ${err.message}`);
  }
}

function createInitialBars(symbol = "XAU/USD", basePriceOverride = null, count = 80) {
  const spec = getSymbolSpec(symbol);
  const basePrice = Number(basePriceOverride || spec.defaultPrice);
  const nowSec = Math.floor(Date.now() / 1000);
  const currentMinuteSec = Math.floor(nowSec / 60) * 60;
  const bars = [];
  let price = basePrice;

  for (let i = count - 1; i >= 0; i--) {
    const time = currentMinuteSec - i * 60;
    const drift = (Math.sin(i * 0.35) * spec.simDrift) + ((Math.cos(i * 0.17) - 0.35) * (spec.simDrift * 0.55));
    const wickPad = spec.simDrift * 0.32;
    const open = Number(price.toFixed(2));
    const close = Number((open + drift).toFixed(2));
    const high = Number((Math.max(open, close) + wickPad + (i % 3) * (wickPad * 0.4)).toFixed(2));
    const low = Number((Math.min(open, close) - wickPad - ((i + 1) % 3) * (wickPad * 0.4)).toFixed(2));
    bars.push({ time, open, high, low, close });
    price = close;
  }
  return bars;
}

function ensureBarsCurrentTime(symbol, bars, fallbackPrice) {
  const nowSec = Math.floor(Date.now() / 1000);
  const lastBar = Array.isArray(bars) && bars.length > 0 ? bars[bars.length - 1] : null;
  if (!lastBar || Math.abs(nowSec - Number(lastBar.time || 0)) > 900) {
    return createInitialBars(symbol, fallbackPrice, 80);
  }
  return bars;
}

const DEFAULT_RISK_CONFIG = {
  lotMode: "fixed_lot",
  fixedLot: 0.01,
  riskPercent: 1.0,
  maxLot: 0.5,
  entriesPerSignal: 2,
  quickCloseEnabled: true,
  quickClosePips: 5.0,
  quickCloseUsd: 0.5,
  slPipsDefault: 10.0,
  maxLossUsdPerPos: 1.5,
  rrTarget: 1.5,
  slBufferAtr: 0.15,
  ddGuardEnabled: true,
  maxDailyLossR: 3.0,
  maxDailyLossPct: 5.0,
  maxConsecLoss: 3,
  maxOpenTrades: 10,
  profitLockEnabled: true,
  lockTriggerR: 0.6,
  lockSecureR: 0.3,
};

function createDefaultAccountState(env = "demo", baseBalance = 100) {
  return {
    broker: "exness",
    env,
    isAutoExec: true,
    isPaused: false,
    syncBalanceFromBroker: true,
    initialBalance: baseBalance,
    balance: baseBalance,
    equity: baseBalance,
    spreadBySymbol: {
      "XAU/USD": SYMBOL_SPECS["XAU/USD"].defaultSpreadPips,
      "BTC/USD": SYMBOL_SPECS["BTC/USD"].defaultSpreadPips,
    },
    brokerAccount: {
      broker: "exness",
      env,
      balance: baseBalance,
      equity: baseBalance,
      syncBalanceFromBroker: true,
      lastSyncAt: null,
    },
    riskConfig: { ...DEFAULT_RISK_CONFIG },
    openPositions: [],
    journal: [],
    lastAutoSignalAt: 0,
  };
}

function createDefaultEvaluation(symbol = "XAU/USD", priceOverride = null) {
  const spec = getSymbolSpec(symbol);
  const p = Number(priceOverride || spec.defaultPrice);
  return {
    symbol: spec.symbol,
    timeframe: "M1",
    score: 65,
    decision: "VALID",
    setupType: "M1 CANDLE + STRUCTURE",
    side: "BUY",
    price: p,
    trend: "M1 Bullish",
    sweep: "Candle Verified",
    reasons: [
      `+ Analisa detail candle & struktur M1 (${spec.symbol})`,
      `+ Minimum skor AI scalping: ${MIN_AI_SCORE}/100`,
      "+ Multi-Simbol XAU/USD (MT5 Bridge) & BTC/USD aktif",
    ],
  };
}

const DEFAULT_STATE = {
  broker: "exness",
  activeEnv: "demo",
  activeSymbol: "XAU/USD",
  prices: {
    "XAU/USD": SYMBOL_SPECS["XAU/USD"].defaultPrice,
    "BTC/USD": SYMBOL_SPECS["BTC/USD"].defaultPrice,
  },
  barsBySymbol: {
    "XAU/USD": createInitialBars("XAU/USD", SYMBOL_SPECS["XAU/USD"].defaultPrice, 80),
    "BTC/USD": createInitialBars("BTC/USD", SYMBOL_SPECS["BTC/USD"].defaultPrice, 80),
  },
  evalBySymbol: {
    "XAU/USD": createDefaultEvaluation("XAU/USD"),
    "BTC/USD": createDefaultEvaluation("BTC/USD"),
  },
  sessionConfig: {
    enabled: false,
    asia: true,
    london: true,
    newYork: true,
    customStartWib: "00:00",
    customEndWib: "23:59",
    spreadGuardEnabled: true,
    maxSpreadPips: 3.5,
  },
  newsConfig: {
    enabled: false,
    beforeMin: 30,
    afterMin: 30,
    events: [],
  },
  accounts: {
    demo: createDefaultAccountState("demo", 100),
    real: createDefaultAccountState("real", 100),
  },
};

let state = JSON.parse(JSON.stringify(DEFAULT_STATE));
let lastMt5HeartbeatAt = { demo: 0, real: 0 };
let lastMt5SymbolTickAt = { "XAU/USD": 0, "BTC/USD": 0 };
let lastExternalLiveAt = { "XAU/USD": 0, "BTC/USD": 0 };
let lastWsTickAt = { "XAU/USD": 0, "BTC/USD": 0 };
let liveFeedSourceBySymbol = { "XAU/USD": "SIMULATION", "BTC/USD": "SIMULATION" };

let priceWs = null;
let wsPingTimer = null;
let wsReconnectTimer = null;
let isShuttingDown = false;

function getAccount(env) {
  const targetEnv = normalizeEnv(env || state.activeEnv || "demo");
  if (!state.accounts || typeof state.accounts !== "object") {
    state.accounts = {
      demo: createDefaultAccountState("demo", 100),
      real: createDefaultAccountState("real", 100),
    };
  }
  if (!state.accounts[targetEnv]) {
    state.accounts[targetEnv] = createDefaultAccountState(targetEnv, 100);
  }
  const acc = state.accounts[targetEnv];
  acc.env = targetEnv;
  acc.broker = "exness";
  acc.riskConfig = { ...DEFAULT_RISK_CONFIG, ...(acc.riskConfig || {}) };
  if (!acc.spreadBySymbol || typeof acc.spreadBySymbol !== "object") {
    acc.spreadBySymbol = {
      "XAU/USD": SYMBOL_SPECS["XAU/USD"].defaultSpreadPips,
      "BTC/USD": SYMBOL_SPECS["BTC/USD"].defaultSpreadPips,
    };
  }
  if (!acc.brokerAccount || typeof acc.brokerAccount !== "object") {
    acc.brokerAccount = {
      broker: "exness",
      env: targetEnv,
      balance: Number(acc.balance ?? 100),
      equity: Number(acc.equity ?? acc.balance ?? 100),
      syncBalanceFromBroker: acc.syncBalanceFromBroker !== false,
      lastSyncAt: null,
    };
  }
  if (!Array.isArray(acc.openPositions)) acc.openPositions = [];
  if (!Array.isArray(acc.journal)) acc.journal = [];
  return acc;
}

function getCurrentPrice(symbol) {
  const sym = normalizeSymbol(symbol);
  const spec = getSymbolSpec(sym);
  if (!state.prices || typeof state.prices !== "object") {
    state.prices = {
      "XAU/USD": SYMBOL_SPECS["XAU/USD"].defaultPrice,
      "BTC/USD": SYMBOL_SPECS["BTC/USD"].defaultPrice,
    };
  }
  const p = Number(state.prices[sym]);
  return Number.isFinite(p) && p > 0 ? p : spec.defaultPrice;
}

function getSymbolBars(symbol) {
  const sym = normalizeSymbol(symbol);
  if (!state.barsBySymbol || typeof state.barsBySymbol !== "object") {
    state.barsBySymbol = {};
  }
  state.barsBySymbol[sym] = ensureBarsCurrentTime(sym, state.barsBySymbol[sym], getCurrentPrice(sym));
  return state.barsBySymbol[sym];
}

function getSymbolEval(symbol) {
  const sym = normalizeSymbol(symbol);
  if (!state.evalBySymbol || typeof state.evalBySymbol !== "object") {
    state.evalBySymbol = {};
  }
  if (!state.evalBySymbol[sym]) {
    state.evalBySymbol[sym] = createDefaultEvaluation(sym, getCurrentPrice(sym));
  }
  return state.evalBySymbol[sym];
}

function applyBrokerBalanceSync(acc, incomingBalance, incomingEquity = null) {
  const numBal = Number(incomingBalance);
  if (!Number.isFinite(numBal) || numBal < 0) return;

  const numEq =
    incomingEquity !== null && incomingEquity !== undefined && Number.isFinite(Number(incomingEquity))
      ? Number(incomingEquity)
      : numBal;

  acc.brokerAccount = {
    ...(acc.brokerAccount || {}),
    broker: "exness",
    env: acc.env,
    balance: Number(numBal.toFixed(2)),
    equity: Number(numEq.toFixed(2)),
    syncBalanceFromBroker: acc.syncBalanceFromBroker !== false,
    lastSyncAt: new Date().toISOString(),
  };

  acc.equity = Number(numEq.toFixed(2));

  if (acc.syncBalanceFromBroker !== false) {
    acc.balance = Number(numBal.toFixed(2));
    acc.initialBalance = Number(numBal.toFixed(2));
  }
}

function switchActiveSymbol(nextSymbol, applyRecommendedRisk = true) {
  const sym = normalizeSymbol(nextSymbol);
  const spec = getSymbolSpec(sym);
  state.activeSymbol = sym;

  if (applyRecommendedRisk) {
    for (const envName of ["demo", "real"]) {
      const acc = getAccount(envName);
      acc.riskConfig.slPipsDefault = spec.defaultSlPips;
      acc.riskConfig.quickClosePips = spec.defaultQuickClosePips;
    }
    state.sessionConfig.maxSpreadPips = spec.maxSpreadPips;
  }

  getSymbolBars(sym);
  getSymbolEval(sym);
  return sym;
}

function saveStateToDisk() {
  try {
    const dir = path.dirname(STATE_FILE_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${STATE_FILE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), "utf8");
    fs.renameSync(tmpPath, STATE_FILE_PATH);
  } catch (err) {
    writeVpsLog("ERROR", "STATE_DISK", "Gagal menyimpan state ke disk", { error: err.message });
  }
}

function normalizeLegacyTradeItem(item, fallbackEnv = "demo", fallbackSymbol = "XAU/USD", idx = 0) {
  if (!item || typeof item !== "object") return null;
  const rawDate = String(item.date || item.closedDate || item.createdAt || "").trim();
  const isoMatch = rawDate.match(/(\d{4}-\d{2}-\d{2})/);
  const dateStr = isoMatch ? isoMatch[1] : getTodayIsoWib();
  const timeMatch = rawDate.match(/(\d{2}:\d{2})/);
  const timeStr = String(item.time || (timeMatch ? timeMatch[1] : getNowTimeWib())).slice(0, 5);
  const sym = normalizeSymbol(item.pair || item.symbol || fallbackSymbol);

  return {
    id: String(item.id || item.ticket || `hist_${fallbackEnv}_${Date.now()}_${idx}`),
    env: normalizeEnv(item.env || fallbackEnv),
    pair: sym,
    leg: item.leg || "Single",
    timeframe: String(item.timeframe || item.tf || "M1").toUpperCase(),
    side: String(item.side || item.action || item.type || "BUY").toUpperCase(),
    lot: Number(item.lot ?? item.volume ?? 0.01),
    entry: Number(item.entry ?? item.openPrice ?? item.price ?? getSymbolSpec(sym).defaultPrice),
    closePrice: Number(item.closePrice ?? item.exitPrice ?? item.entry ?? getSymbolSpec(sym).defaultPrice),
    slPips: Number(item.slPips ?? 10),
    tpPips: Number(item.tpPips ?? 15),
    pips: Number(item.pips ?? 0),
    score: Number(item.score ?? item.aiScore ?? 75),
    r: Number(item.r ?? item.rr ?? 0),
    profitUsd: Number(item.profitUsd ?? item.profit ?? item.pnl ?? 0),
    closeReason: item.closeReason || item.status || "HISTORY",
    date: dateStr,
    time: timeStr,
  };
}

function extractLegacyJournalAndPositions(parsed) {
  const root = parsed && typeof parsed.state === "object" && parsed.state !== null ? parsed.state : parsed;
  const legacyTradeSources = [
    root?.journal,
    root?.trades,
    root?.history,
    root?.closedTrades,
    parsed?.journal,
    parsed?.trades,
    parsed?.history,
    parsed?.data?.journal,
  ].filter(Array.isArray);

  const legacyJournal = [];
  for (const arr of legacyTradeSources) {
    arr.forEach((item, idx) => {
      const norm = normalizeLegacyTradeItem(item, "demo", "XAU/USD", idx);
      if (norm) legacyJournal.push(norm);
    });
  }

  const legacyOpenPosSources = [
    root?.openPositions,
    root?.positions,
    parsed?.openPositions,
    parsed?.positions,
  ].filter(Array.isArray);

  const legacyOpenPositions = legacyOpenPosSources.length > 0 ? legacyOpenPosSources[0] : [];

  return { legacyJournal, legacyOpenPositions, root };
}

function loadStateFromDisk() {
  try {
    if (fs.existsSync(STATE_FILE_PATH)) {
      const raw = fs.readFileSync(STATE_FILE_PATH, "utf8");
      const parsed = JSON.parse(raw);
      const { legacyJournal, legacyOpenPositions, root } = extractLegacyJournalAndPositions(parsed);

      const baseObj = root && typeof root === "object" ? root : parsed;
      const detectedSym = normalizeSymbol(
        baseObj.activeSymbol || baseObj.symbol || parsed.activeSymbol || parsed.symbol || "XAU/USD"
      );
      const detectedEnv = normalizeEnv(
        baseObj.activeEnv || baseObj.brokerEnv || parsed.activeEnv || parsed.brokerEnv || "demo"
      );

      state = {
        ...JSON.parse(JSON.stringify(DEFAULT_STATE)),
        ...baseObj,
        activeEnv: detectedEnv,
        activeSymbol: detectedSym,
        prices: {
          ...DEFAULT_STATE.prices,
          ...(baseObj.prices || parsed.prices || {}),
        },
        barsBySymbol: {
          "XAU/USD": baseObj.barsBySymbol?.["XAU/USD"] || baseObj.bars || DEFAULT_STATE.barsBySymbol["XAU/USD"],
          "BTC/USD": baseObj.barsBySymbol?.["BTC/USD"] || DEFAULT_STATE.barsBySymbol["BTC/USD"],
        },
        evalBySymbol: {
          "XAU/USD": baseObj.evalBySymbol?.["XAU/USD"] || DEFAULT_STATE.evalBySymbol["XAU/USD"],
          "BTC/USD": baseObj.evalBySymbol?.["BTC/USD"] || DEFAULT_STATE.evalBySymbol["BTC/USD"],
        },
        sessionConfig: {
          ...DEFAULT_STATE.sessionConfig,
          ...(baseObj.sessionConfig || parsed.sessionConfig || {}),
        },
        newsConfig: {
          ...DEFAULT_STATE.newsConfig,
          ...(baseObj.newsConfig || parsed.newsConfig || {}),
        },
      };

      getAccount("demo");
      getAccount("real");

      if (legacyJournal.length > 0) {
        const targetAcc = getAccount(detectedEnv);
        if (!Array.isArray(targetAcc.journal) || targetAcc.journal.length === 0) {
          targetAcc.journal = legacyJournal;
        }
        if (baseObj.balance !== undefined && !Number.isNaN(Number(baseObj.balance))) {
          targetAcc.balance = Number(baseObj.balance);
          targetAcc.equity = Number(baseObj.equity ?? baseObj.balance);
        }
        if (baseObj.initialBalance !== undefined && !Number.isNaN(Number(baseObj.initialBalance))) {
          targetAcc.initialBalance = Number(baseObj.initialBalance);
        }
      }

      if (legacyOpenPositions.length > 0) {
        const targetAcc = getAccount(detectedEnv);
        if (!Array.isArray(targetAcc.openPositions) || targetAcc.openPositions.length === 0) {
          targetAcc.openPositions = legacyOpenPositions;
        }
      }

      getSymbolBars("XAU/USD");
      getSymbolBars("BTC/USD");

      writeVpsLog("INFO", "STATE_DISK", "State berhasil dimuat dari disk", {
        path: STATE_FILE_PATH,
        activeSymbol: state.activeSymbol,
        activeEnv: state.activeEnv,
        demoJournalCount: state.accounts.demo.journal.length,
        realJournalCount: state.accounts.real.journal.length,
        demoBalance: state.accounts.demo.balance,
        realBalance: state.accounts.real.balance,
      });
    } else {
      saveStateToDisk();
      writeVpsLog("INFO", "STATE_DISK", "File state baru dibuat dengan konfigurasi default", { path: STATE_FILE_PATH });
    }
  } catch (err) {
    writeVpsLog("ERROR", "STATE_DISK", "Gagal memuat state dari disk, memakai default", {
      path: STATE_FILE_PATH,
      error: err.message,
    });
  }
}

function calcEma(values, period) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  const k = 2 / (period + 1);
  let ema = Number(values[0]);
  for (let i = 1; i < values.length; i++) {
    ema = Number(values[i]) * k + ema * (1 - k);
  }
  return ema;
}

function evaluateM1ScalpSetup(symbol, bars, currentPrice) {
  const sym = normalizeSymbol(symbol);
  const spec = getSymbolSpec(sym);
  const safeBars = Array.isArray(bars) ? bars : [];
  const price = Number(currentPrice);
  const closes = safeBars.map((b) => Number(b.close));
  if (closes.length > 0) {
    closes[closes.length - 1] = price;
  }

  const recentClosedBars = safeBars.slice(-12, -1);
  const lastClosed = safeBars[safeBars.length - 2] || safeBars[safeBars.length - 1] || {
    open: price,
    high: price,
    low: price,
    close: price,
  };
  const prevClosed = safeBars[safeBars.length - 3] || lastClosed;
  const liveBar = safeBars[safeBars.length - 1] || lastClosed;

  const ema9 = calcEma(closes.slice(-25), 9);
  const ema21 = calcEma(closes.slice(-45), 21);

  const swingHigh = recentClosedBars.length
    ? Math.max(...recentClosedBars.map((b) => Number(b.high)))
    : Number(lastClosed.high);
  const swingLow = recentClosedBars.length
    ? Math.min(...recentClosedBars.map((b) => Number(b.low)))
    : Number(lastClosed.low);

  const cOpen = Number(lastClosed.open);
  const cClose = Number(lastClosed.close);
  const cHigh = Number(lastClosed.high);
  const cLow = Number(lastClosed.low);
  const bodySize = Math.abs(cClose - cOpen);
  const totalRange = Math.max(0.01, cHigh - cLow);
  const bodyRatio = bodySize / totalRange;
  const upperWick = Math.max(0, cHigh - Math.max(cOpen, cClose));
  const lowerWick = Math.max(0, Math.min(cOpen, cClose) - cLow);
  const isBullCandle = cClose > cOpen;
  const isBearCandle = cClose < cOpen;

  const liveMove = price - Number(liveBar.open);
  const prevMove = Number(prevClosed.close) - Number(prevClosed.open);

  let bullScore = 15;
  let bearScore = 15;
  const reasons = [];

  if (isBullCandle && bodyRatio >= 0.55 && bodySize >= spec.minBodySize) {
    bullScore += 22;
    reasons.push(`+ [${sym}] Candle M1 close bullish solid (body ${(bodyRatio * 100).toFixed(0)}%)`);
  } else if (isBearCandle && bodyRatio >= 0.55 && bodySize >= spec.minBodySize) {
    bearScore += 22;
    reasons.push(`+ [${sym}] Candle M1 close bearish solid (body ${(bodyRatio * 100).toFixed(0)}%)`);
  } else {
    reasons.push(`- [${sym}] Candle M1 terakhir doji / body kecil (kurang dorongan)`);
  }

  if (lowerWick > bodySize * 1.3 && lowerWick >= spec.minWickSize && price >= cClose - spec.emaPullbackTol) {
    bullScore += 18;
    reasons.push(`+ Rejection bawah kuat (${lowerWick.toFixed(2)} pts) menahan penurunan`);
  }
  if (upperWick > bodySize * 1.3 && upperWick >= spec.minWickSize && price <= cClose + spec.emaPullbackTol) {
    bearScore += 18;
    reasons.push(`+ Rejection atas kuat (${upperWick.toFixed(2)} pts) menahan kenaikan`);
  }

  if (ema9 > ema21 + spec.emaGapThreshold && price >= ema9 - spec.emaPullbackTol) {
    bullScore += 20;
    reasons.push(`+ Tren naik M1 rapi (EMA9 ${ema9.toFixed(2)} > EMA21 ${ema21.toFixed(2)})`);
  } else if (ema9 < ema21 - spec.emaGapThreshold && price <= ema9 + spec.emaPullbackTol) {
    bearScore += 20;
    reasons.push(`+ Tren turun M1 rapi (EMA9 ${ema9.toFixed(2)} < EMA21 ${ema21.toFixed(2)})`);
  } else {
    reasons.push("- Harga jauh dari EMA9 atau EMA9/EMA21 saling silang");
  }

  const nearSwingLow = price <= swingLow + spec.swingNearTol;
  const nearSwingHigh = price >= swingHigh - spec.swingNearTol;

  if (nearSwingLow && liveMove <= 0) {
    bearScore -= 25;
    reasons.push(`- Harga dekat swing low ${swingLow.toFixed(2)} (rawan pantulan/SL SELL)`);
  } else if (!nearSwingLow && isBearCandle && liveMove < spec.minBodySize * 0.5) {
    bearScore += 12;
  }

  if (nearSwingHigh && liveMove >= 0) {
    bullScore -= 25;
    reasons.push(`- Harga dekat swing high ${swingHigh.toFixed(2)} (rawan koreksi/SL BUY)`);
  } else if (!nearSwingHigh && isBullCandle && liveMove > -spec.minBodySize * 0.5) {
    bullScore += 12;
  }

  if (isBearCandle && prevMove < -spec.minBodySize * 0.6 && liveMove < -spec.minBodySize * 0.3) {
    bullScore = Math.max(10, bullScore - 20);
    reasons.push("- Tekanan turun beruntun aktif, BUY ditahan");
  } else if (isBullCandle && prevMove > spec.minBodySize * 0.6 && liveMove > spec.minBodySize * 0.3) {
    bearScore = Math.max(10, bearScore - 20);
    reasons.push("- Tekanan naik beruntun aktif, SELL ditahan");
  }

  const side = bearScore > bullScore ? "SELL" : "BUY";
  const rawScore = Math.max(bullScore, bearScore);
  const score = Math.min(94, Math.max(25, rawScore));
  const decision = score >= MIN_AI_SCORE ? "VALID" : "SKIP";

  return {
    symbol: sym,
    timeframe: "M1",
    score,
    decision,
    setupType: "M1 CANDLE + STRUCTURE",
    side,
    price: Number(price.toFixed(2)),
    trend: side === "SELL" ? "M1 Bearish" : "M1 Bullish",
    sweep: nearSwingLow ? "Near Swing Low" : nearSwingHigh ? "Near Swing High" : "Candle Verified",
    reasons: reasons.slice(0, 4),
  };
}

function calcFloatingMetrics(acc, pos, currentPrice) {
  const sym = normalizeSymbol(pos.pair || state.activeSymbol);
  const spec = getSymbolSpec(sym);
  const entry = Number(pos.entry);
  const lot = Number(pos.lot || 0.01);
  const diffPoints = pos.side === "BUY" ? currentPrice - entry : entry - currentPrice;
  const pips = diffPoints * spec.pipsPerPoint;
  const floatingUsd = diffPoints * spec.usdPerPointPerLot * lot;
  const slPips = Math.max(0.5, Number(pos.slPips || acc.riskConfig.slPipsDefault || spec.defaultSlPips));
  const slPoints = slPips / spec.pipsPerPoint;
  const slUsd = Math.max(0.01, slPoints * spec.usdPerPointPerLot * lot);
  const floatingR = floatingUsd / slUsd;
  return { pips, floatingUsd, floatingR, slUsd };
}

function getDailyStats(acc) {
  const today = getTodayIsoWib();
  const todayClosed = acc.journal.filter((j) => j.date === today && j.side !== "SKIP" && Number(j.r || 0) !== 0);
  const dailyR = todayClosed.reduce((accSum, t) => accSum + Number(t.r || 0), 0);
  const dailyUsd = todayClosed.reduce((accSum, t) => accSum + Number(t.profitUsd || 0), 0);
  const base = Number(acc.initialBalance || acc.balance || 100);
  const dailyPct = base > 0 ? (dailyUsd / base) * 100 : 0;

  let consecLosses = 0;
  for (let i = 0; i < todayClosed.length; i++) {
    if (Number(todayClosed[i].r || 0) < 0) consecLosses++;
    else break;
  }
  return { dailyR, dailyPct, consecLosses };
}

function getSessionStatusWib(symbol) {
  const sym = normalizeSymbol(symbol);
  if (sym === "BTC/USD") {
    return { ok: true, label: "Crypto 24/7" };
  }
  const cfg = state.sessionConfig;
  if (!cfg.enabled) return { ok: true, label: "24H Open" };

  const wibTime = getNowTimeWib();
  const [hh, mm] = wibTime.split(":").map(Number);
  const nowMin = hh * 60 + mm;

  const inAsia = cfg.asia && nowMin >= 6 * 60 && nowMin < 14 * 60;
  const inLondon = cfg.london && nowMin >= 14 * 60 && nowMin < 22 * 60;
  const inNy = cfg.newYork && (nowMin >= 19 * 60 || nowMin < 3 * 60);

  const [sh, sm] = String(cfg.customStartWib || "00:00").split(":").map(Number);
  const [eh, em] = String(cfg.customEndWib || "23:59").split(":").map(Number);
  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;
  const inCustom = startMin <= endMin ? nowMin >= startMin && nowMin <= endMin : nowMin >= startMin || nowMin <= endMin;

  if (inLondon && inNy) return { ok: true, label: "London/NY" };
  if (inLondon) return { ok: true, label: "London" };
  if (inNy) return { ok: true, label: "New York" };
  if (inAsia) return { ok: true, label: "Asia" };
  if (inCustom) return { ok: true, label: "Custom WIB" };
  return { ok: false, label: `Closed (${wibTime} WIB)` };
}

function checkGuards(acc, symbol) {
  const sym = normalizeSymbol(symbol);
  const rCfg = acc.riskConfig;
  const sCfg = state.sessionConfig;
  const { dailyR, dailyPct, consecLosses } = getDailyStats(acc);

  if (rCfg.ddGuardEnabled) {
    if (dailyR <= -Math.abs(Number(rCfg.maxDailyLossR || 3.0))) {
      return { blocked: true, reason: `Daily Loss Limit (${dailyR.toFixed(2)}R)` };
    }
    if (dailyPct <= -Math.abs(Number(rCfg.maxDailyLossPct || 5.0))) {
      return { blocked: true, reason: `Daily DD (${dailyPct.toFixed(2)}%)` };
    }
    if (consecLosses >= Number(rCfg.maxConsecLoss || 3)) {
      return { blocked: true, reason: `Max SL Beruntun (${consecLosses}x SL)` };
    }
    if (acc.openPositions.length >= Number(rCfg.maxOpenTrades || 10)) {
      return { blocked: true, reason: `Max Posisi Aktif (${acc.openPositions.length}/${rCfg.maxOpenTrades})` };
    }
  }

  const spreadPips = Number(acc.spreadBySymbol?.[sym] ?? getSymbolSpec(sym).defaultSpreadPips);
  if (sCfg.spreadGuardEnabled && spreadPips > Number(sCfg.maxSpreadPips || getSymbolSpec(sym).maxSpreadPips)) {
    return { blocked: true, reason: `Spread ${sym} Tinggi (${spreadPips}p > ${sCfg.maxSpreadPips}p)` };
  }

  const sess = getSessionStatusWib(sym);
  if (!sess.ok) {
    return { blocked: true, reason: `Sesi Tutup (${sess.label})` };
  }

  return { blocked: false, reason: "" };
}

function computeLot(acc, symbol, slPips) {
  const sym = normalizeSymbol(symbol);
  const spec = getSymbolSpec(sym);
  const cfg = acc.riskConfig;
  if (cfg.lotMode === "fixed_lot") {
    return Number(Math.max(0.01, Number(cfg.fixedLot || 0.01)).toFixed(2));
  }
  const riskMoney = Number(acc.balance || 100) * (Number(cfg.riskPercent || 1.0) / 100);
  const slPoints = Math.max(0.01, Number(slPips || spec.defaultSlPips) / spec.pipsPerPoint);
  const slUsdPerLot = Math.max(0.01, slPoints * spec.usdPerPointPerLot);
  let lot = riskMoney / slUsdPerLot;
  lot = Math.min(lot, Number(cfg.maxLot || 0.5));
  return Number(Math.max(0.01, lot).toFixed(2));
}

function closeSinglePositionToJournal(acc, pos, closePrice, pips, realizedUsd, reasonLabel) {
  const sym = normalizeSymbol(pos.pair || state.activeSymbol);
  const spec = getSymbolSpec(sym);
  const lot = Number(pos.lot || 0.01);
  const slPips = Math.max(0.5, Number(pos.slPips || acc.riskConfig.slPipsDefault || spec.defaultSlPips));
  const slPoints = slPips / spec.pipsPerPoint;
  const slUsd = Math.max(0.01, slPoints * spec.usdPerPointPerLot * lot);
  const roundedUsd = Number(realizedUsd.toFixed(2));
  const realizedR = Number((roundedUsd / slUsd).toFixed(2));

  acc.balance = Number((Number(acc.balance) + roundedUsd).toFixed(2));
  acc.equity = Number((Number(acc.equity ?? acc.balance) + roundedUsd).toFixed(2));
  if (acc.syncBalanceFromBroker !== false && acc.brokerAccount) {
    acc.brokerAccount.balance = acc.balance;
    acc.brokerAccount.equity = acc.equity;
  }

  acc.journal.unshift({
    id: pos.id,
    env: acc.env,
    pair: sym,
    leg: pos.leg || "",
    timeframe: pos.timeframe || "M1",
    side: pos.side,
    lot,
    entry: Number(pos.entry),
    closePrice: Number(closePrice.toFixed(2)),
    slPips,
    tpPips: Number(pos.tpPips || 15),
    pips: Number(pips.toFixed(1)),
    score: Number(pos.score || getSymbolEval(sym).score || 75),
    r: realizedR,
    profitUsd: roundedUsd,
    closeReason: reasonLabel,
    date: getTodayIsoWib(),
    time: getNowTimeWib(),
  });

  writeVpsLog(
    roundedUsd >= 0 ? "INFO" : "WARN",
    "CLOSE_POS",
    `[${acc.env.toUpperCase()}] [${sym}] Posisi ${pos.side} ${pos.leg || pos.id} ditutup (${reasonLabel})`,
    {
      id: pos.id,
      entry: pos.entry,
      closePrice: Number(closePrice.toFixed(2)),
      pips: Number(pips.toFixed(1)),
      profitUsd: roundedUsd,
      r: realizedR,
      balance: acc.balance,
    }
  );
}

function monitorAccountPositions(acc) {
  const cfg = acc.riskConfig || {};
  const quickCloseEnabled = cfg.quickCloseEnabled !== false;
  const targetUsdPerSinglePos = Number(cfg.quickCloseUsd ?? 0.5);
  const minQuickPips = Number(cfg.quickClosePips ?? 5.0);
  const maxLossUsdPerPos = Number(cfg.maxLossUsdPerPos ?? 0);
  const lockEnabled = Boolean(cfg.profitLockEnabled);
  const lockTriggerR = Number(cfg.lockTriggerR ?? 0.6);
  const lockSecureR = Number(cfg.lockSecureR ?? 0.3);

  let changed = false;
  const stillOpen = [];

  for (const pos of acc.openPositions) {
    const sym = normalizeSymbol(pos.pair || state.activeSymbol);
    const spec = getSymbolSpec(sym);
    const currentPrice = getCurrentPrice(sym);

    const { pips, floatingUsd, floatingR } = calcFloatingMetrics(acc, pos, currentPrice);
    const entry = Number(pos.entry);
    const slPips = Math.max(0.5, Number(pos.slPips || cfg.slPipsDefault || spec.defaultSlPips));
    const slPoints = slPips / spec.pipsPerPoint;
    const hardSlPrice = pos.side === "BUY" ? entry - slPoints : entry + slPoints;
    const tpPrice = Number(
      pos.tp ||
        (pos.side === "BUY"
          ? entry + Number(pos.tpPips || slPips * 1.5) / spec.pipsPerPoint
          : entry - Number(pos.tpPips || slPips * 1.5) / spec.pipsPerPoint)
    );

    if (maxLossUsdPerPos > 0 && floatingUsd <= -Math.abs(maxLossUsdPerPos)) {
      const cappedLoss = -Math.min(Math.abs(floatingUsd), Math.abs(maxLossUsdPerPos));
      const cappedPips = -(Math.abs(cappedLoss) / (spec.usdPerPointPerLot * Number(pos.lot || 0.01))) * spec.pipsPerPoint;
      closeSinglePositionToJournal(acc, pos, currentPrice, Number(cappedPips.toFixed(1)), cappedLoss, "MAX_LOSS_PER_POS");
      changed = true;
      continue;
    }

    const hitSl = pos.side === "BUY" ? currentPrice <= hardSlPrice : currentPrice >= hardSlPrice;
    if (hitSl) {
      const lossUsd = -Math.abs(slPoints * spec.usdPerPointPerLot * Number(pos.lot || 0.01));
      closeSinglePositionToJournal(acc, pos, hardSlPrice, -slPips, lossUsd, "STOP_LOSS");
      changed = true;
      continue;
    }

    const hitSinglePosTp =
      quickCloseEnabled &&
      targetUsdPerSinglePos > 0 &&
      floatingUsd >= targetUsdPerSinglePos &&
      pips >= minQuickPips;

    if (hitSinglePosTp) {
      closeSinglePositionToJournal(acc, pos, currentPrice, Number(pips.toFixed(1)), Number(floatingUsd.toFixed(2)), "TP_PER_POS");
      changed = true;
      continue;
    }

    const hitFullTp = pos.side === "BUY" ? currentPrice >= tpPrice : currentPrice <= tpPrice;
    if (hitFullTp) {
      closeSinglePositionToJournal(acc, pos, tpPrice, Number(pips.toFixed(1)), Number(floatingUsd.toFixed(2)), "TP_TARGET");
      changed = true;
      continue;
    }

    if (lockEnabled && lockTriggerR > lockSecureR && floatingR >= lockTriggerR) {
      const lockOffsetPoints = (lockSecureR * slPips) / spec.pipsPerPoint;
      const newSl = pos.side === "BUY" ? entry + lockOffsetPoints : entry - lockOffsetPoints;
      if (pos.side === "BUY" && newSl > Number(pos.slCurrent)) {
        pos.slCurrent = Number(newSl.toFixed(2));
        pos.lockStatus = `LOCKED +${lockSecureR}R`;
        changed = true;
      } else if (pos.side === "SELL" && newSl < Number(pos.slCurrent)) {
        pos.slCurrent = Number(newSl.toFixed(2));
        pos.lockStatus = `LOCKED +${lockSecureR}R`;
        changed = true;
      }
    } else if (!pos.lockStatus) {
      pos.lockStatus = "ACTIVE";
    }

    pos.floatingUsd = Number(floatingUsd.toFixed(2));
    pos.floatingR = Number(floatingR.toFixed(2));
    stillOpen.push(pos);
  }

  if (changed || stillOpen.length !== acc.openPositions.length) {
    acc.openPositions = stillOpen;
    return true;
  }
  return false;
}

function monitorAllAccountsPositions() {
  const dChanged = monitorAccountPositions(getAccount("demo"));
  const rChanged = monitorAccountPositions(getAccount("real"));
  if (dChanged || rChanged) {
    saveStateToDisk();
  }
}

async function dispatchToExecutor(acc, pos) {
  if (EXECUTION_MODE !== "metaapi") return null;
  const sym = normalizeSymbol(pos.pair || state.activeSymbol);
  const spec = getSymbolSpec(sym);

  const prevAccountId = process.env.METAAPI_ACCOUNT_ID;
  const prevLotSize = process.env.LOT_SIZE;
  const prevSymbol = process.env.BROKER_SYMBOL;

  const envSpecificAccountId =
    acc.env === "real"
      ? process.env.METAAPI_ACCOUNT_ID_REAL || process.env.METAAPI_ACCOUNT_ID
      : process.env.METAAPI_ACCOUNT_ID_DEMO || process.env.METAAPI_ACCOUNT_ID;

  if (envSpecificAccountId) process.env.METAAPI_ACCOUNT_ID = envSpecificAccountId;
  process.env.LOT_SIZE = String(pos.lot);
  process.env.BROKER_SYMBOL = spec.brokerSymbol;

  try {
    const exec = makeExecutor("metaapi");
    const res = await exec.open({
      id: pos.id,
      env: acc.env,
      lot: pos.lot,
      pair: sym,
      side: pos.side,
      entry: pos.entry,
      sl: pos.slCurrent,
      tp1: pos.tp,
    });
    return res;
  } finally {
    if (prevAccountId !== undefined) process.env.METAAPI_ACCOUNT_ID = prevAccountId;
    else delete process.env.METAAPI_ACCOUNT_ID;
    if (prevLotSize !== undefined) process.env.LOT_SIZE = prevLotSize;
    else delete process.env.LOT_SIZE;
    if (prevSymbol !== undefined) process.env.BROKER_SYMBOL = prevSymbol;
    else delete process.env.BROKER_SYMBOL;
  }
}

async function openSignalPositions(env, side, tfLabel = "M1", scoreOverride = null, customEntries = null, sourceMode = "AUTO", symbolOverride = null) {
  const acc = getAccount(env);
  const sym = normalizeSymbol(symbolOverride || state.activeSymbol);
  const spec = getSymbolSpec(sym);
  const evalObj = getSymbolEval(sym);
  const entryPrice = getCurrentPrice(sym);

  if (side === "SKIP") {
    acc.journal.unshift({
      id: `skip_${Date.now()}`,
      env: acc.env,
      pair: sym,
      timeframe: tfLabel,
      side: "SKIP",
      lot: 0,
      entry: entryPrice,
      slPips: 0,
      tpPips: 0,
      pips: 0,
      score: Number(scoreOverride ?? evalObj.score ?? 50),
      r: 0,
      profitUsd: 0,
      date: getTodayIsoWib(),
      time: getNowTimeWib(),
    });
    saveStateToDisk();
    return { ok: true, opened: 0 };
  }

  const guard = checkGuards(acc, sym);
  if (guard.blocked) {
    writeVpsLog("WARN", "GUARD_BLOCK", `[${acc.env.toUpperCase()}] [${sym}] Entry ${side} ditahan: ${guard.reason}`, { mode: sourceMode });
    return { ok: false, blocked: true, reason: guard.reason };
  }

  const cfg = acc.riskConfig;
  const maxOpen = Number(cfg.maxOpenTrades || 10);
  const availableSlots = Math.max(0, maxOpen - acc.openPositions.length);
  if (availableSlots <= 0) {
    return { ok: false, blocked: true, reason: `Max Posisi Aktif (${maxOpen})` };
  }

  const entriesCount = Math.min(
    availableSlots,
    Math.max(1, Number(customEntries ?? cfg.entriesPerSignal ?? 2))
  );
  const slPips = Math.max(0.5, Number(cfg.slPipsDefault ?? spec.defaultSlPips));
  const tpPips = Number((slPips * Number(cfg.rrTarget || 1.5)).toFixed(1));
  const lot = computeLot(acc, sym, slPips);
  const score = Number(scoreOverride ?? evalObj.score ?? 75);

  const slDelta = slPips / spec.pipsPerPoint;
  const tpDelta = tpPips / spec.pipsPerPoint;
  const slPrice = side === "BUY" ? entryPrice - slDelta : entryPrice + slDelta;
  const tpPrice = side === "BUY" ? entryPrice + tpDelta : entryPrice - tpDelta;

  const created = [];
  for (let i = 1; i <= entriesCount; i++) {
    const pos = {
      id: `pos_${acc.env}_${sym.replace("/", "")}_${Date.now()}_${i}_${Math.floor(Math.random() * 1000)}`,
      env: acc.env,
      pair: sym,
      leg: entriesCount > 1 ? `Leg ${i}/${entriesCount}` : "Single",
      timeframe: tfLabel,
      side,
      lot,
      entry: Number(entryPrice.toFixed(2)),
      slCurrent: Number(slPrice.toFixed(2)),
      tp: Number(tpPrice.toFixed(2)),
      slPips,
      tpPips,
      score,
      floatingUsd: 0,
      floatingR: 0,
      lockStatus: "ACTIVE",
      openedAt: new Date().toISOString(),
    };

    if (EXECUTION_MODE === "metaapi" && sourceMode !== "AUTO_M1_SIM") {
      try {
        const execInfo = await dispatchToExecutor(acc, pos);
        if (execInfo?.note) pos.brokerNote = execInfo.note;
      } catch (err) {
        writeVpsLog("ERROR", "EXECUTOR", `Gagal kirim order ke MetaApi (${acc.env} ${sym}): ${err.message}`);
      }
    }

    acc.openPositions.push(pos);
    created.push(pos);
  }

  state.evalBySymbol[sym] = {
    ...evalObj,
    symbol: sym,
    timeframe: tfLabel,
    side,
    price: entryPrice,
    score,
    decision: score >= MIN_AI_SCORE ? "VALID" : "CAUTION",
  };

  saveStateToDisk();
  writeVpsLog("INFO", "OPEN_POS", `[${acc.env.toUpperCase()}] [${sym}] Membuka ${created.length} posisi ${side} (${sourceMode})`, {
    entry: Number(entryPrice.toFixed(2)),
    lot,
    slPips,
    tpPips,
    score,
    feed: liveFeedSourceBySymbol[sym],
  });
  return { ok: true, opened: created.length, positions: created };
}

function applyIncomingPrice(newPrice, sourceName = "MT5_XAU_LIVE", symbol = "XAU/USD") {
  const sym = normalizeSymbol(symbol);
  const numericPrice = Number(newPrice);
  if (!Number.isFinite(numericPrice) || numericPrice <= 10) return;

  const bars = getSymbolBars(sym);
  const prevPrice = getCurrentPrice(sym);
  const cleanPrice = Number(numericPrice.toFixed(2));
  state.prices[sym] = cleanPrice;
  liveFeedSourceBySymbol[sym] = sourceName;

  if (sourceName !== "SIMULATION" && sourceName !== "MICRO_TICK") {
    lastExternalLiveAt[sym] = Date.now();
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const currentMinuteSec = Math.floor(nowSec / 60) * 60;
  const lastBar = bars[bars.length - 1];

  if (!lastBar || lastBar.time < currentMinuteSec) {
    bars.push({
      time: currentMinuteSec,
      open: prevPrice,
      high: Number(Math.max(prevPrice, cleanPrice).toFixed(2)),
      low: Number(Math.min(prevPrice, cleanPrice).toFixed(2)),
      close: cleanPrice,
    });
    if (bars.length > 200) bars.shift();
  } else {
    lastBar.close = cleanPrice;
    lastBar.high = Number(Math.max(lastBar.high, cleanPrice).toFixed(2));
    lastBar.low = Number(Math.min(lastBar.low, cleanPrice).toFixed(2));
  }

  const evalM1 = evaluateM1ScalpSetup(sym, bars, cleanPrice);
  state.evalBySymbol[sym] = evalM1;

  if (sym === state.activeSymbol) {
    for (const envName of ["demo", "real"]) {
      const acc = getAccount(envName);
      const mt5SymRecent = Date.now() - (lastMt5SymbolTickAt[sym] || 0) < 10000;
      const mt5Recent = Date.now() - (lastMt5HeartbeatAt[envName] || 0) < 10000;
      if (
        !mt5SymRecent &&
        !mt5Recent &&
        acc.isAutoExec &&
        !acc.isPaused &&
        acc.openPositions.length === 0 &&
        Date.now() - Number(acc.lastAutoSignalAt || 0) >= 45000
      ) {
        const guard = checkGuards(acc, sym);
        if (!guard.blocked && evalM1.decision === "VALID" && evalM1.score >= MIN_AI_SCORE) {
          acc.lastAutoSignalAt = Date.now();
          openSignalPositions(envName, evalM1.side, "M1", evalM1.score, null, "AUTO_M1", sym);
        }
      }
    }
  }

  monitorAllAccountsPositions();
}

/* ================= FINNHUB / TWELVEDATA REALTIME WEBSOCKET + REST BACKUP ================= */
function mapProviderSymbolToInternal(rawSymbol) {
  const clean = String(rawSymbol || "").trim().toUpperCase();
  if (clean.includes("BTC") || clean === SYMBOL_SPECS["BTC/USD"].finnhubSymbol.toUpperCase()) {
    return "BTC/USD";
  }
  if (clean.includes("XAU") || clean.includes("GOLD") || clean === SYMBOL_SPECS["XAU/USD"].finnhubSymbol.toUpperCase()) {
    return "XAU/USD";
  }
  return normalizeSymbol(clean);
}

function connectRealtimePriceWebSocket() {
  if (!LIVE_PRICE_API_KEY || isShuttingDown) return;
  if (typeof globalThis.WebSocket !== "function") {
    writeVpsLog("WARN", "PRICE_WS", "Native WebSocket tidak tersedia di runtime ini, mengandalkan REST/MT5 feed");
    return;
  }

  if (priceWs) {
    try { priceWs.close(); } catch {}
    priceWs = null;
  }
  if (wsPingTimer) {
    clearInterval(wsPingTimer);
    wsPingTimer = null;
  }

  const useTwelveData = LIVE_PRICE_PROVIDER === "twelvedata";
  const wsUrl = useTwelveData
    ? `wss://ws.twelvedata.com/v1/quotes/price?apikey=${encodeURIComponent(LIVE_PRICE_API_KEY)}`
    : `wss://ws.finnhub.io?token=${encodeURIComponent(LIVE_PRICE_API_KEY)}`;

  const fhXau = SYMBOL_SPECS["XAU/USD"].finnhubSymbol;
  const fhBtc = SYMBOL_SPECS["BTC/USD"].finnhubSymbol;

  writeVpsLog(
    "INFO",
    "PRICE_WS",
    useTwelveData
      ? "Menghubungkan ke Twelve Data WebSocket (XAU/USD & BTC/USD)..."
      : `Menghubungkan ke Finnhub Real-Time WebSocket (${fhXau} & ${fhBtc})...`
  );

  const ws = new globalThis.WebSocket(wsUrl);
  priceWs = ws;

  ws.addEventListener("open", () => {
    writeVpsLog("INFO", "PRICE_WS", "WebSocket terhubung, mengirim subscribe simbol...");
    try {
      if (useTwelveData) {
        ws.send(JSON.stringify({
          action: "subscribe",
          params: { symbols: "XAU/USD,BTC/USD" },
        }));
      } else {
        for (const subSym of [fhXau, fhBtc]) {
          ws.send(JSON.stringify({ type: "subscribe", symbol: subSym }));
        }
      }
    } catch {}

    if (useTwelveData) {
      wsPingTimer = setInterval(() => {
        if (ws.readyState === 1) {
          try {
            ws.send(JSON.stringify({ action: "heartbeat" }));
          } catch {}
        }
      }, 8000);
    }
  });

  ws.addEventListener("message", (event) => {
    const activeAcc = getAccount(state.activeEnv);
    if (activeAcc.isPaused) return;

    try {
      const rawText = typeof event.data === "string" ? event.data : Buffer.from(event.data).toString("utf8");
      const msg = JSON.parse(rawText);

      if (useTwelveData) {
        if (msg.event === "price" && msg.price !== undefined && !Number.isNaN(Number(msg.price))) {
          const sym = normalizeSymbol(msg.symbol || state.activeSymbol);
          if (sym === "XAU/USD" && Date.now() - (lastMt5SymbolTickAt["XAU/USD"] || 0) < 10000) return;
          lastWsTickAt[sym] = Date.now();
          applyIncomingPrice(Number(msg.price), "TWELVEDATA_WS", sym);
        }
        return;
      }

      if (msg.type === "trade" && Array.isArray(msg.data) && msg.data.length > 0) {
        const latestBySym = {};
        for (const tick of msg.data) {
          if (tick && tick.p !== undefined && !Number.isNaN(Number(tick.p))) {
            const sym = mapProviderSymbolToInternal(tick.s);
            const tickTime = Number(tick.t || 0);
            if (!latestBySym[sym] || tickTime >= latestBySym[sym].t) {
              latestBySym[sym] = { price: Number(tick.p), t: tickTime };
            }
          }
        }
        for (const [sym, info] of Object.entries(latestBySym)) {
          if (sym === "XAU/USD" && Date.now() - (lastMt5SymbolTickAt["XAU/USD"] || 0) < 10000) continue;
          lastWsTickAt[sym] = Date.now();
          applyIncomingPrice(info.price, "FINNHUB_WS", sym);
        }
      }
    } catch (err) {
      writeVpsLog("ERROR", "PRICE_WS", "Gagal parse pesan WebSocket harga", { error: err.message });
    }
  });

  ws.addEventListener("close", (event) => {
    if (wsPingTimer) {
      clearInterval(wsPingTimer);
      wsPingTimer = null;
    }
    if (!isShuttingDown) {
      writeVpsLog("WARN", "PRICE_WS", `WebSocket tertutup (${event?.code || 0}), reconnect dalam 2 detik`);
      wsReconnectTimer = setTimeout(connectRealtimePriceWebSocket, 2000);
    }
  });

  ws.addEventListener("error", () => {
    writeVpsLog("WARN", "PRICE_WS", "Koneksi WebSocket menemui kendala");
  });
}

async function fetchRealtimeRestBackup() {
  if (!LIVE_PRICE_API_KEY) return;
  const activeAcc = getAccount(state.activeEnv);
  if (activeAcc.isPaused) return;

  const sym = normalizeSymbol(state.activeSymbol);
  if (sym === "XAU/USD" && Date.now() - (lastMt5SymbolTickAt["XAU/USD"] || 0) < 10000) return;

  const spec = getSymbolSpec(sym);
  if (Date.now() - (lastWsTickAt[sym] || 0) < 1500) return;

  try {
    const useTwelveData = LIVE_PRICE_PROVIDER === "twelvedata";
    const endpoint = useTwelveData
      ? `https://api.twelvedata.com/price?symbol=${encodeURIComponent(sym)}&apikey=${encodeURIComponent(LIVE_PRICE_API_KEY)}`
      : `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(spec.finnhubSymbol)}&token=${encodeURIComponent(LIVE_PRICE_API_KEY)}`;

    const res = await fetch(endpoint);
    if (!res.ok) return;
    const data = await res.json();
    const rawPrice = useTwelveData ? data?.price : data?.c;

    if (rawPrice !== undefined && Number(rawPrice) > 0 && !Number.isNaN(Number(rawPrice))) {
      applyIncomingPrice(Number(rawPrice), useTwelveData ? "TWELVEDATA_REST" : "FINNHUB_REST", sym);
    }
  } catch (err) {
    writeVpsLog("ERROR", "PRICE_REST", `Gagal mengambil harga REST ${sym}`, { error: err.message });
  }
}

function advanceMarketTick() {
  const activeAcc = getAccount(state.activeEnv);
  if (activeAcc.isPaused) return;

  for (const sym of ["XAU/USD", "BTC/USD"]) {
    const spec = getSymbolSpec(sym);
    const mt5SymRecent = Date.now() - (lastMt5SymbolTickAt[sym] || 0) < 10000;
    const mt5Recent = Date.now() - (lastMt5HeartbeatAt[activeAcc.env] || 0) < 10000 && sym === state.activeSymbol;
    const freshExternalTick = Date.now() - (lastExternalLiveAt[sym] || 0) < 4000;

    if (!mt5SymRecent && !mt5Recent && !freshExternalTick) {
      const prevPrice = getCurrentPrice(sym);
      const microStep = Math.sin(Date.now() / 1600) * (spec.simStep * 0.6) + (Math.random() - 0.5) * spec.simStep;
      const nextPrice = Number(Math.max(10, prevPrice + microStep).toFixed(2));
      applyIncomingPrice(nextPrice, LIVE_PRICE_API_KEY ? "MICRO_TICK" : "SIMULATION", sym);
    }
  }
  monitorAllAccountsPositions();
}

function resolveRequestEnv(req, parsedUrl, body = null) {
  const candidate =
    body?.env ||
    body?.accountEnv ||
    parsedUrl.searchParams.get("env") ||
    req.headers["x-account-env"] ||
    state.activeEnv ||
    "demo";
  return normalizeEnv(candidate);
}

function resolveRequestSymbol(req, parsedUrl, body = null) {
  const candidate =
    body?.symbol ||
    parsedUrl.searchParams.get("symbol") ||
    req.headers["x-symbol"] ||
    state.activeSymbol ||
    "XAU/USD";
  return normalizeSymbol(candidate);
}

function buildStateResponsePayload(env, tf = "1", symbolOverride = null) {
  const targetEnv = normalizeEnv(env);
  const targetSym = normalizeSymbol(symbolOverride || state.activeSymbol || "XAU/USD");
  const spec = getSymbolSpec(targetSym);
  const acc = getAccount(targetEnv);
  const sess = getSessionStatusWib(targetSym);
  const currentPrice = getCurrentPrice(targetSym);
  const bars = getSymbolBars(targetSym);
  const aiEvaluation = getSymbolEval(targetSym);
  const currentSpreadPips = Number(acc.spreadBySymbol?.[targetSym] ?? spec.defaultSpreadPips);

  const mt5SymConnected = Date.now() - (lastMt5SymbolTickAt[targetSym] || 0) < 12000;
  const mt5Connected = mt5SymConnected || Date.now() - (lastMt5HeartbeatAt[targetEnv] || 0) < 12000;
  const isLiveFeedActive =
    mt5Connected || (Boolean(LIVE_PRICE_API_KEY) && Date.now() - (lastExternalLiveAt[targetSym] || 0) < 15000);

  const flatState = {
    broker: "exness",
    brokerEnv: targetEnv,
    activeEnv: state.activeEnv,
    symbol: targetSym,
    activeSymbol: state.activeSymbol,
    availableSymbols: Object.keys(SYMBOL_SPECS),
    symbolSpec: spec,
    prices: state.prices,
    executionMode: EXECUTION_MODE,
    isAutoExec: acc.isAutoExec,
    isPaused: acc.isPaused,
    syncBalanceFromBroker: acc.syncBalanceFromBroker !== false,
    initialBalance: acc.initialBalance,
    balance: acc.balance,
    equity: acc.equity ?? acc.balance,
    currentSpreadPips,
    brokerAccount: acc.brokerAccount,
    riskConfig: acc.riskConfig,
    sessionConfig: state.sessionConfig,
    newsConfig: state.newsConfig,
    aiEvaluation,
    openPositions: acc.openPositions,
    journal: acc.journal,
    livePrice: currentPrice,
  };

  return {
    ok: true,
    tf,
    broker: "exness",
    env: targetEnv,
    symbol: targetSym,
    availableSymbols: Object.keys(SYMBOL_SPECS),
    symbolSpec: spec,
    mt5Connected,
    liveFeedActive: isLiveFeedActive,
    liveFeedSource: liveFeedSourceBySymbol[targetSym] || "SIMULATION",
    livePrice: currentPrice,
    marketCondition: {
      bias: aiEvaluation?.side === "SELL" ? "M1 Bearish / Sell" : "M1 Bullish / Buy",
      session: sess.label,
      newsStatus: state.newsConfig?.enabled ? "GUARD ON" : "NONE",
    },
    bars,
    state: flatState,
  };
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Broker-Name, X-Account-Env, X-Symbol, X-Bridge-Token",
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString("utf8");
      if (body.length > 5 * 1024 * 1024) {
        reject(new Error("Payload terlalu besar"));
      }
    });
    req.on("end", () => {
      if (!body.trim()) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error("JSON tidak valid"));
      }
    });
    req.on("error", reject);
  });
}

function serveStaticFile(res, filePath, contentType) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    res.writeHead(200, { "Content-Type": contentType });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = parsedUrl.pathname;

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Broker-Name, X-Account-Env, X-Symbol, X-Bridge-Token",
    });
    res.end();
    return;
  }

  if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
    return serveStaticFile(res, path.join(__dirname, "index.html"), "text/html; charset=utf-8");
  }
  if (req.method === "GET" && pathname === "/style.css") {
    return serveStaticFile(res, path.join(__dirname, "style.css"), "text/css; charset=utf-8");
  }
  if (req.method === "GET" && pathname === "/app.js") {
    return serveStaticFile(res, path.join(__dirname, "app.js"), "application/javascript; charset=utf-8");
  }

  try {
    if (req.method === "POST" && pathname === "/api/login") {
      const body = await readJsonBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      if (email === TERMINAL_EMAIL && password === TERMINAL_PASSWORD) {
        writeVpsLog("INFO", "AUTH", `Login berhasil: ${email}`);
        return sendJson(res, 200, { ok: true, user: email });
      }
      writeVpsLog("WARN", "AUTH", `Percobaan login gagal: ${email || "(kosong)"}`);
      return sendJson(res, 401, { ok: false, message: "Email atau password salah" });
    }

    if (req.method === "POST" && pathname === "/api/symbol") {
      const body = await readJsonBody(req);
      const targetEnv = resolveRequestEnv(req, parsedUrl, body);
      const nextSym = resolveRequestSymbol(req, parsedUrl, body);
      const applyDefaults = body.applyRecommendedRisk !== false;

      switchActiveSymbol(nextSym, applyDefaults);
      saveStateToDisk();
      writeVpsLog("INFO", "SYMBOL_SWITCH", `Simbol aktif diubah ke ${nextSym}`, {
        env: targetEnv,
        price: getCurrentPrice(nextSym),
        applyDefaults,
      });
      return sendJson(res, 200, buildStateResponsePayload(targetEnv, parsedUrl.searchParams.get("tf") || "1", nextSym));
    }

    if (req.method === "POST" && pathname === "/api/broker/account") {
      const body = await readJsonBody(req);
      const targetEnv = resolveRequestEnv(req, parsedUrl, body);
      state.activeEnv = targetEnv;
      const acc = getAccount(targetEnv);

      if (typeof body.syncBalanceFromBroker === "boolean") {
        acc.syncBalanceFromBroker = body.syncBalanceFromBroker;
        acc.brokerAccount.syncBalanceFromBroker = body.syncBalanceFromBroker;
      }
      if (body.balance !== undefined && !Number.isNaN(Number(body.balance))) {
        applyBrokerBalanceSync(acc, Number(body.balance), body.equity);
      }

      saveStateToDisk();
      writeVpsLog("INFO", "BROKER_ENV", `Akun Exness aktif diubah ke ${targetEnv.toUpperCase()}`, {
        balance: acc.balance,
        syncBalanceFromBroker: acc.syncBalanceFromBroker,
      });
      return sendJson(res, 200, buildStateResponsePayload(targetEnv, parsedUrl.searchParams.get("tf") || "1"));
    }

    if (req.method === "GET" && pathname === "/api/state") {
      const tf = parsedUrl.searchParams.get("tf") || "1";
      const targetEnv = resolveRequestEnv(req, parsedUrl);
      const querySym = parsedUrl.searchParams.get("symbol");
      if (querySym && normalizeSymbol(querySym) !== state.activeSymbol) {
        switchActiveSymbol(querySym, false);
      }
      return sendJson(res, 200, buildStateResponsePayload(targetEnv, tf, state.activeSymbol));
    }

    if (req.method === "GET" && pathname === "/api/logs") {
      const linesLimit = Math.min(200, Math.max(10, Number(parsedUrl.searchParams.get("lines") || 80)));
      if (!fs.existsSync(LOG_FILE_PATH)) {
        return sendJson(res, 200, { ok: true, lines: [], logFile: LOG_FILE_PATH });
      }
      const raw = fs.readFileSync(LOG_FILE_PATH, "utf8");
      const allLines = raw.split(/\r?\n/).filter(Boolean);
      return sendJson(res, 200, {
        ok: true,
        logFile: LOG_FILE_PATH,
        lines: allLines.slice(-linesLimit),
      });
    }

    if (req.method === "POST" && pathname === "/api/settings") {
      const body = await readJsonBody(req);
      const targetEnv = resolveRequestEnv(req, parsedUrl, body);
      state.activeEnv = targetEnv;
      const acc = getAccount(targetEnv);

      if (body.symbol) {
        switchActiveSymbol(body.symbol, Boolean(body.applyRecommendedRisk));
      }
      const activeSym = state.activeSymbol;

      if (body.riskConfig) {
        acc.riskConfig = { ...acc.riskConfig, ...body.riskConfig };
      }
      if (body.sessionConfig) {
        state.sessionConfig = { ...state.sessionConfig, ...body.sessionConfig };
      }
      if (body.newsConfig) {
        state.newsConfig = { ...state.newsConfig, ...body.newsConfig };
      }
      if (typeof body.syncBalanceFromBroker === "boolean") {
        acc.syncBalanceFromBroker = body.syncBalanceFromBroker;
        acc.brokerAccount.syncBalanceFromBroker = body.syncBalanceFromBroker;
      }
      if (body.initialBalance !== undefined && !Number.isNaN(Number(body.initialBalance))) {
        const nextInit = Math.max(1, Number(body.initialBalance));
        acc.initialBalance = nextInit;
        const totalClosedUsd = (acc.journal || [])
          .filter((j) => j.side !== "SKIP")
          .reduce((sum, j) => sum + Number(j.profitUsd || 0), 0);
        if (body.rebaseBalanceToInitial || acc.syncBalanceFromBroker === false || Math.abs(acc.balance - nextInit) > nextInit * 20) {
          acc.balance = Number((nextInit + totalClosedUsd).toFixed(2));
        }
      }
      if (body.currentSpreadPips !== undefined && !Number.isNaN(Number(body.currentSpreadPips))) {
        acc.spreadBySymbol[activeSym] = Number(body.currentSpreadPips);
      }

      saveStateToDisk();
      writeVpsLog("INFO", "SETTINGS", `[${targetEnv.toUpperCase()}] [${activeSym}] Konfigurasi disimpan`, {
        initialBalance: acc.initialBalance,
        balance: acc.balance,
        tpUsd: acc.riskConfig.quickCloseUsd,
        slPips: acc.riskConfig.slPipsDefault,
      });
      return sendJson(res, 200, buildStateResponsePayload(targetEnv, "1", activeSym));
    }

    if (req.method === "POST" && pathname === "/api/mode") {
      const body = await readJsonBody(req);
      const targetEnv = resolveRequestEnv(req, parsedUrl, body);
      const acc = getAccount(targetEnv);

      if (typeof body.isAutoExec === "boolean") acc.isAutoExec = body.isAutoExec;
      if (typeof body.isPaused === "boolean") acc.isPaused = body.isPaused;
      saveStateToDisk();
      writeVpsLog("INFO", "MODE", `[${targetEnv.toUpperCase()}] Mode eksekusi diubah`, {
        isAutoExec: acc.isAutoExec,
        isPaused: acc.isPaused,
      });
      return sendJson(res, 200, buildStateResponsePayload(targetEnv, "1"));
    }

    if (req.method === "POST" && pathname === "/api/trade/manual") {
      const body = await readJsonBody(req);
      const targetEnv = resolveRequestEnv(req, parsedUrl, body);
      const targetSym = resolveRequestSymbol(req, parsedUrl, body);
      const action = String(body.action || "BUY").toUpperCase();
      const tfLabel = String(body.timeframe || "M1").toUpperCase();
      const result = await openSignalPositions(targetEnv, action, tfLabel, null, null, "MANUAL", targetSym);
      if (!result.ok) {
        return sendJson(res, 400, { ok: false, message: result.reason || "Order ditolak", ...buildStateResponsePayload(targetEnv, "1", targetSym) });
      }
      return sendJson(res, 200, { ok: true, opened: result.opened, ...buildStateResponsePayload(targetEnv, "1", targetSym) });
    }

    if (req.method === "POST" && pathname === "/api/trade/close") {
      const body = await readJsonBody(req);
      const targetEnv = resolveRequestEnv(req, parsedUrl, body);
      const acc = getAccount(targetEnv);
      const targetId = body.id;

      if (targetId === "ALL") {
        for (const pos of acc.openPositions) {
          const sym = normalizeSymbol(pos.pair || state.activeSymbol);
          const currentPrice = getCurrentPrice(sym);
          const { pips, floatingUsd } = calcFloatingMetrics(acc, pos, currentPrice);
          closeSinglePositionToJournal(acc, pos, currentPrice, pips, floatingUsd, "MANUAL_CLOSE_ALL");
        }
        acc.openPositions = [];
      } else {
        const idx = acc.openPositions.findIndex((p) => p.id === targetId);
        if (idx === -1) {
          return sendJson(res, 404, { ok: false, message: "Posisi tidak ditemukan", ...buildStateResponsePayload(targetEnv, "1") });
        }
        const [pos] = acc.openPositions.splice(idx, 1);
        const sym = normalizeSymbol(pos.pair || state.activeSymbol);
        const currentPrice = getCurrentPrice(sym);
        const { pips, floatingUsd } = calcFloatingMetrics(acc, pos, currentPrice);
        closeSinglePositionToJournal(acc, pos, currentPrice, pips, floatingUsd, "MANUAL_CLOSE");
      }

      saveStateToDisk();
      return sendJson(res, 200, buildStateResponsePayload(targetEnv, "1"));
    }

    if (req.method === "POST" && pathname === "/api/journal/reset") {
      const body = await readJsonBody(req);
      const targetEnv = resolveRequestEnv(req, parsedUrl, body);
      const acc = getAccount(targetEnv);
      const initBal = Number(acc.initialBalance || 100);
      acc.journal = [];
      acc.openPositions = [];
      acc.balance = initBal;
      acc.equity = initBal;
      saveStateToDisk();
      writeVpsLog("WARN", "JOURNAL_RESET", `[${targetEnv.toUpperCase()}] Jurnal dan posisi aktif direset`, { balance: initBal });
      return sendJson(res, 200, { ok: true, message: "Jurnal dan posisi berhasil direset", ...buildStateResponsePayload(targetEnv, "1") });
    }

    if (req.method === "POST" && pathname === "/api/import-backtest") {
      const body = await readJsonBody(req);
      const targetEnv = resolveRequestEnv(req, parsedUrl, body);
      const acc = getAccount(targetEnv);
      const trades = Array.isArray(body.trades) ? body.trades : [];
      const replaceExisting = Boolean(body.replaceExisting);

      const normalized = trades.map((t, idx) => {
        const sym = normalizeSymbol(t.pair || state.activeSymbol);
        return {
          id: t.id || `bt_${targetEnv}_${Date.now()}_${idx}`,
          env: targetEnv,
          pair: sym,
          timeframe: String(t.timeframe || "M1").toUpperCase(),
          side: String(t.side || "BUY").toUpperCase(),
          lot: Number(t.lot || 0.01),
          entry: Number(t.entry || getCurrentPrice(sym)),
          slPips: Number(t.slPips || 10),
          tpPips: Number(t.tpPips || 15),
          pips: Number(t.pips || 0),
          score: Number(t.score || 75),
          r: Number(t.r || 0),
          profitUsd: Number(t.profitUsd ?? 0),
          date: t.date || getTodayIsoWib(),
          time: t.time || getNowTimeWib(),
        };
      });

      acc.journal = replaceExisting ? normalized : [...normalized, ...acc.journal];
      saveStateToDisk();
      writeVpsLog("INFO", "IMPORT_BT", `[${targetEnv.toUpperCase()}] Mengimpor ${normalized.length} data backtest`, { replaceExisting });
      return sendJson(res, 200, { ok: true, importedCount: normalized.length, ...buildStateResponsePayload(targetEnv, "1") });
    }

    if (req.method === "POST" && (pathname === "/api/mt5/heartbeat" || pathname === "/api/mt5/tick")) {
      const body = await readJsonBody(req);

      if (MT5_BRIDGE_TOKEN) {
        const incomingToken = String(req.headers["x-bridge-token"] || body.token || "").trim();
        if (incomingToken !== MT5_BRIDGE_TOKEN) {
          return sendJson(res, 401, { ok: false, message: "Bridge token tidak valid" });
        }
      }

      const targetEnv = resolveRequestEnv(req, parsedUrl, body);
      const targetSym = resolveRequestSymbol(req, parsedUrl, body);
      const acc = getAccount(targetEnv);
      lastMt5HeartbeatAt[targetEnv] = Date.now();
      lastMt5SymbolTickAt[targetSym] = Date.now();

      if (body.spreadPips !== undefined && !Number.isNaN(Number(body.spreadPips))) {
        acc.spreadBySymbol[targetSym] = Number(body.spreadPips);
      }
      if (body.balance !== undefined && !Number.isNaN(Number(body.balance))) {
        applyBrokerBalanceSync(acc, Number(body.balance), body.equity);
      }
      if (body.price !== undefined && !Number.isNaN(Number(body.price))) {
        const feedLabel = String(body.source || (targetSym === "XAU/USD" ? "MT5_XAU_LIVE" : `MT5_${targetEnv.toUpperCase()}`)).trim();
        applyIncomingPrice(Number(body.price), feedLabel, targetSym);
      } else {
        monitorAllAccountsPositions();
      }
      saveStateToDisk();

      return sendJson(res, 200, {
        ok: true,
        broker: "exness",
        env: targetEnv,
        symbol: targetSym,
        feedSource: liveFeedSourceBySymbol[targetSym],
        balance: acc.balance,
        equity: acc.equity,
        livePrice: getCurrentPrice(targetSym),
        aiEvaluation: getSymbolEval(targetSym),
      });
    }

    return sendJson(res, 404, { ok: false, message: "Endpoint tidak ditemukan" });
  } catch (err) {
    writeVpsLog("ERROR", "HTTP_SERVER", err.message || "Internal Server Error", { path: pathname });
    return sendJson(res, 500, { ok: false, message: err.message || "Internal Server Error" });
  }
});

loadStateFromDisk();
writeVpsLog("INFO", "BOOT", `Server berjalan di port ${PORT}`, {
  broker: "exness",
  stateFile: STATE_FILE_PATH,
  activeSymbol: state.activeSymbol,
  executionMode: EXECUTION_MODE,
  feedProvider: LIVE_PRICE_PROVIDER,
  feedKeyConfigured: Boolean(LIVE_PRICE_API_KEY),
  minAiScore: MIN_AI_SCORE,
  logFile: LOG_FILE_PATH,
});

if (LIVE_PRICE_API_KEY) {
  connectRealtimePriceWebSocket();
  fetchRealtimeRestBackup();
  setInterval(fetchRealtimeRestBackup, LIVE_POLL_INTERVAL_MS);
}
setInterval(advanceMarketTick, 800);

process.on("SIGTERM", () => {
  isShuttingDown = true;
  if (wsPingTimer) clearInterval(wsPingTimer);
  if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
  if (priceWs) {
    try { priceWs.close(); } catch {}
  }
});

server.listen(PORT, "0.0.0.0", () => {
  writeVpsLog("INFO", "HTTP_LISTEN", `Mendengarkan koneksi di 0.0.0.0:${PORT}`);
});
