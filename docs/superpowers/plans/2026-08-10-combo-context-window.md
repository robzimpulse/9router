# Combo Context Window Advertisement + Preflight Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make combos advertise their conservative (min-member) context window to Codex clients via `/v1/models`, and have the combo chat path skip members whose known context window is too small for the request.

**Architecture:** Add `aggregateComboCapabilities` (min-of-leaves, intersection-of-booleans, fail-closed on unknown/cycle) to `open-sse/providers/capabilities.js`, wire it into the `/v1/models` combo loop so combo entries carry `capabilities`, which `toCodexModelsResponse` already maps to Codex `ModelInfo`. Separately add `filterModelsToContextWindow` to `open-sse/services/combo.js` and wire it into `src/sse/handlers/chat.js` so oversized requests skip undersized combo members (unknown-window members stay eligible; never empty the list).

**Tech Stack:** Plain JS (ESM), Next.js route handlers, vitest (in `tests/`, independent package). Repo aliases: `@/*` → `src/*`. Test runs from `tests/` via `npx vitest run <path>`.

## Global Constraints

- `open-sse/providers/capabilities.js` is the single source of capability truth; the new aggregator lives there, next to `getCapabilitiesForModel`.
- Fail closed: any unresolvable combo leaf → aggregator returns `null` → combo keeps no `capabilities` → `200000` fallback. Never optimistic.
- `filterModelsToContextWindow` must never return an empty list; unknown-window members stay eligible; fusion panels are NOT filtered (parallel panel is not a context fallback chain).
- `src/lib/codexModels.js` is NOT modified — it already consumes `m.capabilities?.contextWindow`.
- Tests live under `tests/` (independent vitest package). Run: `cd tests && npx vitest run unit/<file>.test.js` from repo root after `npm install` in both root and `tests/`.
- Commit style: Conventional Commits (`feat(combos): …`, `test(...): …`).

---

### Task 1: `aggregateComboCapabilities` in `open-sse/providers/capabilities.js`

**Files:**
- Modify: `open-sse/providers/capabilities.js` (append after `getCapabilitiesForModel`, line 353)
- Test: `tests/unit/aggregate-combo-capabilities.test.js` (new)

**Interfaces:**
- Consumes: `DEFAULT_CAPABILITIES` (already in file). No external deps.
- Produces: `export function aggregateComboCapabilities(models, { comboLookup = {}, resolveCapabilities = () => null } = {})` → `object | null`. `models` is `string[]` of member ids (may contain combo names for nesting). `comboLookup` maps combo-name → its `models` array. `resolveCapabilities(memberString)` returns a capabilities object or `null`.

- [ ] **Step 1: Write the failing test**

Create `tests/unit/aggregate-combo-capabilities.test.js`:

```js
import { describe, expect, it } from "vitest";
import { aggregateComboCapabilities } from "../../open-sse/providers/capabilities.js";

const cap272 = { vision: true, reasoning: true, contextWindow: 272000, maxOutput: 128000 };
const cap200 = { vision: false, reasoning: true, contextWindow: 200000, maxOutput: 64000 };
const cap1m  = { vision: true, reasoning: true, contextWindow: 1000000, maxOutput: 128000 };

const resolve = (id) => {
  if (id === "cx/gpt-5.6-luna") return cap272;
  if (id === "glm/glm-4.7") return cap200;
  if (id === "cx/gpt-5.4") return cap1m;   // 1M-capable member, mock only
  return null;
};

describe("aggregateComboCapabilities", () => {
  it("intersects boolean caps and takes min contextWindow/maxOutput", () => {
    expect(aggregateComboCapabilities(["cx/gpt-5.6-luna", "glm/glm-4.7"], { resolveCapabilities: resolve }))
      .toEqual({ vision: false, reasoning: true, contextWindow: 200000, maxOutput: 64000 });
  });

  it("returns null when any leaf is unresolvable", () => {
    expect(aggregateComboCapabilities(["cx/gpt-5.6-luna", "custom/my-model"], { resolveCapabilities: resolve }))
      .toBeNull();
  });

  it("resolves nested combos through comboLookup", () => {
    const comboLookup = { "parent": ["child", "glm/glm-4.7"], "child": ["cx/gpt-5.6-luna"] };
    expect(aggregateComboCapabilities(["parent"], { comboLookup, resolveCapabilities: resolve }))
      .toEqual({ vision: false, reasoning: true, contextWindow: 200000, maxOutput: 64000 });
  });

  it("returns null on cycle or empty nested combo", () => {
    const comboLookup = { "a": ["b"], "b": ["a"] };
    expect(aggregateComboCapabilities(["a"], { comboLookup, resolveCapabilities: resolve })).toBeNull();
    expect(aggregateComboCapabilities([], { resolveCapabilities: resolve })).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tests && npx vitest run unit/aggregate-combo-capabilities.test.js`
