/**
 * Live regression tests against the real Mistral API.
 *
 * Skipped unless MISTRAL_API_KEY (or VIBE_API_KEY) is set. In CI these run
 * only from the manually dispatched "live" workflow, whose key comes from the
 * repository secret; locally:
 *
 *   MISTRAL_API_KEY=mstrl_... node --test test/live.test.mjs
 *
 * or, for every key in `.env.local` (git-ignored; see .env.local.example),
 * one run per key with the output redacted:
 *
 *   npm run test:live
 *
 * The suite reads the kind of key off whoami and adapts, so this one file
 * serves a Vibe key and an API key alike: the attribution on the request,
 * not the kind of key, decides which allowance a completion bills.
 *
 * They cover the things mocks cannot: the Vibe-surface model names, the
 * billing endpoints, automatic prompt caching, and the plugin's usage hook
 * reading real data.
 *
 * Model availability depends on the key's plan and the caller's region: a
 * paid key reaches the full catalog, a Free-plan key only the *-vibe-free
 * variants, and some hosted models are region-locked. The CLI has not built
 * Mistral Medium 3.5 in since 3.2.2 and is phasing it out, though on
 * 2026-12-18 a Pro Vibe key still got 200 from its wire name. So the chat
 * model is picked at run time from what the key can actually use, and
 * assertions that need a capability the chosen model lacks (a published
 * price, cache reporting) skip with a reason instead of failing. The two
 * pool tests wait for the charge to land before judging it: stillness
 * alone cannot tell a charge that has not landed yet from one that has.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  computeCost,
  DEFAULT_USER_AGENT,
  extractUsage,
  fetchBilling,
  identifyKey,
  MODEL_PRICES,
  sanitizeHeaders,
  UPSTREAM_BASE,
} from "../src/core.mjs";
import { splitDeltaContent } from "../src/anthropic.mjs";

const API_KEY = process.env.MISTRAL_API_KEY || process.env.VIBE_API_KEY;
const BASE = (process.env.MISTRAL_UPSTREAM_BASE ?? UPSTREAM_BASE).replace(/\/+$/, "");
/**
 * Models the regression prefers: the CLI's built-in default first (Mistral
 * Large 4, vibe_schema.py DEFAULT_ACTIVE_MODEL_CONFIG in 3.1.5 and 3.2.4
 * alike), then the hosted lineup, the Free-plan variant last. The old default
 * wire name `mistral-vibe-cli-latest` is not among them: it names Mistral
 * Medium 3.5, which the CLI is phasing out — fine to call while a plan still
 * runs it, not a model to lean the regression on.
 */
const MODEL_PREFERENCE = [
  "mistral-large-4-0",
  "deepseek-v4-1-flash-1017",
  "zai-glm-5-3-flash",
  "zai-glm-5-3-flash-vibe-free", // Free-plan Vibe keys: the only GLM Flash they may use
];
const live = { skip: !API_KEY };

let setupCache = null;

/**
 * One-time discovery: which model this key can actually chat with.
 *
 * Model access is gated per key, not per account: the Vibe-surface catalog
 * lists all six models for every key on the account, yet a Free-plan Vibe
 * key gets tier_not_allowed on the full models and an API key gets it on the
 * *-vibe-free variant. So the candidates are probed with a minimal request
 * and the first that answers 200 wins.
 */
