import { describe, expect, it } from "vitest";
import { aggregateComboCapabilities } from "../../open-sse/providers/capabilities.js";

const cap272 = { vision: true, reasoning: true, contextWindow: 272000, maxOutput: 128000 };
const cap200 = { vision: false, reasoning: true, contextWindow: 200000, maxOutput: 64000 };
const cap1m  = { vision: true, reasoning: true, contextWindow: 1000000, maxOutput: 128000 };

const resolve = (id) => {
  if (id === "cx/gpt-5.6-luna") return cap272;
  if (id === "glm/glm-4.7") return cap200;
  if (id === "cx/gpt-5.4") return cap1m;   // 1M-capable member, mock only
  return null;
};

describe("aggregateComboCapabilities", () => {
  it("intersects boolean caps and takes min contextWindow/maxOutput", () => {
    expect(aggregateComboCapabilities(["cx/gpt-5.6-luna", "glm/glm-4.7"], { resolveCapabilities: resolve }))
      .toEqual({ vision: false, reasoning: true, contextWindow: 200000, maxOutput: 64000 });
  });

  it("returns null when any leaf is unresolvable", () => {
    expect(aggregateComboCapabilities(["cx/gpt-5.6-luna", "custom/my-model"], { resolveCapabilities: resolve }))
      .toBeNull();
  });

  it("resolves nested combos through comboLookup", () => {
    const comboLookup = { "parent": ["child", "glm/glm-4.7"], "child": ["cx/gpt-5.6-luna"] };
    expect(aggregateComboCapabilities(["parent"], { comboLookup, resolveCapabilities: resolve }))
      .toEqual({ vision: false, reasoning: true, contextWindow: 200000, maxOutput: 64000 });
  });

  it("returns null on cycle or empty nested combo", () => {
    const comboLookup = { "a": ["b"], "b": ["a"] };
    expect(aggregateComboCapabilities(["a"], { comboLookup, resolveCapabilities: resolve })).toBeNull();
    expect(aggregateComboCapabilities([], { resolveCapabilities: resolve })).toBeNull();
  });
});
