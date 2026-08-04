// Real Codex CLI requests (OpenAI Responses API: { input:[], instructions }) → providers.
import { describe, it, expect } from "vitest";
import "./registerAll.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

const R2O = (body) => translateRequest(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI, "m", body, true, null, null);
const O2R = (body) => translateRequest(FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES, "m", body, true, null, null);

describe("Codex CLI Responses → OpenAI", () => {
  // openai-responses.js:103 — function_call with empty name skipped, can leave tool_calls: []
  // KNOWN BUG: empty tool_calls array is rejected by OpenAI/Codex
  it.fails("assistant has no empty tool_calls array when all names are empty", () => {
    const out = R2O({
      input: [
        { type: "function_call", call_id: "c1", name: "", arguments: "{}" },
      ],
    });
    const asst = out.messages.find((m) => m.role === "assistant" && m.tool_calls);
    expect(asst?.tool_calls?.length ?? 0, "empty tool_calls[] produced").toBeGreaterThan(0);
  });

  // openai-responses.js:109-110 — arguments passed through without ensuring string type
  // KNOWN BUG
  it.fails("function_call arguments end up as a string", () => {
    const out = R2O({
      input: [{ type: "function_call", call_id: "c1", name: "f", arguments: { a: 1 } }],
    });
    const asst = out.messages.find((m) => m.tool_calls);
    expect(typeof asst.tool_calls[0].function.arguments).toBe("string");
  });

  // openai-responses.js:75-77 — input_image uses file_id as raw url
  // KNOWN BUG
  it.fails("input_image with file_id is not used as a raw url", () => {
    const out = R2O({
      input: [{ type: "message", role: "user", content: [
        { type: "input_image", file_id: "file-abc" },
      ] }],
    });
    const userMsg = out.messages.find((m) => m.role === "user");
    const img = Array.isArray(userMsg?.content) ? userMsg.content.find((c) => c.type === "image_url") : null;
    // A bare file_id is not a valid image URL
    expect(img?.image_url?.url === "file-abc").toBe(false);
  });

  // Interleaved developer/system message between a function_call and its
  // function_call_output must NOT land between the assistant tool_calls message
  // and the tool response — OpenAI Chat Completions rejects that ordering.
  it("keeps tool response adjacent to assistant tool_calls when a developer message is interleaved", () => {
    const out = R2O({
      input: [
        { type: "function_call", call_id: "call_1", name: "exec_command", arguments: "{}" },
        { type: "message", id: "m1", role: "developer", content: [{ type: "input_text", text: "context note" }] },
        { type: "function_call_output", call_id: "call_1", output: "result" },
        { type: "message", role: "user", content: [{ type: "input_text", text: "Continue" }] },
      ],
    });
    // Note: translateRequest → filterToOpenAIFormat normalizes developer→system.
    expect(out.messages.map((m) => m.role)).toEqual(["assistant", "tool", "system", "user"]);
    expect(out.messages[1]).toMatchObject({ role: "tool", tool_call_id: "call_1" });
    // Developer message content preserved (converted to text blocks).
    expect(out.messages[2]).toMatchObject({ role: "system" });
  });

  it("keeps tool response adjacent when a system message is interleaved", () => {
    const out = R2O({
      input: [
        { type: "function_call", call_id: "call_1", name: "exec_command", arguments: "{}" },
        { type: "message", id: "m1", role: "system", content: [{ type: "input_text", text: "rule" }] },
        { type: "function_call_output", call_id: "call_1", output: "result" },
      ],
    });
    expect(out.messages.map((m) => m.role)).toEqual(["assistant", "tool", "system"]);
  });

  // Live failure 2026-08-04: developer message interleaved BETWEEN parallel
  // function_calls (not between call and output). The flush in the
  // FUNCTION_CALL_OUTPUT branch re-emits pendingInterleaved after the FIRST
  // tool result, splitting the parallel results: assistant → tool → system →
  // tool. OpenAI rejects that with "insufficient tool messages following
  // tool_calls message".
  it("keeps BOTH parallel tool responses adjacent when a developer message is interleaved between the calls", () => {
    const out = R2O({
      input: [
        { type: "function_call", call_id: "call_3c56408", name: "exec_command", arguments: "{}" },
        { type: "function_call", call_id: "call_2a1f7b8", name: "exec_command", arguments: "{}" },
        { type: "message", id: "m1", role: "developer", content: [{ type: "input_text", text: "interleaved note" }] },
        { type: "function_call_output", call_id: "call_3c56408", output: "result a" },
        { type: "function_call_output", call_id: "call_2a1f7b8", output: "result b" },
      ],
    });
    expect(out.messages.map((m) => m.role)).toEqual(["assistant", "tool", "tool", "system"]);
    expect(out.messages[1]).toMatchObject({ role: "tool", tool_call_id: "call_3c56408" });
    expect(out.messages[2]).toMatchObject({ role: "tool", tool_call_id: "call_2a1f7b8" });
    expect(out.messages[3]).toMatchObject({ role: "system" });
  });

  it("does not reorder a normal developer message outside a tool call", () => {
    const out = R2O({
      input: [
        { type: "message", id: "m1", role: "developer", content: [{ type: "input_text", text: "top" }] },
        { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
        { type: "function_call", call_id: "call_1", name: "f", arguments: "{}" },
        { type: "function_call_output", call_id: "call_1", output: "ok" },
      ],
    });
    // Note: translateRequest → filterToOpenAIFormat normalizes developer→system.
    expect(out.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
  });
});

describe("OpenAI → Codex Responses (reverse)", () => {
  it("maps developer messages to Responses API instructions", () => {
    const out = O2R({
      messages: [
        { role: "developer", content: "Follow the project rules." },
        { role: "user", content: "Hello" },
      ],
    });

    expect(out.instructions).toBe("Follow the project rules.");
    expect(out.input).toEqual([
      { type: "message", role: "user", content: [{ type: "input_text", text: "Hello" }] },
    ]);
  });

  // openai-responses.js:13 — clampCallId NOT applied on Responses→Chat; but here Chat→Responses must clamp
  it("call_id longer than 64 chars is clamped", () => {
    const longId = "call_" + "x".repeat(80);
    const out = O2R({
      messages: [
        { role: "assistant", content: null, tool_calls: [
          { id: longId, type: "function", function: { name: "f", arguments: "{}" } },
        ] },
        { role: "tool", tool_call_id: longId, content: "ok" },
      ],
    });
    const fc = out.input.find((i) => i.type === "function_call");
    expect(fc.call_id.length).toBeLessThanOrEqual(64);
  });
});