Expected: FAIL — `aggregateComboCapabilities is not a function` (not exported yet).

- [ ] **Step 3: Implement `aggregateComboCapabilities`**

Append to `open-sse/providers/capabilities.js`:

```js
/**
 * Conservative combo capability aggregation — a combo advertises the
 * INTERSECTION of member booleans and the MINIMUM of member limits
 * (contextWindow / maxOutput), because any member may serve a request.
 * Fail closed: any unresolvable leaf, empty combo, or cycle -> null.
 *
 * @param {string[]} models - combo member ids (may reference nested combos)
 * @param {object}   [opts]
 * @param {object}   [opts.comboLookup]        - name -> models[] for nested combos
 * @param {Function} [opts.resolveCapabilities] - (memberId) => caps object | null
 * @returns {object|null} aggregated capabilities, or null if not fully resolvable
 */
export function aggregateComboCapabilities(models, { comboLookup = {}, resolveCapabilities = () => null } = {}) {
  if (!Array.isArray(models) || models.length === 0) return null;

  const flatten = (members, stack = new Set()) => {
    const leaves = [];
    for (const member of members) {
      const nested = comboLookup[member];
      if (!nested) {
        leaves.push(member);
        continue;
      }
      if (!Array.isArray(nested) || nested.length === 0 || stack.has(member)) return null;
      const next = new Set(stack);
      next.add(member);
      const resolvedNested = flatten(nested, next);
      if (!resolvedNested) return null;
      leaves.push(...resolvedNested);
    }
    return leaves;
  };

  const leaves = flatten(models);
  if (!leaves) return null;

  const resolved = leaves.map(resolveCapabilities);
  if (resolved.some((caps) => !caps || typeof caps !== "object")) return null;

  const aggregate = {};
  for (const field of ["vision", "pdf", "audioInput", "videoInput", "imageOutput", "audioOutput", "search", "tools", "reasoning"]) {
    const values = resolved.map((caps) => caps[field]);
    if (values.every((v) => v === undefined)) continue;
    if (!values.every((v) => typeof v === "boolean")) return null;
    aggregate[field] = values.every(Boolean);
  }
  for (const field of ["contextWindow", "maxOutput"]) {
    const values = resolved.map((caps) => caps[field]);
    if (values.some((v) => v === undefined || v === null)) return null;
    aggregate[field] = Math.min(...values);
  }
  return aggregate;
}
```

Note: `getCapabilitiesForModel` always returns a complete object (merged over `DEFAULT_CAPABILITIES`), so when the route passes it as `resolveCapabilities`, `contextWindow`/`maxOutput` are always numbers. The `undefined` guards keep the function self-contained for other resolvers.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd tests && npx vitest run unit/aggregate-combo-capabilities.test.js`
Expected: PASS (all 4).

- [ ] **Step 5: Commit**

```bash
git add open-sse/providers/capabilities.js tests/unit/aggregate-combo-capabilities.test.js
git commit -m "feat(combos): add aggregateComboCapabilities conservative projection"
```

---

### Task 2: Publish combo capabilities on `/v1/models`

**Files:**
- Modify: `src/app/api/v1/models/route.js:20` (import) and `:297-308` (combo loop)
- Test: existing baseline; no new test file (route is integration-level; unit coverage lives in Task 1). Optionally add to `tests/unit/codex-models-shape.test.js` if the Codex mapping needs combo coverage — it already covers `capabilities.contextWindow`.

**Interfaces:**
- Consumes: `aggregateComboCapabilities` from Task 1; `getCapabilitiesForModel` (already imported at line 20); `combos` array (already fetched at line 260).
- Produces: combo entries in the `/v1/models` response now carry `capabilities` when conservatively resolvable; Codex sees `context_window`/`max_context_window` = min-member-window via the existing `toCodexModelsResponse`.

- [ ] **Step 1: Update the import**

`src/app/api/v1/models/route.js:20` — add `aggregateComboCapabilities`:

```js
import { capabilitiesFromServiceKind, getCapabilitiesForModel, aggregateComboCapabilities } from "open-sse/providers/capabilities.js";
```

- [ ] **Step 2: Build the combo lookup and attach caps in the combo loop**

After `combos = await getCombos();` (line 260), build a lookup for nested-combo resolution. Replace the combo loop at lines 297–308:

```js
  const models = [];

  // Combo name -> its member ids, for nested-combo capability resolution.
  const comboByName = Object.fromEntries(combos.map((c) => [c.name, c.models || []]));

  // Combos first (filtered by kind). Web combos expose `kind` so AI knows search vs fetch.
  for (const combo of combos) {
    if (!comboMatchesKinds(combo, kindFilter)) continue;
    const entry = {
      id: combo.name,
      object: "model",
      owned_by: "combo",
    };
    if (combo.kind === "webSearch" || combo.kind === "webFetch") {
      entry.kind = combo.kind;
    }
    // Conservative min-member window/caps. Fail closed -> combo keeps no capabilities.
    const caps = aggregateComboCapabilities(combo.models, {
      comboLookup: comboByName,
      resolveCapabilities: (m) => {
        const slash = String(m).indexOf("/");
        if (slash <= 0) return null;                 // bare id (no provider) — can't resolve confidently
        const provider = String(m).slice(0, slash);
        const model = String(m).slice(slash + 1);
        return model ? getCapabilitiesForModel(provider, model) : null;
      },
    });
    if (caps) entry.capabilities = caps;
    models.push(entry);
  }
