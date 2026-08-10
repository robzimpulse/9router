import { describe, expect, it } from "vitest";
import { filterModelsToContextWindow, COMBO_OUTPUT_ALLOWANCE, COMBO_CONTEXT_BUFFER } from "../../open-sse/services/combo.js";

// Small body -> ~small input estimate.
const smallBody = { messages: [{ role: "user", content: "hello" }] };
// ~920K chars -> ~230K estimated input tokens -> budget ~250K.
// Fits a 272K window, does NOT fit a 200K window.
const midBody = { messages: [{ role: "user", content: "x".repeat(920_000) }] };

describe("filterModelsToContextWindow", () => {
  it("keeps all members when the request fits every known window", () => {
    const models = ["cx/gpt-5.6-luna", "glm/glm-4.7"]; // 272K / 200K windows
    expect(filterModelsToContextWindow(models, smallBody)).toEqual(models);
  });

  it("skips members whose known window is smaller than the estimate", () => {
    const models = ["cx/gpt-5.6-luna", "glm/glm-4.7"]; // 272K vs 200K
    const out = filterModelsToContextWindow(models, midBody);
    expect(out).not.toContain("glm/glm-4.7");
    expect(out).toContain("cx/gpt-5.6-luna");
  });

  it("returns the original list when every known member is skipped (never empty)", () => {
    const models = ["glm/glm-4.7"]; // 200K window, mid body -> skipped
    expect(filterModelsToContextWindow(models, midBody)).toEqual(models);
  });

  it("keeps members it cannot parse (no provider/model split) eligible", () => {
    const models = ["unknownmodel", "glm/glm-4.7"]; // bare id -> kept; glm -> skipped for mid
    const out = filterModelsToContextWindow(models, midBody);
    expect(out).toContain("unknownmodel");
    expect(out).not.toContain("glm/glm-4.7");
  });

  it("exports the allowance/buffer constants", () => {
    expect(COMBO_OUTPUT_ALLOWANCE).toBe(16000);
    expect(COMBO_CONTEXT_BUFFER).toBe(4096);
  });
});
