import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

// Use a throwaway DATA_DIR so the recorder never touches real user data.
// Must be set BEFORE importing the module (DATA_DIR is bound at import time),
// so this uses dynamic import below the env assignment.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "hr-stats-test-"));
process.env.DATA_DIR = TMP;

const {
  recordCompress,
  getCompressStats,
  flushAggregate,
  resetCompressStatsForTests,
} = await import("../../src/lib/headroom/compressStats.js");

describe("compressStats", () => {
  beforeEach(() => {
    fs.rmSync(path.join(TMP, "headroom"), { recursive: true, force: true });
    resetCompressStatsForTests();
  });

  it("does not record zero-savings compressions", () => {
    expect(recordCompress({ tokens_saved: 0 }, {})).toBe(false);
    expect(getCompressStats().compressions).toBe(0);
  });

  it("records positive-savings with phantom flag per app semantics", () => {
    // 3.9% body shrink < 5% -> phantom (matches app's isHeadroomPhantomSavings)
    expect(recordCompress(
      { tokens_saved: 13758, tokens_before: 351813, tokens_after: 338055, model: "claude" },
      { before: { bodyBytes: 1533406 }, after: { bodyBytes: 1472500 } }
    )).toBe(true);
    // 50% shrink -> not phantom
    expect(recordCompress(
      { tokens_saved: 500, tokens_before: 1000, tokens_after: 500, model: "x" },
      { before: { bodyBytes: 1000 }, after: { bodyBytes: 500 } }
    )).toBe(true);

    const s = getCompressStats();
    expect(s.compressions).toBe(2);
    expect(s.tokensSaved).toBe(14258);
    expect(s.phantomSavings).toBe(1);
    expect(s.last.tokensSaved).toBe(500);
  });

  it("persists aggregate to disk", () => {
    recordCompress(
      { tokens_saved: 100, tokens_before: 1000, tokens_after: 900, model: "m" },
      { before: { bodyBytes: 2000 }, after: { bodyBytes: 1000 } }
    );
    flushAggregate();
    const aggPath = path.join(TMP, "headroom", "compress-stats.json");
    expect(fs.existsSync(aggPath)).toBe(true);
    const reloaded = JSON.parse(fs.readFileSync(aggPath, "utf8"));
    expect(reloaded.compressions).toBe(1);
    expect(reloaded.tokensSaved).toBe(100);
  });
});
