/**
 * contextGuard.js — outbound context-window guard for chat payloads.
 *
 * Purpose: prevent upstream providers from rejecting requests whose message
 * history exceeds the model's context window. Codex clients decide when to
 * compact from their own tokenizer estimate, which can diverge from the
 * upstream tokenizer (observed: deepseek-v4-flash client trigger at 950k
 * tokens while DeepSeek counted the same transcript at 1,066,810 — over the
 * 1,048,576 hard limit). The proxy previously forwarded the oversized payload
 * untouched and surfaced a 400 "maximum context length" error.
 *
 * Usage: call `clampBodyToContext(body, caps)` with the final translated
 * outbound body and the model's capabilities ({ contextWindow, maxOutput }).
 * When the estimated token count exceeds the budget (30% below the advertised
 * window, reserving output tokens + tokenizer divergence), the oldest
 * non-system messages are dropped until it fits. The system/developer prefix
 * and tool-call adjacency are preserved. Returns the (possibly unchanged)
 * body plus stats; never throws.
 */

// Tokenizer-divergence safety margin: DeepSeek counted 1,172,429 real tokens
// for a payload our chars/3.5 estimate put at ~850,000 (2.54 chars/token vs
// 3.5 assumed), so the budget must reserve ~30% below the advertised window.
// 0.7 × window keeps the worst observed divergence (1.379×) under the real
// 1,048,576 hard limit while leaving headroom for the completion.
const BUDGET_WINDOW_FACTOR = 0.7;
const CHARS_PER_TOKEN = 3.5;

/** Count string characters recursively; non-string scalars count as 0. */
function countStringChars(value) {
  if (value == null) return 0;
  if (typeof value === "string") return value.length;
  if (typeof value === "number" || typeof value === "boolean") return 0;
  if (Array.isArray(value)) {
    return value.reduce((total, item) => total + countStringChars(item), 0);
  }
  if (typeof value === "object") {
    return Object.values(value).reduce((total, item) => total + countStringChars(item), 0);
  }
  return 0;
}

/** Is this item a pinned system/developer prompt that must never be trimmed? */
function isSystemItem(item) {
  if (!item || typeof item !== "object") return false;
  return item.role === "system" || item.role === "developer";
}

/** Is this item an orphaned tool result (its assistant tool-call was dropped)? */
function isOrphanToolItem(item) {
  if (!item || typeof item !== "object") return false;
  return item.role === "tool" || item.type === "function_call_output";
}

/** Estimate the token count of a chat-completions or Responses-format body. */
export function estimateBodyTokens(body = {}) {
  let chars = 0;
  chars += countStringChars(body.instructions);
  chars += countStringChars(body.system);
  chars += countStringChars(body.tools);
  const items = Array.isArray(body.messages) ? body.messages
    : Array.isArray(body.input) ? body.input
    : null;
  if (items) {
    for (const item of items) chars += countStringChars(item);
  }
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

/**
 * Compute the safe outbound budget as a conservative fraction of the context
 * window. A fixed 30% reservation covers output tokens plus tokenizer
 * divergence between the client's estimator and the upstream tokenizer
 * (observed 1.379× for deepseek-v4-flash: 1,172,429 real vs ~850,000
 * estimated). maxOutput is intentionally NOT subtracted separately — the
 * window factor already reserves enough completion headroom.
 */
export function computeContextBudget(caps = {}) {
  const window = Number(caps.contextWindow);
  if (!Number.isFinite(window) || window <= 0) return null;
  return Math.max(1, Math.floor(window * BUDGET_WINDOW_FACTOR));
}

/**
 * Clamp an outbound chat payload to the model's context budget.
 * @param {object} body - Translated outbound body (messages[] or input[]).
 * @param {object} caps - Model capabilities ({ contextWindow, maxOutput }).
 * @returns {{ body: object, trimmed: boolean, dropped: number, beforeTokens: number, afterTokens: number, budget: number|null }}
 */
export function clampBodyToContext(body, caps = {}) {
  if (!body || typeof body !== "object") {
    return { body, trimmed: false, dropped: 0, beforeTokens: 0, afterTokens: 0, budget: computeContextBudget(caps) };
  }
  const budget = computeContextBudget(caps);
  const beforeTokens = estimateBodyTokens(body);
  if (budget == null || beforeTokens <= budget) {
    return { body, trimmed: false, dropped: 0, beforeTokens, afterTokens: beforeTokens, budget };
  }

  const messages = Array.isArray(body.messages) ? body.messages : null;
  const input = !messages && Array.isArray(body.input) ? body.input : null;
  const items = messages || input;
  if (!items || items.length === 0) {
    return { body, trimmed: false, dropped: 0, beforeTokens, afterTokens: beforeTokens, budget };
  }

  // Pinned system/developer prefix is never dropped.
  let systemEnd = 0;
  while (systemEnd < items.length && isSystemItem(items[systemEnd])) systemEnd++;
  const systemPrefix = items.slice(0, systemEnd);
  let keepFrom = systemEnd;

  // Drop the oldest non-system items until the estimate fits. Always keep at
  // least one item so the conversation never becomes empty.
  while (keepFrom < items.length - 1) {
    const candidate = messages
      ? { ...body, messages: [...systemPrefix, ...items.slice(keepFrom)] }
      : { ...body, input: [...systemPrefix, ...items.slice(keepFrom)] };
    if (estimateBodyTokens(candidate) <= budget) break;
    keepFrom++;
  }

  // A tool result whose assistant tool-call was dropped would be rejected by
  // chat-completions upstreams; drop those orphans from the new leading edge.
  // Never advance past the final item: a degenerate transcript whose remaining
  // tail is only tool results must still keep one message rather than go empty.
  while (keepFrom < items.length - 1 && isOrphanToolItem(items[keepFrom])) keepFrom++;

  const dropped = keepFrom - systemEnd;
  if (dropped <= 0) {
    return { body, trimmed: false, dropped: 0, beforeTokens, afterTokens: beforeTokens, budget };
  }

  const clamped = messages
    ? { ...body, messages: [...systemPrefix, ...items.slice(keepFrom)] }
    : { ...body, input: [...systemPrefix, ...items.slice(keepFrom)] };
  return {
    body: clamped,
    trimmed: true,
    dropped,
    beforeTokens,
    afterTokens: estimateBodyTokens(clamped),
    budget,
  };
}
