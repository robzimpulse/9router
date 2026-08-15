import { describe, expect, it } from "vitest";
import { toCodexModelsResponse } from "../../src/lib/codexModels.js";

describe("toCodexModelsResponse", () => {
  const openaiList = [
    { id: "coding", object: "model", owned_by: "combo", capabilities: { contextWindow: 1000000, search: false, vision: true } },
    { id: "gpt-5.6-luna", object: "model", owned_by: "combo" }
  ];

  it("wraps entries under the `models` key Codex's ModelsResponse requires", () => {
    const out = toCodexModelsResponse(openaiList);
    expect(Array.isArray(out.models)).toBe(true);
    expect(out.models).toHaveLength(2);
    expect(out.models[0].slug).toBe("coding");
    expect(out.models[0].display_name).toBe("coding");
  });

  it("emits the required ModelInfo fields with Codex-compatible enum spellings", () => {
    const [m] = toCodexModelsResponse(openaiList).models;
    expect(m).toMatchObject({
      supported_reasoning_levels: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]
        .map((effort) => ({ effort, description: effort })),
      shell_type: "default",
      visibility: "list",
      supported_in_api: true,
      priority: 0,
      support_verbosity: false,
      truncation_policy: { mode: "bytes", limit: 10000 },
      supports_parallel_tool_calls: true,
      experimental_supported_tools: [],
      base_instructions: ""
    });
  });

  it("maps capabilities into Codex model fields", () => {
    const [m] = toCodexModelsResponse(openaiList).models;
    // Advertised window is a conservative 80% of the real window so the client
    // compacts before its tokenizer estimate diverges from the upstream count.
    expect(m.context_window).toBe(800000);
    expect(m.max_context_window).toBe(800000);
    expect(m.supports_search_tool).toBe(false);
    expect(m.supports_image_detail_original).toBe(true);
  });

  it("defaults context window when capabilities are absent", () => {
    const [m] = toCodexModelsResponse(openaiList).models.slice(1);
    expect(m.context_window).toBe(160000);
    expect(m.supports_search_tool).toBe(false);
  });
});