async function ensureSetup() {
  if (setupCache) return setupCache;
  const headers_ = headers();
  const ids = new Set();
  // The Vibe-surface catalog is the authoritative list for the surface the
  // proxy forwards to, while /v1/models is the wider API list; a model can
  // appear in either, and being listed still does not mean this key may use
  // it — hence the probing below.
  for (const [path, read] of [
    ["/model-catalog?surface=vibe-code", (data) => (data.models ?? []).map((m) => m?.id)],
    ["/models", (data) => (data.data ?? []).map((m) => m?.id)],
  ]) {
    try {
      const response = await fetch(`${BASE}${path}`, { headers: headers_ });
      if (response.ok) {
        const data = await response.json();
        for (const id of read(data)) if (typeof id === "string") ids.add(id);
      }
    } catch {
      // a missing surface is fine: the other list may still answer
    }
  }
  const liveIds = [...ids];

  let model = null;
  for (const candidate of MODEL_PREFERENCE) {
    const probe = await chat({
      model: candidate,
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 1,
    });
    if (probe.status === 200) {
      model = candidate;
      break;
    }
  }
  // Nothing answered: the first preference is reported, the CLI's default.
  model = model ?? MODEL_PREFERENCE[0];

  setupCache = {
    liveIds,
    model,
    price: MODEL_PRICES[model] ?? null,
  };
  return setupCache;
}

function headers(body) {
  return sanitizeHeaders(null, { apiKey: API_KEY, body });
}

async function chat(body) {
  const payload = JSON.stringify(body);
  const response = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: headers(payload),
    body: payload,
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // an SSE body is not one JSON object; callers use extractUsage for those
  }
  return { status: response.status, json, text };
}

/** Text of a completion whose content may be a string or a chunk array. */
function completionText(message) {
  return splitDeltaContent(message?.content).text;
}

test("models endpoint answers with the key", live, async () => {
  const { liveIds } = await ensureSetup();
  assert.ok(liveIds.length > 0, `model list present (${liveIds.length} ids)`);
  // The CLI's built-in default is listed for the key — or, on a plan that
  // lists the retired Medium 3.5's wire name in its place, that name.
  const cliDefault = ["mistral-large-4-0", "mistral-vibe-cli-latest"].filter((id) =>
    liveIds.includes(id)
  );
  assert.ok(
    cliDefault.length > 0,
    `the CLI's default model is available to this key (saw: ${liveIds.slice(0, 12).join(", ")}…)`
  );
});
test("Vibe-surface model names route on the Vibe surface", live, async (t) => {
  // `mistral-vibe-cli-fast` is the utility model the CLI sends for titles,
  // narration and availability probes, in 3.2.4 as in 3.1.5: it must answer.
  const fast = await chat({
    model: "mistral-vibe-cli-fast",
    messages: [{ role: "user", content: "Reply with exactly: OK" }],
    max_tokens: 16,
  });
  assert.equal(fast.status, 200, `mistral-vibe-cli-fast answered 200`);
  assert.ok(completionText(fast.json?.choices?.[0]?.message), "mistral-vibe-cli-fast returned content");

  // `mistral-vibe-cli-latest` names Mistral Medium 3.5, which the CLI is
  // phasing out (no longer built in since 3.2.2). On 2026-12-18 a Pro Vibe
  // key still got 200 from the wire name; on a plan that no longer runs the
  // model the request is refused, and the wire name proves nothing either
  // way there: skip, with the answer.
  const latest = await chat({
    model: "mistral-vibe-cli-latest",
    messages: [{ role: "user", content: "Reply with exactly: OK" }],
    max_tokens: 16,
  });
  if (latest.status === 403 || latest.status === 404) {
    t.skip(
      `this key's plan does not run mistral-vibe-cli-latest (${latest.status}: ${JSON.stringify(latest.json).slice(0, 200)})`
    );
    return;
  }
  assert.equal(latest.status, 200, "mistral-vibe-cli-latest answered 200");
  assert.ok(completionText(latest.json?.choices?.[0]?.message), "mistral-vibe-cli-latest returned content");
});

test("a chat completion reports full usage details", live, async () => {
  const { model } = await ensureSetup();
  const { status, json } = await chat({
    model,
    messages: [{ role: "user", content: "Say OK" }],
    max_tokens: 16,
  });
  assert.equal(status, 200, `${model} answered 200 (${JSON.stringify(json).slice(0, 300)})`);
  const usage = json.usage;
  assert.ok(usage.prompt_tokens > 0, "prompt_tokens reported");
  assert.ok(usage.completion_tokens > 0, "completion_tokens reported");
  if (usage.prompt_tokens_details) {
    // cached_tokens is present whenever the details object is; some models
    // omit the whole object
    assert.equal(typeof usage.prompt_tokens_details.cached_tokens, "number");
  }
});

