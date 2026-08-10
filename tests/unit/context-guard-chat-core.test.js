import { beforeEach, describe, expect, it, vi } from "vitest";

const { executeMock, forcedSSEToJsonMock } = vi.hoisted(() => ({
  executeMock: vi.fn(),
  forcedSSEToJsonMock: vi.fn(),
}));

vi.mock("../../open-sse/executors/index.js", () => ({
  getExecutor: () => ({
    noAuth: true,
    execute: executeMock,
  }),
}));

vi.mock("../../open-sse/utils/requestLogger.js", () => ({
  createRequestLogger: async () => ({
    logClientRawRequest: vi.fn(),
    logRawRequest: vi.fn(),
    logOpenAIRequest: vi.fn(),
    logTargetRequest: vi.fn(),
    logProviderResponse: vi.fn(),
    logConvertedResponse: vi.fn(),
    logError: vi.fn(),
  }),
}));

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
}));

vi.mock("../../open-sse/handlers/chatCore/sseToJsonHandler.js", () => ({
  handleForcedSSEToJson: forcedSSEToJsonMock,
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

async function runChat(body, provider = "opencode-go", model = "deepseek-v4-flash") {
  await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { accessToken: "test-token", providerSpecificData: {} },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
    connectionId: "test-connection",
    rtkEnabled: false,
    headroomEnabled: false,
    cavemanEnabled: false,
    ponytailEnabled: false,
    pxpipeEnabled: false,
    sourceFormatOverride: "openai-responses",
    clientRawRequest: {
      endpoint: "/v1/responses",
      body,
      headers: { accept: "text/event-stream", "user-agent": "codex-cli/0.147.0" },
    },
  });
  return executeMock.mock.calls.at(-1)[0].body;
}

describe("context guard in chatCore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeMock.mockResolvedValue({
      response: new Response("", { status: 200 }),
      url: "https://opencode.ai/zen/go/v1/chat/completions",
      headers: {},
      transformedBody: null,
    });
    forcedSSEToJsonMock.mockResolvedValue({
      success: true,
      response: new Response("{}", { status: 200 }),
    });
  });

  it("clamps an oversized opencode-go payload before dispatch", async () => {
    const body = {
      model: "opencode-go/deepseek-v4-flash",
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "old ".repeat(800000) }] },
        { type: "message", role: "user", content: [{ type: "input_text", text: "newest" }] },
      ],
      stream: true,
    };
    const outbound = await runChat(body);
    // opencode-go routes Responses-format bodies through its /v1/responses
    // transport (master's format-aware routing), so the clamp operates on
    // `input` items rather than a translated `messages` array.
    expect(Array.isArray(outbound.input)).toBe(true);
    const dropped = outbound.input.length;
    expect(dropped).toBeLessThan(2);
    const lastContent = outbound.input.at(-1).content;
    const lastText = Array.isArray(lastContent)
      ? lastContent.map((p) => p.text || "").join("")
      : lastContent;
    expect(lastText).toBe("newest");
  });

  it("strips the internal _compact marker for chat upstreams", async () => {
    const body = {
      model: "opencode-go/deepseek-v4-flash",
      _compact: true,
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] },
      ],
      stream: true,
    };
    const outbound = await runChat(body);
    expect(outbound._compact).toBeUndefined();
  });

  it("keeps _compact for the native codex executor", async () => {
    const body = {
      model: "coding",
      _compact: true,
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] },
      ],
      stream: true,
    };
    const outbound = await runChat(body, "codex", "coding");
    expect(outbound._compact).toBe(true);
  });
});
