import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../dataDir.js";

// App-side recorder for headroom /v1/compress results.
//
// Why this exists: headroom's `/v1/compress` endpoint (the one 9router calls)
// returns token metrics but never persists them — savings recording only happens
// in headroom's upstream relay handlers (chat/stream/batch). So the proxy's own
// dashboard (/stats, /stats-history) stays at zero even though compression works.
// We record the metrics here and surface them on the token-saver dashboard page.
//
// Storage: one JSON line per compression in DATA_DIR/headroom/compress-stats.jsonl,
// plus a compact aggregate kept in memory and rewritten on each record. Small,
// append-only, no DB dependency. Last 10k lines retained.

const MAX_LINES = 10000;
const HEADROOM_DIR = path.join(DATA_DIR, "headroom");
const STATS_FILE = path.join(HEADROOM_DIR, "compress-stats.jsonl");
const AGG_FILE = path.join(HEADROOM_DIR, "compress-stats.json");

let aggregate = null; // lazy-loaded, cached in-process
let dirty = false;

function ensureDir() {
  fs.mkdirSync(HEADROOM_DIR, { recursive: true });
}

function emptyAggregate() {
  return {
    compressions: 0,
    tokensBefore: 0,
    tokensAfter: 0,
    tokensSaved: 0,
    bytesBefore: 0,
    bytesAfter: 0,
    phantomSavings: 0, // reported token delta but body shrank <5%
    last: null,
    updatedAt: null,
  };
}

export function loadAggregate() {
  if (aggregate) return aggregate;
  try {
    if (fs.existsSync(AGG_FILE)) {
      aggregate = { ...emptyAggregate(), ...JSON.parse(fs.readFileSync(AGG_FILE, "utf8")) };
    }
  } catch {
    /* corrupt aggregate — fall through to empty */
  }
  if (!aggregate) aggregate = emptyAggregate();
  return aggregate;
}

// Record one compress result. Fail-open: never throws, returns false on error.
export function recordCompress(stats, diagnostics) {
  if (!stats || !stats.tokens_saved || stats.tokens_saved <= 0) return false;
  try {
    const now = new Date().toISOString();
    const beforeBytes = diagnostics?.before?.bodyBytes || 0;
    const afterBytes = diagnostics?.after?.bodyBytes || 0;
    // Same semantics as open-sse/rtk/headroom.js isHeadroomPhantomSavings:
    // reported token delta but body shrank <5% (provider may bill near-original).
    // Inlined here to avoid pulling the whole translator stack into a stats lib.
    const phantom =
      beforeBytes > 0 &&
      afterBytes > 0 &&
      afterBytes >= beforeBytes * (1 - 0.05);

    ensureDir();
    const line = JSON.stringify({
      ts: now,
      model: stats.model || "unknown",
      tokensBefore: stats.tokens_before || 0,
      tokensAfter: stats.tokens_after || 0,
      tokensSaved: stats.tokens_saved || 0,
      bytesBefore: beforeBytes,
      bytesAfter: afterBytes,
      phantom,
    });
    fs.appendFileSync(STATS_FILE, `${line}\n`);

    const agg = loadAggregate();
    agg.compressions += 1;
    agg.tokensBefore += stats.tokens_before || 0;
    agg.tokensAfter += stats.tokens_after || 0;
    agg.tokensSaved += stats.tokens_saved || 0;
    agg.bytesBefore += beforeBytes;
    agg.bytesAfter += afterBytes;
    if (phantom) agg.phantomSavings += 1;
    agg.last = { ts: now, model: stats.model || "unknown", tokensSaved: stats.tokens_saved || 0, tokensBefore: stats.tokens_before || 0, tokensAfter: stats.tokens_after || 0 };
    agg.updatedAt = now;
    dirty = true;

    // Trim the log to MAX_LINES (cheap: rewrite when over).
    if (agg.compressions % 100 === 0) trimLog();

    return true;
  } catch {
    return false;
  }
}

function trimLog() {
  try {
    if (!fs.existsSync(STATS_FILE)) return;
    const lines = fs.readFileSync(STATS_FILE, "utf8").split(/\r?\n/).filter(Boolean);
    if (lines.length <= MAX_LINES) return;
    fs.writeFileSync(STATS_FILE, lines.slice(-MAX_LINES).join("\n") + "\n");
  } catch {
    /* ignore */
  }
}

// Flush aggregate to disk. Called after each record synchronously is too hot;
// we persist on a short interval and also on graceful flush.
export function flushAggregate() {
  if (!dirty) return;
  try {
    ensureDir();
    fs.writeFileSync(AGG_FILE, JSON.stringify(loadAggregate(), null, 2));
    dirty = false;
  } catch {
    /* ignore */
  }
}

// Periodic flush timer (keeps the dashboard fresh without a write per request).
export function startFlushInterval() {
  return setInterval(flushAggregate, 3000);
}

export function stopFlushInterval(timer) {
  clearInterval(timer);
  flushAggregate();
}

export function getCompressStats() {
  return loadAggregate();
}

// Test hook: reset in-memory aggregate so tests start clean.
export function resetCompressStatsForTests() {
  aggregate = emptyAggregate();
  dirty = false;
}