test("tool calling works through the Vibe surface", live, async () => {
  const { model } = await ensureSetup();
  const { status, json } = await chat({
    model,
    messages: [{ role: "user", content: "Weather in Paris? Use the tool." }],
    max_tokens: 200,
    tools: [
      {
        type: "function",
        function: {
          name: "get_weather",
          description: "Get weather for a city",
          parameters: {
            type: "object",
            properties: { city: { type: "string" } },
            required: ["city"],
          },
        },
      },
    ],
  });
  assert.equal(status, 200, `${model} answered 200 (${JSON.stringify(json).slice(0, 300)})`);
  assert.equal(json.choices[0].finish_reason, "tool_calls");
  const call = json.choices[0].message.tool_calls?.[0];
  assert.equal(call?.function?.name, "get_weather");
  assert.match(call.function.arguments, /Paris/);
});

test("streaming returns a usage-bearing final chunk", live, async () => {
  const { model } = await ensureSetup();
  const { status, text } = await chat({
    model,
    messages: [{ role: "user", content: "Count: 1 2 3" }],
    max_tokens: 32,
    stream: true,
  });
  assert.equal(status, 200);
  const found = extractUsage(text);
  assert.ok(found, "the stream carries a usage object");
  assert.ok(found.usage.prompt_tokens > 0, "usage reports prompt tokens");
});

test("a repeated prompt hits Mistral's automatic cache", live, async (t) => {
  const { model, price } = await ensureSetup();
  // A per-run nonce keeps the first request genuinely cold: Mistral caches
  // by prefix, so reusing a filler across runs would pre-warm it.
  const nonce = Math.random().toString(36).slice(2);
  const filler = `Cache prefix ${nonce}: Mistral caches this prefix automatically. `.repeat(
    200
  );
  const body = {
    model,
    messages: [{ role: "user", content: `${filler}\nReply with just: CACHED` }],
    max_tokens: 16,
  };
  const cold = await chat(body);
  assert.equal(
    cold.status,
    200,
    `${model} answered 200 (${JSON.stringify(cold.json).slice(0, 300)})`
  );
  const coldCached = cold.json.usage.prompt_tokens_details?.cached_tokens;
  if (typeof coldCached !== "number") {
    t.skip(`${model} does not report cached_tokens; cache behaviour unverifiable`);
    return;
  }

  // Caching is best-effort server-side: the prefix may need a moment, or the
  // retry may land on a backend without it. Try a few times before giving up.
  let warm = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const reply = await chat(body);
    assert.equal(reply.status, 200);
    if ((reply.json.usage.prompt_tokens_details?.cached_tokens ?? 0) > 0) {
      warm = reply;
      break;
    }
  }
  if (!warm) {
    t.skip(`${model} did not report a cache hit in 3 attempts; Mistral caching is best-effort`);
    return;
  }

  const warmCached = warm.json.usage.prompt_tokens_details.cached_tokens;
  assert.ok(
    warmCached >= warm.json.usage.prompt_tokens * 0.2,
    `cache hit is substantial (${warmCached}/${warm.json.usage.prompt_tokens})`
  );

  if (!price) {
    t.skip(`${model} has no published API rate; cost formula not applicable`);
    return;
  }
  const cost = computeCost(warm.json.usage, price);
  assert.ok(cost > 0, "cost computed");
  assert.ok(
    cost < (warm.json.usage.prompt_tokens * price.input) / 1e6,
    "cached tokens price below the full input rate"
  );
});

