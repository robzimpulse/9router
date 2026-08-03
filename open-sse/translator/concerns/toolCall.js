// Tool call helper functions for translator

// Anthropic tool_use.id must match: ^[a-zA-Z0-9_-]+$
const TOOL_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

// Fallback streaming tool_call id when provider omits one (index optional)
export function fallbackToolCallId(index) {
  return index === undefined ? `call_${Date.now()}` : `call_${index}_${Date.now()}`;
}

// Generate deterministic tool call ID from position + tool name (cache-friendly)
export function generateToolCallId(msgIndex = 0, tcIndex = 0, toolName = "") {
  const name = toolName ? `_${toolName.replace(/[^a-zA-Z0-9_-]/g, "")}` : "";
  return `call_msg${msgIndex}_tc${tcIndex}${name}`;
}

// Sanitize ID to match Anthropic pattern: keep only alphanumeric, underscore, hyphen
function sanitizeToolId(id) {
  if (!id || typeof id !== "string") return null;
  const sanitized = id.replace(/[^a-zA-Z0-9_-]/g, "");
  return sanitized.length > 0 ? sanitized : null;
}

// Ensure all tool_calls have valid id field and arguments is string (some providers require it)
export function ensureToolCallIds(body) {
  if (!body.messages || !Array.isArray(body.messages)) return body;

  for (let i = 0; i < body.messages.length; i++) {
    const msg = body.messages[i];
    if (msg.role === "assistant" && msg.tool_calls && Array.isArray(msg.tool_calls)) {
      for (let j = 0; j < msg.tool_calls.length; j++) {
        const tc = msg.tool_calls[j];
        // Validate or regenerate ID for Anthropic compatibility
        if (!tc.id || !TOOL_ID_PATTERN.test(tc.id)) {
          const sanitized = sanitizeToolId(tc.id);
          tc.id = sanitized || generateToolCallId(i, j, tc.function?.name);
        }
        if (!tc.type) {
          tc.type = "function";
        }
        // Ensure arguments is JSON string, not object
        if (tc.function?.arguments && typeof tc.function.arguments !== "string") {
          tc.function.arguments = JSON.stringify(tc.function.arguments);
        }
      }
    }

    // Validate tool_call_id in tool messages (role: "tool")
    if (msg.role === "tool" && msg.tool_call_id && !TOOL_ID_PATTERN.test(msg.tool_call_id)) {
      const sanitized = sanitizeToolId(msg.tool_call_id);
      msg.tool_call_id = sanitized || generateToolCallId(i, 0);
    }

    // Also validate tool_use blocks in content (Claude format)
    if (Array.isArray(msg.content)) {
      for (let k = 0; k < msg.content.length; k++) {
        const block = msg.content[k];
        if (block.type === "tool_use" && block.id && !TOOL_ID_PATTERN.test(block.id)) {
          const sanitized = sanitizeToolId(block.id);
          block.id = sanitized || generateToolCallId(i, k, block.name);
        }
        // Validate tool_use_id in tool_result blocks
        if (block.type === "tool_result" && block.tool_use_id && !TOOL_ID_PATTERN.test(block.tool_use_id)) {
          const sanitized = sanitizeToolId(block.tool_use_id);
          block.tool_use_id = sanitized || generateToolCallId(i, k);
        }
      }
    }
  }

  return body;
}

// Get tool_call ids from assistant message (OpenAI format: tool_calls, Claude format: tool_use in content)
export function getToolCallIds(msg) {
  if (msg.role !== "assistant") return [];

  const ids = [];

  // OpenAI format: tool_calls array
  if (msg.tool_calls && Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      if (tc.id) ids.push(tc.id);
    }
  }

  // Claude format: tool_use blocks in content
  if (Array.isArray(msg.content)) {
    for (const block of msg.content) {
      if (block.type === "tool_use" && block.id) {
        ids.push(block.id);
      }
    }
  }

  return ids;
}

// Get tool_call ids answered by a message (OpenAI role:"tool" or Claude tool_result blocks in user content)
function getRespondedToolIds(msg) {
  if (!msg) return [];
  if (msg.role === "tool" && msg.tool_call_id) return [msg.tool_call_id];
  if (msg.role === "user" && Array.isArray(msg.content)) {
    return msg.content
      .filter((block) => block?.type === "tool_result" && block.tool_use_id)
      .map((block) => block.tool_use_id);
  }
  return [];
}

// Fix missing tool responses - OpenAI rejects assistant tool_calls unless every
// call id is answered by an immediately following tool message. Insert empty
// role:"tool" responses for every unanswered call, covering both trailing
// assistant tool_calls (last message, e.g. trimmed history) and partial
// parallel results (only some ids answered). When a tool response exists LATER
// in the history (separated by an interleaved message), relocate it next to its
// assistant message instead of inserting a duplicate placeholder.
export function fixMissingToolResponses(body) {
  if (!body.messages || !Array.isArray(body.messages)) return body;

  const newMessages = [];
  let i = 0;

  while (i < body.messages.length) {
    const msg = body.messages[i];

    newMessages.push(msg);

    const toolCallIds = getToolCallIds(msg);
    if (toolCallIds.length === 0) {
      i++;
      continue;
    }

    // Collect ids answered by the contiguous run of tool-result messages that
    // immediately follows this assistant message (results kept verbatim).
    const respondedIds = new Set();
    let j = i + 1;
    while (j < body.messages.length) {
      const answered = getRespondedToolIds(body.messages[j]);
      if (answered.length === 0) break;
      for (const id of answered) respondedIds.add(id);
      newMessages.push(body.messages[j]);
      j++;
    }

    // Relocate any tool responses for this assistant's calls that appear LATER
    // in the history (separated by an interleaved non-tool message). Remove them
    // from their original position and append them here, so each call_id is
    // answered exactly once, immediately after the assistant message.
    for (const id of toolCallIds) {
      if (respondedIds.has(id)) continue;
      for (let k = j; k < body.messages.length; k++) {
        const answered = getRespondedToolIds(body.messages[k]);
        if (answered.includes(id)) {
          newMessages.push(body.messages[k]);
          body.messages.splice(k, 1);
          respondedIds.add(id);
          break;
        }
      }
    }

    // Insert empty response for every unanswered call, after the results run
    // (or at end of history for a trailing assistant tool_calls message).
    for (const id of toolCallIds) {
      if (!respondedIds.has(id)) {
        newMessages.push({ role: "tool", tool_call_id: id, content: "" });
      }
    }

    i = j;
  }

  body.messages = newMessages;
  return body;
}
