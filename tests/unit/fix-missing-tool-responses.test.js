// Regression tests for fixMissingToolResponses (open-sse/translator/concerns/toolCall.js).
// OpenAI rejects an assistant message with tool_calls unless every call id is
// answered by an immediately following tool message — including trailing
// assistant tool_calls and partial parallel results.
import { describe, it, expect } from "vitest";
import { fixMissingToolResponses } from "../../open-sse/translator/concerns/toolCall.js";

function assistant(toolCallIds) {
  return {
    role: "assistant",
    tool_calls: toolCallIds.map((id) => ({ id, type: "function", function: { name: "f", arguments: "{}" } })),
  };
}

function toolMessage(id) {
  return { role: "tool", tool_call_id: id, content: "result" };
}

function roles(messages) {
  return messages.map((m) => m.role);
}

function toolCallIds(messages) {
  return messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id);
}

describe("fixMissingToolResponses", () => {
  it("appends empty tool responses when assistant tool_calls is the last message", () => {
    const body = {
      messages: [
        { role: "user", content: "hi" },
        assistant(["call_1", "call_2"]),
      ],
    };
    fixMissingToolResponses(body);
    expect(roles(body.messages)).toEqual(["user", "assistant", "tool", "tool"]);
    expect(toolCallIds(body.messages)).toEqual(["call_1", "call_2"]);
  });

  it("inserts only the missing response for partial parallel results", () => {
    const body = {
      messages: [
        { role: "user", content: "hi" },
        assistant(["call_1", "call_2"]),
        toolMessage("call_1"),
        { role: "user", content: "next" },
      ],
    };
    fixMissingToolResponses(body);
    expect(roles(body.messages)).toEqual(["user", "assistant", "tool", "tool", "user"]);
    expect(body.messages[2]).toEqual(toolMessage("call_1"));
    expect(body.messages[3]).toEqual({ role: "tool", tool_call_id: "call_2", content: "" });
  });

  it("leaves complete parallel results untouched", () => {
    const body = {
      messages: [
        { role: "user", content: "hi" },
        assistant(["call_1", "call_2"]),
        toolMessage("call_1"),
        toolMessage("call_2"),
        { role: "user", content: "done" },
      ],
    };
    const before = JSON.parse(JSON.stringify(body));
    fixMissingToolResponses(body);
    expect(body.messages).toEqual(before.messages);
  });

  it("handles Claude-format tool_use with partial tool_result blocks", () => {
    const body = {
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: [
            { type: "text", text: "calling" },
            { type: "tool_use", id: "call_1", name: "f", input: {} },
            { type: "tool_use", id: "call_2", name: "f", input: {} },
          ],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "call_1", content: "ok" }],
        },
      ],
    };
    fixMissingToolResponses(body);
    expect(toolCallIds(body.messages)).toEqual(["call_2"]);
    expect(body.messages[2].content).toEqual([{ type: "tool_result", tool_use_id: "call_1", content: "ok" }]);
    expect(body.messages[3]).toEqual({ role: "tool", tool_call_id: "call_2", content: "" });
  });

  it("inserts responses before a non-result message following the tool call", () => {
    const body = {
      messages: [
        assistant(["call_1"]),
        { role: "user", content: "why did you call?" },
      ],
    };
    fixMissingToolResponses(body);
    expect(roles(body.messages)).toEqual(["assistant", "tool", "user"]);
  });

  it("returns history without tool calls unchanged", () => {
    const body = {
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
      ],
    };
    const before = JSON.parse(JSON.stringify(body));
    fixMissingToolResponses(body);
    expect(body.messages).toEqual(before.messages);
  });
});