test("billing subscription and budget are readable with the key", live, async (t) => {
  const billing = await fetchBilling(API_KEY, { upstreamBase: BASE });
  const raw = JSON.stringify(billing);
  assert.ok(billing.subscription, `subscription readable (${raw})`);
  assert.ok(typeof billing.subscription.plan_name === "string", "plan name present");

  const budget = billing.budget;
  if (!budget) {
    // /budget needs the see_org_inference_usage permission; a member without
    // it legitimately gets 403 here
    t.skip("budget endpoint not readable with this key (no usage permission)");
    return;
  }
  const pools = ["vibe_budget", "api_budget"].filter((key) => budget[key]);
  assert.ok(pools.length >= 1, `at least one allowance pool present (${raw})`);
  for (const pool of pools) {
    assert.equal(
      typeof budget[pool].usage_percentage,
      "number",
      `${pool} reports a usage percentage (${raw})`
    );
  }
  // Both pools on a paid plan are separate allowances; on the Free plan they
  // are equal in size but still separate entries, so only compare when both
  // publish an amount.
  const amounts = pools
    .map((key) => budget[key].initial_budget)
    .filter((value) => typeof value === "number");
  if (amounts.length === 2) {
    assert.ok(amounts[0] > 0 && amounts[1] > 0, `pools carry positive budgets (${raw})`);
  }
});

test("the plugin usage hook reports real windows", live, async (t) => {
  const plugin = (await import("../index.mjs")).default;
  const hooks = await plugin.server({ client: {} }, { upstreamBase: BASE });
  const usage = await hooks.auth.usage(async () => ({ type: "api", key: API_KEY }));
  const raw = JSON.stringify(usage);
  if (usage.windows.length === 0) {
    t.skip(`no budget windows (key lacks usage permission?): ${raw}`);
    return;
  }
  for (const window of usage.windows) {
    assert.ok(window.name, `window named (${raw})`);
    assert.ok(typeof window.used === "number" && window.used >= 0, `window used (${raw})`);
    if (window.limit != null) assert.ok(window.limit > 0, `window limit (${raw})`);
  }
});

test("the Vibe CLI fingerprint is what we send", live, async () => {
  // A wrong User-Agent would still work today, but the whole point of the
  // proxy is the fingerprint: guard it against accidental drift.
  const streamHeaders = headers('{"stream":true}');
  assert.equal(streamHeaders.get("user-agent"), DEFAULT_USER_AGENT);
  assert.equal(streamHeaders.get("accept"), "text/event-stream");
  assert.equal(streamHeaders.get("authorization"), `Bearer ${API_KEY}`);
  const jsonHeaders = headers('{"stream":false}');
  assert.equal(jsonHeaders.get("accept"), "application/json");
});

/** usage_percentage of both pools, or null when /budget is unreadable. */
async function readPools() {
  const { budget } = await fetchBilling(API_KEY, { upstreamBase: BASE });
  if (!budget?.vibe_budget || !budget?.api_budget) return null;
  return {
    vibe_budget: budget.vibe_budget.usage_percentage,
    api_budget: budget.api_budget.usage_percentage,
  };
}

const samePools = (a, b) =>
  Boolean(a && b) && a.vibe_budget === b.vibe_budget && a.api_budget === b.api_budget;

/**
 * Reads both pools until two reads 3s apart agree, and returns that read.
 * Billing lags a response by a few seconds, so a reading taken sooner can
 * still be moving under requests that are already over — and the tests
 * before the pool ones send plenty. (Measured 2026-12-18: a charge landed
 * within about 8s.) A read that fails is not a sign of stillness: the last
 * good reading is what the next one is compared with, and a first read that
 * fails is retried rather than taken for an unreadable budget.
 */
async function settledPools() {
  let last = null;
  let calm = 0;
  for (let i = 0; i < 30 && calm < 2; i += 1) {
    if (i > 0) await new Promise((resolve) => setTimeout(resolve, 3000));
    const now = await readPools();
    if (!now) continue;
    calm = samePools(now, last) ? calm + 1 : 0;
    last = now;
  }
  return last;
}

/**
 * Returns the pool readings once the charge of a request already sent has
 * landed and both pools are still again.
 *
 * Stillness alone cannot tell a charge that has not landed from one that
 * has: right after the probe both pools still read the baseline. So the
 * reading must also have moved, on the pool the request is expected to
 * bill. Returns null when the budget stays unreadable or the pool never
 * moves within the wait.
 */
