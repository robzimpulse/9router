/**
 * Convert the OpenAI-style model list into Codex's `ModelsResponse` shape.
 *
 * Codex fetches GET {base}/models with a `client_version` query parameter and
 * decodes `{"models":[...]}` (ModelsResponse in codex_protocol::openai_models),
 * NOT the OpenAI `{"object":"list","data":[...]}` shape. Without this branch
 * Codex logs `missing field 'models'`, falls back to its bundled catalog, and
 * `spawn_agent` then rejects aliases like `coding` ("Unknown model `coding`").
 *
 * Only required (non-defaulted) ModelInfo fields are emitted; optional fields
 * are omitted so serde defaults apply. Reasoning levels are left empty so the
 * session-level `model_reasoning_effort` setting controls effort.
 *
 * Usage: called by GET /v1/models only when a Codex client is detected
 * (`client_version` query param); all other clients keep the OpenAI shape.
 */
// Standard reasoning effort presets accepted by Codex's spawn_agent validation
// (`spawn_agent` rejects an effort that is not in the model's supported list, so
// the list cannot be empty or default-effort spawns fail).
const CODEX_REASONING_LEVELS = [
  "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra",
].map((effort) => ({ effort, description: effort }));

export function toCodexModelsResponse(data) {
  return {
    models: data.map((m) => ({
      slug: m.id,
      display_name: m.name || m.id,
      description: null,
      // Codex's ModelsResponse rejects models lacking both `base_instructions`
      // and `model_messages.instructions_template`; an empty template satisfies
      // the decoder without injecting provider-owned system prompt text.
      base_instructions: "", 
      supported_reasoning_levels: CODEX_REASONING_LEVELS,
      shell_type: "default",
      visibility: "list",
      supported_in_api: true,
      priority: 0,
      availability_nux: null,
      upgrade: null,
      support_verbosity: false,
      default_verbosity: null,
      apply_patch_tool_type: null,
      truncation_policy: { mode: "bytes", limit: 10000 },
      supports_parallel_tool_calls: true,
      experimental_supported_tools: [],
      // Advertise a conservative fraction of the model's real window so the
      // Codex client compacts BEFORE its own tokenizer estimate diverges from
      // the upstream count (observed: client trigger at 950k estimate while
      // DeepSeek counted 1,172,429 — over the 1,048,576 hard limit). 0.8× keeps
      // client trigger ≈ 760k estimate → ~938k real (client divergence ≤1.234×),
      // under the limit and before the proxy guard's 700k estimated budget.
      context_window: Math.floor((m.capabilities?.contextWindow || 200000) * 0.8),
      max_context_window: Math.floor((m.capabilities?.contextWindow || 200000) * 0.8),
      supports_search_tool: !!m.capabilities?.search,
      supports_image_detail_original: !!m.capabilities?.vision,
    })),
  };
}
