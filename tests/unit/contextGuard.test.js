import { describe, expect, it } from "vitest";
import {
  clampBodyToContext,
  computeContextBudget,
  estimateBodyTokens,
} from "../../open-sse/services/contextGuard.js";

describe("contextGuard", () => {
  const caps = { contextWindow: 1000000, maxOutput: 384000 };

  describe("computeContextBudget", () => {
    it("reserves 30% of the window for output + tokenizer divergence", () => {
      expect(computeContextBudget(caps)).toBe(700000);
    });

    it("returns null when no context window is known", () => {
      expect(computeContextBudget({})).toBeNull();
      expect(computeContextBudget({ contextWindow: 0 })).toBeNull();
    });
  });

  describe("estimateBodyTokens", () => {
    it("counts instructions, tools, and message content (chars/3.5)", () => {
      const body = {
        instructions: "x".repeat(350),
        messages: [
          { role: "system", content: "x".repeat(350) },
          { role: "user", content: "x".repeat(3500) },
        ],
      };
      // 4210 string chars (incl. role labels) -> ceil(4210 / 3.5) = 1203
      expect(estimateBodyTokens(body)).toBe(1203);
    });

    it("counts Responses-format input items", () => {
      const body = {
        input: [
          { type: "function_call", name: "read", arguments: "x".repeat(350) },
          { type: "function_call_output", output: "x".repeat(350) },
        ],
      };
      // 738 string chars -> ceil(738 / 3.5) = 211
      expect(estimateBodyTokens(body)).toBe(211);
    });
  });

  describe("clampBodyToContext", () => {
    it("clamps below the hard limit even when the upstream tokenizer runs ~1.38x denser than chars/3.5", () => {
      // Regression: real deepseek-v4-flash failure — upstream counted
      // 1,172,429 tokens for a payload our estimate put at ~850,000
      // (2.54 chars/token actual vs 3.5 assumed). A payload at the old budget
      // would still exceed the 1,048,576 hard limit; the conservative budget
      // must keep the real count under it.
      const body = {
        messages: [
          { role: "system", content: "sys" },
          // ~2,975,000 chars → old estimate ≈ 850,000; real ≈ 1,172,429
          { role: "user", content: "x".repeat(2975000) },
          { role: "user", content: "newest" },
        ],
      };
      const result = clampBodyToContext(body, caps);
      expect(result.trimmed).toBe(true);
      const estAfter = estimateBodyTokens(result.body);
      // Budget is 700,000 estimated; at 1.379x real/est that is ~965k real,
      // safely under the 1,048,576 hard limit.
      expect(estAfter).toBeLessThanOrEqual(computeContextBudget(caps));
      expect(Math.round(estAfter * 1.379)).toBeLessThan(1048576);
    });

    it("is a no-op when the payload fits within budget", () => {
      const body = {
        messages: [
          { role: "system", content: "sys" },
          { role: "user", content: "hello" },
        ],
      };
      const result = clampBodyToContext(body, caps);
      expect(result.trimmed).toBe(false);
      expect(result.dropped).toBe(0);
      expect(result.body).toBe(body);
    });

    it("drops the oldest non-system messages until the payload fits", () => {
      const body = {
        messages: [
          { role: "system", content: "sys" },
          { role: "user", content: "oldest ".repeat(400000) },
          { role: "assistant", content: "middle ".repeat(200000) },
          { role: "user", content: "newest" },
        ],
      };
      const result = clampBodyToContext(body, caps);
      expect(result.trimmed).toBe(true);
      expect(result.dropped).toBeGreaterThan(0);
      // System prompt must survive.
      expect(result.body.messages[0].role).toBe("system");
      // The most recent user turn must survive.
      expect(result.body.messages.at(-1).content).toBe("newest");
      expect(estimateBodyTokens(result.body)).toBeLessThanOrEqual(computeContextBudget(caps));
    });

    it("keeps orphaned tool results out of the leading position", () => {
      const smallCaps = { contextWindow: 300000, maxOutput: 100000 };
      const body = {
        messages: [
          { role: "system", content: "sys" },
          { role: "user", content: "old ".repeat(300000) },
          { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }] },
          { role: "tool", tool_call_id: "c1", content: "result" },
          { role: "user", content: "newest" },
        ],
      };
      const result = clampBodyToContext(body, smallCaps);
      expect(result.trimmed).toBe(true);
      // After trimming, the first non-system message must not be an orphaned tool result.
      const firstNonSystem = result.body.messages.find((m) => m.role !== "system");
      expect(firstNonSystem.role).not.toBe("tool");
      expect(estimateBodyTokens(result.body)).toBeLessThanOrEqual(computeContextBudget(smallCaps));
    });

    it("handles Responses-format input arrays", () => {
      const smallCaps = { contextWindow: 300000, maxOutput: 100000 };
      const body = {
        instructions: "sys",
        input: [
          { type: "message", role: "developer", content: [{ type: "input_text", text: "sys" }] },
          { type: "message", role: "user", content: [{ type: "input_text", text: "old ".repeat(300000) }] },
          { type: "function_call", name: "f", arguments: "{}", call_id: "c1" },
          { type: "function_call_output", output: "result", call_id: "c1" },
          { type: "message", role: "user", content: [{ type: "input_text", text: "newest" }] },
        ],
      };
      const result = clampBodyToContext(body, smallCaps);
      expect(result.trimmed).toBe(true);
      // The most recent user turn must survive.
      const last = result.body.input.at(-1);
      expect(last.type).toBe("message");
      expect(last.role).toBe("user");
      // No orphaned function_call_output at the leading edge (its call was dropped).
      const firstNonSystem = result.body.input.find((it) => it.type !== "message" || it.role !== "developer");
      expect(firstNonSystem.type).not.toBe("function_call_output");
      expect(estimateBodyTokens(result.body)).toBeLessThanOrEqual(computeContextBudget(smallCaps));
    });

    it("does not trim below the final message", () => {
      const body = {
        messages: [
          { role: "user", content: "tiny ".repeat(1000) },
        ],
      };
      const result = clampBodyToContext(body, { contextWindow: 10, maxOutput: 5 });
      expect(result.body.messages).toHaveLength(1);
    });

    it("never empties the conversation when the surviving tail is only tool results", () => {
      const body = {
        messages: [
          { role: "user", content: "old ".repeat(300000) },
          { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }] },
          { role: "tool", tool_call_id: "c1", content: "result" },
        ],
      };
      const result = clampBodyToContext(body, { contextWindow: 300000, maxOutput: 100000 });
      expect(result.trimmed).toBe(true);
      expect(result.body.messages.length).toBeGreaterThan(0);
    });
  });
});
