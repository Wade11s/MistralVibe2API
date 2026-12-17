/**
 * Catalog consistency: the static model list and the price table must agree,
 * and the Vibe CLI's wire names must be offered. A new model added to one
 * place but not the other fails here instead of silently mispricing usage.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { MODELS, MODEL_PRICES } from "../src/core.mjs";

test("the Vibe CLI's wire names are in the catalog", () => {
  // The harness LocalModelRoute default and its utility routes: these are the
  // names the official client sends, so the proxy must offer them. Since
  // 3.2.2 `mistral-vibe-cli-latest` / `-with-tools` name whatever the plan's
  // catalog maps them to (Medium 3.5 up to 3.1.5); `-fast` is still the
  // utility model the CLI sends.
  for (const id of [
    "mistral-vibe-cli-latest",
    "mistral-vibe-cli-with-tools",
    "mistral-vibe-cli-fast",
  ]) {
    assert.ok(MODELS[id], `${id} is offered`);
  }
});

test("every catalog model has a price entry (possibly null)", () => {
  const missing = Object.keys(MODELS).filter((id) => !(id in MODEL_PRICES));
  assert.deepEqual(missing, [], `missing price entries: ${missing.join(", ")}`);
});

test("every non-null price is positive and complete", () => {
  for (const [id, price] of Object.entries(MODEL_PRICES)) {
    if (price == null) continue;
    assert.ok(price.input > 0, `${id} input price > 0`);
    assert.ok(price.output > 0, `${id} output price > 0`);
    if (price.cachedInput != null) {
      assert.ok(price.cachedInput >= 0, `${id} cached price >= 0`);
      assert.ok(
        price.cachedInput <= price.input,
        `${id} cached price is not above the input price`
      );
    }
  }
});

test("priced models are all in the catalog", () => {
  const orphans = Object.keys(MODEL_PRICES).filter((id) => !(id in MODELS));
  assert.deepEqual(orphans, [], `prices without a model: ${orphans.join(", ")}`);
});

test("every catalog model has limits and a tool flag", () => {
  for (const [id, model] of Object.entries(MODELS)) {
    assert.ok(model.name, `${id} has a name`);
    assert.ok(
      Number.isInteger(model.limit?.context) && model.limit.context > 0,
      `${id} has a positive context limit`
    );
    assert.ok(
      Number.isInteger(model.limit?.output) && model.limit.output > 0,
      `${id} has a positive output limit`
    );
    assert.equal(typeof model.tool_call, "boolean", `${id} declares tool_call`);
  }
});

test("the CLI's default model and the hosted lineup are priced as published", () => {
  // docs.mistral.ai/inference/pricing, read 2026-12-17 (USD per million
  // tokens, standard tier). GLM 5.4 joined the lineup on 2026-12-02 at the
  // GLM 5.3 rates; Large 4 is the CLI's built-in default.
  assert.deepEqual(MODEL_PRICES["mistral-large-4-0"], { input: 0.7, cachedInput: 0.07, output: 2.1 });
  assert.deepEqual(MODEL_PRICES["zai-glm-5-4"], { input: 1.4, cachedInput: 0.14, output: 4.4 });
  assert.deepEqual(MODEL_PRICES["zai-glm-5-3"], { input: 1.4, cachedInput: 0.14, output: 4.4 });
  assert.deepEqual(MODEL_PRICES["deepseek-v4-1-flash-1017"], {
    input: 0.3,
    cachedInput: 0.007,
    output: 1.2,
  });
});
