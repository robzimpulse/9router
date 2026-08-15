/**
 * Namespace tool wire-name encoding for the Responses-API → Chat-Completions bridge.
 *
 * Codex advertises namespaced tools (e.g. `multi_agent_v1.spawn_agent`,
 * `mcp__codegraph.codegraph_explore`) as `{type:"namespace", name, tools:[...]}`
 * in the Responses API. Chat-Completions upstreams (opencode-go/zen, etc.) do
 * not understand that shape: they surface a single flat tool named after the
 * namespace with an empty schema, so the model calls the namespace itself, and
 * the returned function_call carries no `namespace` field for Codex to route.
 *
 * Chat-Completions also rejects dots in tool names (`^[a-zA-Z0-9_-]+$`), so the
 * flattened name joins namespace and tool name with `__` (allowed, and the same
 * separator already used inside `mcp__*` namespaces). The response side splits
 * on the LAST `__` to recover `{namespace, name}` and re-emits both fields.
 *
 * Usage:
 *   encodeNamespaceToolName("multi_agent_v1", "spawn_agent") -> "multi_agent_v1__spawn_agent"
 *   decodeNamespaceToolName("mcp__codegraph__codegraph_explore") -> { namespace: "mcp__codegraph", name: "codegraph_explore" }
 *   decodeNamespaceToolName("exec_command") -> null  (not namespaced)
 */

export const NAMESPACE_TOOL_SEPARATOR = "__";

/**
 * Join a namespace and tool name into the flat chat-completions tool name.
 * @param {string} namespace
 * @param {string} name
 * @returns {string}
 */
export function encodeNamespaceToolName(namespace, name) {
  return `${namespace}${NAMESPACE_TOOL_SEPARATOR}${name}`;
}

/**
 * Split a flat tool name back into `{namespace, name}`. Splits at the LAST
 * separator so namespaces that themselves contain `__` (e.g. `mcp__codegraph`)
 * survive. Returns null when the name is not namespaced.
 * @param {string} name
 * @returns {{namespace: string, name: string}|null}
 */
export function decodeNamespaceToolName(name) {
  if (typeof name !== "string") return null;
  const idx = name.lastIndexOf(NAMESPACE_TOOL_SEPARATOR);
  if (idx <= 0 || idx === name.length - NAMESPACE_TOOL_SEPARATOR.length) return null;
  return { namespace: name.slice(0, idx), name: name.slice(idx + NAMESPACE_TOOL_SEPARATOR.length) };
}
