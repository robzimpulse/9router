# Combo Context Window Advertisement + Preflight

**Date:** 2026-08-10
**Status:** Approved design — ready for implementation planning

## Problem

When a Codex CLI client hits `GET /v1/models?client_version=`, 9Router's
[`toCodexModelsResponse`](../../../src/lib/codexModels.js) maps every model
entry — including **combos** (user-defined fallback chains like `coding`) — into
Codex's `ModelInfo`. Combo entries are emitted without `capabilities`, so their
`context_window` / `max_context_window` fall back to the flat `200000` default.
The intent was for the `coding` combo to advertise a 1M context window.

Two upstream PRs are the reference for the correct mechanism, not a hardcode.
**Neither is merged into this branch** — `aggregateComboCapabilities` and the
preflight must be implemented here, porting their design:

- **#2242** — model capability metadata on `/v1/models`, including combo
  aggregation (`aggregateComboCapabilities` in `open-sse/providers/capabilities.js`).
- **#2656** — conservative combo metadata projection: a combo's advertised
  window is the **minimum verified window across its physical leaves**, plus a
  runtime preflight that skips members whose known window is too small.

## Verified Codex behavior (openai/codex source)

| ModelInfo field | Meaning | Default when absent |
|---|---|---|
| `context_window` / `max_context_window` | advertised limits | `resolved = context_window.or(max_context_window)` |
| `auto_compact_token_limit` | compaction trigger | `resolved * 9/10` (i.e. **90%** of advertised) |
| `effective_context_window_percent` | model-side % applied to window | `95` |

There is **no `hard_window` wire field** in Codex's `ModelInfo` schema. The
"hard window → 950000" and "auto-compact → 900000" numbers from the request
emerge automatically when a combo advertises 1M: Codex compacts at 900K and
applies its own 95% effective-window factor. No explicit wire fields are needed
for those two numbers.

## Design

Three changes, all in service of the general mechanism (not a hardcoded
`coding` name).

### A. Publish combo capabilities on `/v1/models` — `src/app/api/v1/models/route.js`

In the combo loop (currently lines ~297–308), attach aggregated capabilities
when they can be resolved conservatively:

```js
for (const combo of combos) {
  if (!comboMatchesKinds(combo, kindFilter)) continue;
  const entry = { id: combo.name, object: "model", owned_by: "combo" };
  if (combo.kind === "webSearch" || combo.kind === "webFetch") entry.kind = combo.kind;
  const caps = aggregateComboCapabilities(combo.models, {
    comboLookup: comboByName,                      // name -> models[], for nested combos
    resolveCapabilities: (m) => {
      const [p, ...rest] = String(m).split("/");
      const model = rest.join("/");
      return model ? getCapabilitiesForModel(p, model) : null;
    },
  });
  if (caps) entry.capabilities = caps;
  models.push(entry);
}
```

- **`aggregateComboCapabilities` must be implemented** (new function in
  `open-sse/providers/capabilities.js`). The reference PRs #2242/#2656 are **not
  merged into this branch** — verified: `capabilities.js` currently exports only
  `DEFAULT_CAPABILITIES`, `capabilitiesFromServiceKind`, `MODEL_CAPABILITIES`,
  `PROVIDER_CAPABILITIES`, `PATTERN_CAPABILITIES`, `getCapabilitiesForModel`.
  This change adds the aggregation function (port of #2656's conservative
  projection): **intersection** of boolean capabilities, **minimum** of
  `contextWindow` / `maxOutput` across resolved leaves.
- Any unresolvable leaf (unknown model, custom model, cycle, empty) → returns
  `null` → combo keeps no `capabilities` (status quo `200000` fallback). Fail
  closed, never optimistic.
- `comboByName` is already loaded in this handler (`getCombos()` returns the
  full list; a simple `Object.fromEntries(combos.map(c => [c.name, c.models]))`
  suffices for nested-combo resolution).

**Consequence for `coding`:** it advertises `min(member windows)`, NOT a
hardcoded 1M. If `coding`'s members are `cx/gpt-5.6-*` (272K–372K per the codex
caps in `capabilities.js`), it advertises ~272K. That is *correct*: a fallback
chain cannot hold 1M of context across a 272K member. Making `coding` genuinely
1M is a **member-selection + capabilities-data** decision (include a 1M-capable
member, e.g. `gpt-5.4` whose Codex `max_context_window` is 1M), not a code
change.

### B. Advertise window to Codex — `src/lib/codexModels.js`

No change needed. `toCodexModelsResponse` already reads
`m.capabilities?.contextWindow` and maps it to both `context_window` and
`max_context_window` (lines 47–48). Once combo entries carry `capabilities`
(from A), they advertise their conservative window automatically. A combo with
no capabilities keeps the `200000` fallback.

### C. Combo context preflight (skip undersized members) — chat path

**New helper** `filterModelsToContextWindow(models, body)` in
`open-sse/services/combo.js`:

- Estimate request budget:
  - input tokens: `estimateInputTokens(body)` (existing, in
    `open-sse/utils/usageTracking.js`)
  - + output allowance: `maxOutput` from the member's capabilities if present,
    else a default allowance constant (`COMBO_OUTPUT_ALLOWANCE = 16000`)
  - + buffer: `COMBO_CONTEXT_BUFFER = 4096`
- For each member, look up its `contextWindow` via `getCapabilitiesForModel`.
  - Known window < estimate → **skipped** (dropped from this dispatch round).
  - Unknown window (falls to `DEFAULT_CAPABILITIES` 200K → always ≥ small
    estimates; or ambiguous) → **stays eligible** (backward compatible).
- Never return an empty list — if every known member is skipped, return the
  original list unchanged (let fallback semantics handle it; no hard rejection).

**Wire-in** in `src/sse/handlers/chat.js` (the combo branch, ~line 133):

```js
const routedModels = filterModelsToContextWindow(comboModels, body);
return handleComboChat({
  body,
  models: routedModels.length ? routedModels : comboModels,
  // ... unchanged
});
```

- Applies only to the standard `handleComboChat` branch (fallback/round-robin).
  Fusion panel is intentionally untouched — parallel panel is not a context
  fallback chain.
- Runs after `augmentModelsWithCapacityAdapter`, so capacity-adapter additions
  (also possibly undersized) are filtered too.

## Testing

`tests/unit/combo-context-window.test.js` (new):

1. `aggregateComboCapabilities` (new function): combo of two 272K members →
   `contextWindow: 272000`; one unknown leaf → `null`; nested combo resolved
   through `comboLookup`; min-window across mixed windows.
2. `toCodexModelsResponse` with an entry carrying `capabilities.contextWindow:
   1000000` → both `context_window` and `max_context_window` = 1000000
   (already covered by `tests/unit/codex-models-shape.test.js` — keep green).
3. `filterModelsToContextWindow`:
   - small request → no members skipped;
   - oversized request (estimate > member window) → that member skipped, others
     retained;
   - all-known-members-skipped → original list returned (non-empty invariant);
   - unknown/missing capability → member retained.

Update the models-route baseline snapshots if the combo-capabilities projection
changes `/v1/models` output for combos with resolvable members
(`tests/__baseline__/verify-*.mjs`).

## Out of scope / deferred

- Hardcoding `coding → 1M`. Correct general behavior is min-member-window. If
  `coding` must truly be 1M, its members must be 1M-capable.
- `effective_context_window_percent` (950000 hard window): default 95 applies
  automatically; not emitted because it is a model-side default and no
  requirement demands overriding it.
- Rejecting requests when every member is undersized (`combo_context_window_exceeded`).
  Chosen design skips silently; hard rejection is a possible follow-up.