```

- [ ] **Step 3: Verify the response shape**

Run: `npx eslint src/app/api/v1/models/route.js` — expect clean.
Then a quick smoke via the existing model-list tests if any cover the route (check `tests/` for a models-route test; if none, skip — Task 1's unit test is the coverage).

- [ ] **Step 4: Commit**

```bash
git add src/app/api/v1/models/route.js
git commit -m "feat(combos): publish conservative combo capabilities on /v1/models"
```

---

### Task 3: `filterModelsToContextWindow` helper in `open-sse/services/combo.js`

**Files:**
- Modify: `open-sse/services/combo.js` (add helper + `estimateInputTokens` import)
- Test: `tests/unit/combo-context-window.test.js` (new)

**Interfaces:**
- Consumes: `getCapabilitiesForModel` (already imported at line 7); `estimateInputTokens` from `../utils/usageTracking.js`.
- Produces: `export function filterModelsToContextWindow(models, body)` → `string[]` (filtered, non-empty). Constants `COMBO_OUTPUT_ALLOWANCE = 16000`, `COMBO_CONTEXT_BUFFER = 4096` exported for tests.

- [ ] **Step 1: Write the failing test**

Create `tests/unit/combo-context-window.test.js`:

```js
import { describe, expect, it } from "vitest";
import { filterModelsToContextWindow, COMBO_OUTPUT_ALLOWANCE, COMBO_CONTEXT_BUFFER } from "../../open-sse/services/combo.js";

// Small body -> ~small input estimate.
const smallBody = { messages: [{ role: "user", content: "hello" }] };
// ~920K chars -> ~230K estimated input tokens -> budget ~250K.
// Fits a 272K window, does NOT fit a 200K window.
const midBody = { messages: [{ role: "user", content: "x".repeat(920_000) }] };

