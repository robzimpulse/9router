import { describe, expect, it } from "vitest";
import { encodeNamespaceToolName, decodeNamespaceToolName } from "../../open-sse/translator/namespaceTools.js";
import { openaiResponsesToOpenAIRequest } from "../../open-sse/translator/request/openai-responses.js";
import { createResponsesApiTransformStream } from "../../open-sse/transformer/responsesTransformer.js";

const NAMESPACE_TOOLS = [{
  type: "namespace",
  name: "multi_agent_v1",
  description: "Tools for spawning and managing sub-agents.",
  tools: [
    { type: "function", name: "spawn_agent", description: "Spawn a sub-agent.", parameters: { type: "object", properties: { message: { type: "string" } }, required: ["message"] } },
    { type: "function", name: "wait_agent", description: "Wait for an agent.", parameters: { type: "object", properties: { agentId: { type: "string" } }, required: ["agentId"] } }
  ]
}];

const makeBody = (input, tools) => ({
  model: "coding",
  stream: true,
  input,
  tools: tools ?? NAMESPACE_TOOLS
});

describe("namespace tool wire-name encoding", () => {
  it("encodes namespace + tool into a chat-completions-safe flat name", () => {
    expect(encodeNamespaceToolName("multi_agent_v1", "spawn_agent")).toBe("multi_agent_v1__spawn_agent");
    expect(encodeNamespaceToolName("mcp__codegraph", "codegraph_explore")).toBe("mcp__codegraph__codegraph_explore");
  });

  it("decodes the flat name back into namespace + name", () => {
    expect(decodeNamespaceToolName("multi_agent_v1__spawn_agent")).toEqual({ namespace: "multi_agent_v1", name: "spawn_agent" });
    // Namespace itself containing "__" (mcp__*) survives: split at LAST separator.
    expect(decodeNamespaceToolName("mcp__codegraph__codegraph_explore")).toEqual({ namespace: "mcp__codegraph", name: "codegraph_explore" });
  });

  it("returns null for plain (non-namespaced) names", () => {
    expect(decodeNamespaceToolName("exec_command")).toBeNull();
    expect(decodeNamespaceToolName("__")).toBeNull();
    expect(decodeNamespaceToolName(null)).toBeNull();
  });
});

describe("openaiResponsesToOpenAIRequest flattens namespace tools", () => {
  it("expands each namespace tool into a flat function with the encoded name", () => {
    const out = openaiResponsesToOpenAIRequest("coding", makeBody([{ type: "message", role: "user", content: [{ type: "input_text", text: "spawn" }] }]), true, null);
    expect(out.tools).toHaveLength(2);
    expect(out.tools[0]).toMatchObject({
      type: "function",
      function: {
        name: "multi_agent_v1__spawn_agent",
        description: "Spawn a sub-agent.",
        parameters: { type: "object", properties: { message: { type: "string" } }, required: ["message"] }
      }
    });
    expect(out.tools[1]).toMatchObject({ type: "function", function: { name: "multi_agent_v1__wait_agent" } });
  });

  it("keeps plain function tools untouched", () => {
    const tools = [...NAMESPACE_TOOLS, { type: "function", name: "exec_command", description: "Run a command.", parameters: { type: "object", properties: {} } }];
    const out = openaiResponsesToOpenAIRequest("coding", makeBody([], tools), true, null);
    expect(out.tools).toHaveLength(3);
    expect(out.tools[2]).toMatchObject({ type: "function", function: { name: "exec_command" } });
  });

  it("encodes namespaced history function_calls so tool_calls match the flattened tool definition", () => {
    const out = openaiResponsesToOpenAIRequest("coding", makeBody([
      { type: "message", role: "user", content: [{ type: "input_text", text: "go" }] },
      { type: "function_call", id: "fc_1", call_id: "call_1", name: "spawn_agent", namespace: "multi_agent_v1", arguments: "{\"message\":\"hi\"}" },
      { type: "function_call_output", call_id: "call_1", output: "ok" }
    ]), true, null);
    const calls = out.messages.filter((m) => Array.isArray(m.tool_calls)).flatMap((m) => m.tool_calls);
    expect(calls).toHaveLength(1);
    expect(calls[0].function.name).toBe("multi_agent_v1__spawn_agent");
  });
});

describe("responses transformer emits namespace back on function_call items", () => {
  // The transformer converts Chat-Completions SSE chunks into Responses API SSE,
  // so inputs are `choices[].delta` chunks and outputs are Responses events.
  const runTransform = async (chunks) => {
    const stream = new ReadableStream({
      start(controller) {
        for (const c of chunks) controller.enqueue(new TextEncoder().encode(c));
        controller.close();
      }
    });
    const transformed = stream.pipeThrough(createResponsesApiTransformStream(null));
    const reader = transformed.getReader();
    let all = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      all += new TextDecoder().decode(value);
    }
    return all;
  };

  const chatChunk = (name, withArgs = "") => `data: {"id":"chatcmpl_1","object":"chat.completion.chunk","model":"x","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"${name}","arguments":"${withArgs}"}}]},"finish_reason":null}]}\n\n`;

  it("splits an encoded name into function_call namespace + name", async () => {
    const all = await runTransform([
      chatChunk("multi_agent_v1__spawn_agent"),
      chatChunk("multi_agent_v1__spawn_agent", JSON.stringify({ message: "hi" })),
      `data: {"id":"chatcmpl_1","object":"chat.completion.chunk","model":"x","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n`
    ]);
    expect(all).toContain('"type":"function_call"');
    expect(all).toContain('"namespace":"multi_agent_v1"');
    expect(all).toContain('"name":"spawn_agent"');
    expect(all).not.toContain('multi_agent_v1__spawn_agent');
  });

  it("leaves plain function_call names without a namespace", async () => {
    const all = await runTransform([
      chatChunk("exec_command"),
      chatChunk("exec_command", "{}"),
      `data: {"id":"chatcmpl_1","object":"chat.completion.chunk","model":"x","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n`
    ]);
    expect(all).toContain('"type":"function_call"');
    expect(all).toContain('"name":"exec_command"');
    expect(all).not.toContain("namespace");
  });
});