async function chargedPools(before, pool) {
  let last = before;
  let calm = 0;
  for (let i = 0; i < 40 && calm < 2; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const now = await readPools();
    if (!now) continue;
    calm = samePools(now, last) ? calm + 1 : 0;
    last = now;
    if (calm >= 2 && !(last[pool] > before[pool])) calm = 0;
  }
  return last[pool] > before[pool] ? last : null;
}

/** A cold prompt: a per-run nonce keeps its cost off any earlier reading. */
function probeBody(model) {
  const nonce = Math.random().toString(36).slice(2);
  return {
    model,
    messages: [{ role: "user", content: `Pool probe ${nonce}: reply with just: OK` }],
    max_tokens: 8,
  };
}

/** The pool tests start from still pools, or skip saying why. */
async function stillPoolsOrSkip(t) {
  const before = await settledPools();
  if (!before) t.skip("budget endpoint not readable with this key (no usage permission)");
  return before;
}

test("a completion through the plugin is billed to the Vibe allowance, whatever kind of key", live, async (t) => {
  // The attribution is what bills the Vibe allowance, and the plugin puts it
  // on every completion. Measured, not assumed: read both pools once they
  // are still, complete once through the plugin's loader fetch, read them
  // again until they are still, and see which one moved. Measured on
  // 2026-12-18 with a Vibe key and with an API key of one account: both
  // moved vibe_budget and left api_budget alone. (That an API key always
  // bills the API pool was this suite's belief until then; it rested on a
  // run made before the attribution was known.)
  const info = await identifyKey(API_KEY, {});
  if (info.keyType !== "vibe" && info.keyType !== "api") {
    t.skip(`whoami did not type the key (${JSON.stringify(info)}); pool unknown`);
    return;
  }
  // The model is chosen before the baseline is read: a filtered run (one
  // test only) has not filled the cache yet, and ensureSetup's probes are
  // plain unattributed requests that bill the API pool — read before them,
  // the baseline would be too low for the "must not move" check below.
  const { model } = await ensureSetup();
  const before = await stillPoolsOrSkip(t);
  if (!before) return;

  const plugin = (await import("../index.mjs")).default;
  const hooks = await plugin.server({ client: {} }, { upstreamBase: BASE });
  const loaded = await hooks.auth.loader(async () => ({ type: "api", key: API_KEY }));
  const response = await loaded.fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(probeBody(model)),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `${model} answered 200 (${text.slice(0, 300)})`);

  const after = await chargedPools(before, "vibe_budget");
  assert.ok(after, `vibe_budget moved for a ${info.keyType} key (still ${before.vibe_budget})`);
  assert.equal(
    after.api_budget,
    before.api_budget,
    `api_budget must not move for a ${info.keyType} key (${before.api_budget} -> ${after.api_budget})`
  );
});

test("a completion without the attribution is billed to the API allowance, whatever kind of key", live, async (t) => {
  // The same key and the CLI's User-Agent, but no metadata: the API
  // allowance. That is what any third-party tool gets, and where Mistral's
  // 2026-12-01 rule points usage from non-Mistral products. Measured on
  // 2026-12-18 with a Vibe key and with an API key of one account.
  // The model is chosen before the baseline, as in the test above.
  const { model } = await ensureSetup();
  const before = await stillPoolsOrSkip(t);
  if (!before) return;

  const reply = await chat(probeBody(model));
  assert.equal(reply.status, 200, `${model} answered 200 (${JSON.stringify(reply.json).slice(0, 300)})`);

  const after = await chargedPools(before, "api_budget");
  assert.ok(after, `api_budget moved (still ${before.api_budget})`);
  assert.equal(
    after.vibe_budget,
    before.vibe_budget,
    `vibe_budget must not move (${before.vibe_budget} -> ${after.vibe_budget})`
  );
});