describe("filterModelsToContextWindow", () => {
  it("keeps all members when the request fits every known window", () => {
    const models = ["cx/gpt-5.6-luna", "glm/glm-4.7"]; // 272K / 200K windows
    expect(filterModelsToContextWindow(models, smallBody)).toEqual(models);
  });

  it("skips members whose known window is smaller than the estimate", () => {
    const models = ["cx/gpt-5.6-luna", "glm/glm-4.7"]; // 272K vs 200K
    const out = filterModelsToContextWindow(models, midBody);
    expect(out).not.toContain("glm/glm-4.7");
    expect(out).toContain("cx/gpt-5.6-luna");
  });

  it("returns the original list when every known member is skipped (never empty)", () => {
    const models = ["glm/glm-4.7"]; // 200K window, mid body -> skipped
    expect(filterModelsToContextWindow(models, midBody)).toEqual(models);
  });

  it("keeps members it cannot parse (no provider/model split) eligible", () => {
    const models = ["unknownmodel", "glm/glm-4.7"]; // bare id -> kept; glm -> skipped for mid
    const out = filterModelsToContextWindow(models, midBody);
    expect(out).toContain("unknownmodel");
    expect(out).not.toContain("glm/glm-4.7");
  });

  it("exports the allowance/buffer constants", () => {
    expect(COMBO_OUTPUT_ALLOWANCE).toBe(16000);
    expect(COMBO_CONTEXT_BUFFER).toBe(4096);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tests && npx vitest run unit/combo-context-window.test.js`
Expected: FAIL — `filterModelsToContextWindow is not a function`.

- [ ] **Step 3: Implement the helper**

Add the import at the top of `open-sse/services/combo.js` (after line 7):

```js
import { estimateInputTokens } from "../utils/usageTracking.js";
```

Append the helper + constants (module-scope consts near the top with the other consts, or just above the function):

```js
// Preflight budget: input estimate + output allowance + safety buffer.
export const COMBO_OUTPUT_ALLOWANCE = 16000;
export const COMBO_CONTEXT_BUFFER = 4096;

/**
 * Skip combo members whose known context window is too small for the
 * request (input estimate + output allowance + buffer). Members with
 * unresolvable capabilities stay eligible. Never returns an empty list —
 * if every known member is skipped, the original list is returned so
 * existing fallback semantics handle the request.
 *
 * @param {string[]} models - combo member ids (provider/model)
 * @param {object}   body   - request body (any chat format)
 * @returns {string[]} filtered member list, non-empty
 */
export function filterModelsToContextWindow(models, body) {
  if (!Array.isArray(models) || models.length === 0) return models;
  const inputTokens = estimateInputTokens(body);
  const budget = inputTokens + COMBO_OUTPUT_ALLOWANCE + COMBO_CONTEXT_BUFFER;

  const kept = [];
  let anyKnown = false;
  for (const m of models) {
    const slash = String(m).indexOf("/");
    if (slash <= 0) { kept.push(m); continue; }          // bare id — can't resolve window
    const provider = String(m).slice(0, slash);
    const model = String(m).slice(slash + 1);
    const caps = getCapabilitiesForModel(provider, model);
    // NOTE: getCapabilitiesForModel always returns the 200K DEFAULT floor for
    // unknown models — so a resolvable-but-unknown member is treated as a
    // 200K-window member and can be skipped for large requests. Only bare ids
    // (no '/') take the unconditional-keep path above.
    if (typeof caps.contextWindow !== "number") { kept.push(m); continue; }
    anyKnown = true;
    if (budget <= caps.contextWindow) kept.push(m);
  }
  // Never empty: fall back to original when nothing known fits.
  return kept.length > 0 ? kept : models;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd tests && npx vitest run unit/combo-context-window.test.js`
Expected: PASS (all 5).

- [ ] **Step 5: Commit**

```bash
git add open-sse/services/combo.js tests/unit/combo-context-window.test.js
git commit -m "feat(combos): add filterModelsToContextWindow preflight helper"
```

---

### Task 4: Wire preflight into the combo chat dispatch

**Files:**
- Modify: `src/sse/handlers/chat.js:17` (import) and `:108-109,133` (combo branch)

**Interfaces:**
- Consumes: `filterModelsToContextWindow` from Task 3.
- Produces: the standard combo branch dispatches only members whose known window fits the request; capacity-adapter additions are filtered too. Fusion branch untouched.

- [ ] **Step 1: Update the import**

`src/sse/handlers/chat.js:17`:

```js
import { handleComboChat, handleFusionChat, detectRequiredCapabilities, filterModelsToContextWindow } from "open-sse/services/combo.js";
```

- [ ] **Step 2: Apply the filter in the combo branch**

At `src/sse/handlers/chat.js:108`, right after `augmentModelsWithCapacityAdapter`:

```js
    const augmentedModels = augmentModelsWithCapacityAdapter(comboModels, requiredCapabilities, settings);
    const adapterAdded = augmentedModels.filter((m) => !comboModels.includes(m));

    // Skip combo members whose known context window can't hold the request.
    const routedModels = filterModelsToContextWindow(augmentedModels, body);
    const effectiveModels = routedModels.length ? routedModels : augmentedModels;
```

Then change the `handleComboChat` call at line 133 to use `effectiveModels` instead of `augmentedModels`:

```js
    return handleComboChat({
      body,
      models: effectiveModels,
```

(Leave the `log.info` at line 132 on `augmentedModels.length` as-is — it reports the full pool.)

- [ ] **Step 3: Verify**

Run: `npx eslint src/sse/handlers/chat.js` — expect clean.
Run the Task 3 unit test again (unchanged) to confirm no regression: `cd tests && npx vitest run unit/combo-context-window.test.js` — PASS.

- [ ] **Step 4: Commit**

```bash
git add src/sse/handlers/chat.js
git commit -m "feat(combos): preflight combo members by context window in chat dispatch"
```

---

### Task 5: Final verification

**Files:** none modified.

- [ ] **Step 1: Run the new unit tests**

Run: `cd tests && npx vitest run unit/aggregate-combo-capabilities.test.js unit/combo-context-window.test.js`
Expected: PASS (9 tests).

- [ ] **Step 2: Run the existing codex-models test (must stay green)**

Run: `cd tests && npx vitest run unit/codex-models-shape.test.js`
Expected: PASS.

- [ ] **Step 3: Full lint**

Run: `npx eslint open-sse/providers/capabilities.js open-sse/services/combo.js src/app/api/v1/models/route.js src/sse/handlers/chat.js`
Expected: clean (no errors).

- [ ] **Step 4: Run the broader suite for regressions (combo-related)**

Run: `cd tests && npx vitest run unit/` — the suite is NOT expected all-green on a plain checkout (~64 known failures per CLAUDE.md). Confirm the combo/capabilities-related files are green and no NEW failures appear in `tests/__baseline__/known-fails.txt` categories. If any pre-existing combo/capability test now behaves differently, assess against the design intent (conservative projection) before "fixing".

- [ ] **Step 5: Commit (if any stragglers) or conclude**

No code changes expected in this task. If lint fixed anything, commit separately.
