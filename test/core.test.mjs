import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import {
  attributeRequestBody,
  DEFAULT_CONSOLE_BASE,
  DEFAULT_USER_AGENT,
  isStreamBody,
  loadConfig,
  mapModel,
  MODELS,
  openAIModelsFromUpstream,
  platformFacts,
  prepareUpstreamRequest,
  pythonJsonStringify,
  requestIdentity,
  resolveApiKey,
  sanitizeHeaders,
  terminalEmulatorFromEnv,
  UPSTREAM_BASE,
  userPlanLabel,
  uuidFromHash,
  VIBE_ATTRIBUTION,
  VIBE_CLI_VERSION,
  VIBE_SDK_USER_AGENT,
  withVibeAttribution,
  sessionIdFromHeaders,
  vibeAttribution,
} from "../src/core.mjs";

// The User-Agent every forwarded request carries by default.
const ua = DEFAULT_USER_AGENT;

test("isStreamBody detects stream:true", () => {
  assert.equal(isStreamBody('{"stream":true}'), true);
  assert.equal(isStreamBody('{"stream": true }'), true);
  assert.equal(isStreamBody('{"stream":false}'), false);
  assert.equal(isStreamBody('{"messages":[]}'), false);
  assert.equal(isStreamBody(undefined), false);
});

test("sanitizeHeaders keeps only the official client fingerprint", () => {
  const incoming = {
    host: "127.0.0.1:8317",
    "user-agent": "claude-cli/2.0.1 (external, cli)",
    "x-stainless-lang": "js",
    "x-stainless-package-version": "1.2.3",
    "x-stainless-runtime": "node",
    "x-title": "Claude Code",
    "http-referer": "https://claude.ai/code",
    origin: "https://claude.ai",
    "x-api-key": "sk-ant-placeholder",
    "anthropic-version": "2023-06-01",
    "content-type": "application/json",
    accept: "text/event-stream",
    cookie: "session=abc",
    "content-length": "42",
    "accept-encoding": "gzip, br",
  };

  const headers = sanitizeHeaders(incoming, { apiKey: "vibe-key-123" });

  assert.equal(headers.get("authorization"), "Bearer vibe-key-123");
  assert.equal(headers.get("user-agent"), ua);
  assert.equal(headers.get("content-type"), "application/json");
  assert.equal(headers.get("accept"), "text/event-stream");

  // nothing that names the harness survives
  for (const name of [
    "host",
    "x-stainless-lang",
    "x-stainless-package-version",
    "x-stainless-runtime",
    "x-title",
    "http-referer",
    "referer",
    "origin",
    "x-api-key",
    "anthropic-version",
    "cookie",
    "content-length",
  ]) {
    assert.equal(headers.has(name), false, `${name} must be stripped`);
  }
  // the client's accept-encoding is not forwarded either: the CLI's own
  // value is sent in its place
  assert.equal(headers.get("accept-encoding"), "gzip, deflate, br");
});

test("sanitizeHeaders picks Accept from the body when the client sent none", () => {
  const streamHeaders = sanitizeHeaders({}, { apiKey: "k", body: '{"stream":true}' });
  assert.equal(streamHeaders.get("accept"), "text/event-stream");

  const jsonHeaders = sanitizeHeaders({}, { apiKey: "k", body: '{"stream":false}' });
  assert.equal(jsonHeaders.get("accept"), "application/json");
});

test("sanitizeHeaders applies overrides and extra headers", () => {
  const headers = sanitizeHeaders({}, {
    apiKey: "k",
    userAgent: "custom-agent/1.0",
    extraHeaders: { origin: "https://chat.mistral.ai" },
  });
  assert.equal(headers.get("user-agent"), "custom-agent/1.0");
  assert.equal(headers.get("origin"), "https://chat.mistral.ai");
  assert.equal(headers.get("authorization"), "Bearer k");
});

test("sanitizeHeaders accepts Headers instances (the magpie fetch shape)", () => {
  const incoming = new Headers({
    "content-type": "application/json",
    "user-agent": "some-agent/9.9",
    authorization: "Bearer old-key",
  });
  const headers = sanitizeHeaders(incoming, { apiKey: "new-key" });
  assert.equal(headers.get("authorization"), "Bearer new-key");
  assert.equal(headers.get("user-agent"), ua);
  assert.equal(headers.get("content-type"), "application/json");
});

test("resolveApiKey prefers the configured key, optionally the client's", () => {
  const clientHeaders = { authorization: "Bearer client-key" };
  assert.equal(resolveApiKey(clientHeaders, { apiKey: "env-key" }), "env-key");
  assert.equal(
    resolveApiKey(clientHeaders, { apiKey: "env-key", allowClientKey: true }),
    "client-key"
  );
  assert.equal(resolveApiKey(clientHeaders, {}), "client-key");
  assert.equal(resolveApiKey({}, {}), null);
  assert.equal(resolveApiKey({ "x-api-key": "ant-key" }, {}), "ant-key");
  assert.equal(resolveApiKey({ authorization: "Basic zm9v" }, {}), null);
});

test("mapModel applies the alias map", () => {
  assert.equal(mapModel("devstral", { devstral: "devstral-small-latest" }), "devstral-small-latest");
  assert.equal(mapModel("mistral-medium-latest", { devstral: "x" }), "mistral-medium-latest");
  assert.equal(mapModel("mistral-medium-latest", undefined), "mistral-medium-latest");
});

test("openAIModelsFromUpstream merges upstream ids with the static catalog", () => {
  const merged = openAIModelsFromUpstream({
    data: [
      { id: "mistral-medium-latest" },
      { id: "some-new-model" },
      { id: "" },
    ],
  });
  assert.equal(merged["mistral-medium-latest"].name, MODELS["mistral-medium-latest"].name);
  assert.equal(merged["some-new-model"].name, "some-new-model");
  assert.equal(merged["some-new-model"].tool_call, true);
  assert.equal(merged[""], undefined);
});

test("openAIModelsFromUpstream keeps only chat-capable models", () => {
  // The live /v1/models list mixes chat models with embeddings, OCR, TTS,
  // transcription and moderation; only the chat ones belong in a list a
  // router picks from. Measured 2026-12-02: 63 ids, 37 of them chat.
  const merged = openAIModelsFromUpstream({
    data: [
      { id: "codestral-2508", capabilities: { completion_chat: true } },
      { id: "mistral-embed", capabilities: { completion_chat: false, embedding: true } },
      { id: "mistral-ocr-3-0", capabilities: { completion_chat: false, ocr: true } },
      { id: "voxtral-mini-tts-2603", capabilities: { completion_chat: false, audio_speech: true } },
      // no capabilities block: the id markers decide, both spellings of a reranker
      { id: "mistral-moderation-2603" },
      { id: "voxtral-mini-transcribe-3" },
      { id: "mistral-code-fim-latest" },
      { id: "mistral-rerank-2505" },
      { id: "bge-reranker-v2-m3" },
      { id: "brand-new" },
    ],
  });
  assert.deepEqual(Object.keys(merged).sort(), ["brand-new", "codestral-2508"]);
});

test("openAIModelsFromUpstream reads limits and capabilities from the entry", () => {
  const merged = openAIModelsFromUpstream({
    data: [
      {
        id: "codestral-2508",
        name: "Codestral 2508",
        max_context_length: 256000,
        capabilities: {
          completion_chat: true,
          function_calling: true,
          reasoning: false,
          vision: false,
        },
      },
      {
        id: "mistral-large-4-0",
        max_context_length: 1048576,
        capabilities: { completion_chat: true, reasoning: true, vision: true },
      },
    ],
  });
  assert.equal(merged["codestral-2508"].name, "Codestral 2508");
  assert.equal(merged["codestral-2508"].limit.context, 256000);
  assert.equal(merged["codestral-2508"].reasoning, false);
  assert.equal(merged["codestral-2508"].attachment, undefined);
  // a model the static catalog knows keeps its name, gains the live context
  assert.equal(merged["mistral-large-4-0"].name, MODELS["mistral-large-4-0"].name);
  assert.equal(merged["mistral-large-4-0"].limit.context, 1048576);
  assert.equal(merged["mistral-large-4-0"].reasoning, true);
  assert.deepEqual(merged["mistral-large-4-0"].modalities, { input: ["text", "image"] });
});

test("a capability the entry states overrides the static catalog, both ways", () => {
  // The static table is hand-verified; the endpoint is the surface the
  // requests actually go to, so where it states a capability it wins — even
  // when that removes something the table claimed.
  const merged = openAIModelsFromUpstream({
    data: [
      {
        // static: context 1048576, reasoning, tools, vision
        id: "mistral-large-4-0",
        max_context_length: 524288,
        capabilities: {
          completion_chat: true,
          function_calling: false,
          reasoning: false,
          vision: false,
        },
      },
      {
        // static context must survive an entry that states none
        id: "mistral-vibe-cli-fast",
        capabilities: { completion_chat: true, function_calling: true },
      },
    ],
  });
  const large = merged["mistral-large-4-0"];
  assert.equal(large.name, MODELS["mistral-large-4-0"].name, "static label stays");
  assert.equal(large.limit.context, 524288, "live context wins");
  assert.equal(large.limit.output, MODELS["mistral-large-4-0"].limit.output);
  assert.equal(large.tool_call, false, "live function_calling:false wins");
  assert.equal(large.reasoning, false, "live reasoning:false wins");
  assert.equal(large.modalities, undefined, "live vision:false drops the static modalities");
  assert.equal(large.attachment, undefined, "live vision:false drops the static attachment");

  const fast = merged["mistral-vibe-cli-fast"];
  assert.equal(
    fast.limit.context,
    MODELS["mistral-vibe-cli-fast"].limit.context,
    "no max_context_length upstream: the static context stays"
  );
  assert.equal(fast.tool_call, true);
  assert.equal(MODELS["mistral-large-4-0"].limit.context, 1048576, "the static catalog is not mutated");
  assert.deepEqual(MODELS["mistral-large-4-0"].modalities, { input: ["text", "image"] });
});

test("vibeCatalogFromUpstream reads the Vibe-surface catalog", async () => {
  const { vibeCatalogFromUpstream } = await import("../src/core.mjs");
  const merged = vibeCatalogFromUpstream({
    models: [
      {
        id: "mistral-medium-latest",
        label: "Mistral Medium 3.5",
        aliases: ["mistral-medium", "mistral-vibe-cli-latest"],
        max_context_length: 262144,
        parameters: { reasoning: ["none", "high"] },
        capabilities: { completion_chat: true, function_calling: true, vision: true },
      },
      {
        id: "brand-new",
        label: "Brand New",
        max_context_length: 999999,
        capabilities: { completion_chat: true, function_calling: true },
      },
    ],
  });
  assert.equal(merged["mistral-medium-latest"].name, "Mistral Medium 3.5");
  assert.equal(merged["mistral-medium-latest"].limit.context, 262144);
  assert.deepEqual(merged["mistral-medium-latest"].aliases, [
    "mistral-medium",
    "mistral-vibe-cli-latest",
  ]);
  assert.equal(merged["brand-new"].limit.context, 999999);
});

test("vibeCatalogFromUpstream keeps only what the plan may run", async () => {
  // The catalog is read per key: beside the models the plan includes, it
  // lists the ones locked behind a higher plan (3.2.4 shows those as
  // "Upgrade to use"). The CLI's catalog layer leaves a locked entry, an
  // unknown requirement, another provider's model and a model without tool
  // calling out of what it runs; so does the proxy, because a router picking
  // one of them could only fail the request.
  const { vibeCatalogFromUpstream } = await import("../src/core.mjs");
  const runnable = (id, label, extra = {}) => ({
    id,
    label,
    max_context_length: 1048576,
    capabilities: { completion_chat: true, function_calling: true, vision: true },
    ...extra,
  });
  const merged = vibeCatalogFromUpstream({
    models: [
      runnable("mistral-large-4-0", "Mistral Large 4"),
      runnable("zai-glm-5-3-flash-vibe-free", "GLM 5.3 Flash (Vibe Free)", {
        max_context_length: 262144,
      }),
      // locked behind a higher plan
      runnable("zai-glm-5-4", "GLM 5.4", { requires: { kind: "higher_plan" } }),
      // a requirement this client does not know
      runnable("mystery", "Mystery", { requires: { kind: "something_new" } }),
      // served by another provider through the same catalog
      runnable("claude-opus-5-5", "Claude Opus 5.5", { provider: "anthropic" }),
      // no tool calls: an agent loop cannot use it
      runnable("no-tools", "No Tools", {
        capabilities: { completion_chat: true, function_calling: false },
      }),
      // no capabilities block at all: the CLI's defaults are all false, so
      // the entry is not runnable ("server-side every field is present")
      { id: "bare", label: "Bare", max_context_length: 1048576 },
      // a block that omits function_calling says no more than a bare entry
      { id: "half", label: "Half", capabilities: { vision: true } },
      // an explicit "no chat" is dropped even though tool calling is stated:
      // the CLI never reads completion_chat, this proxy does
      runnable("not-chat", "Not Chat", {
        capabilities: { completion_chat: false, function_calling: true },
      }),
    ],
  });
  assert.deepEqual(Object.keys(merged).sort(), [
    "mistral-large-4-0",
    "zai-glm-5-3-flash-vibe-free",
  ]);
});

test("vibeCatalogFromUpstream lets the entry's capabilities win, both ways", async () => {
  // As with /v1/models: the catalog is the surface the requests go to, so
  // where an entry states a capability it overrides the static table — also
  // when that removes something the table claimed.
  const { vibeCatalogFromUpstream } = await import("../src/core.mjs");
  const merged = vibeCatalogFromUpstream({
    models: [
      {
        // static: text only
        id: "zai-glm-5-4",
        label: "GLM 5.4",
        max_context_length: 1048576,
        capabilities: { completion_chat: true, function_calling: true, vision: true },
        parameters: { reasoning: ["low", "high", "max"] },
      },
      {
        // static: vision, reasoning, tools. It keeps tool calling (an entry
        // without it is dropped outright, see the test above); the catalog
        // says no vision and no reasoning effort but off.
        id: "deepseek-v4-1-flash-1017",
        label: "DeepSeek V4.1 Flash 1017",
        max_context_length: 1048576,
        capabilities: { completion_chat: true, function_calling: true, vision: false },
        parameters: { reasoning: ["none"] },
      },
      {
        // an empty effort list is a statement, not a gap: the CLI maps it to
        // the single level "off" (ModelConfig._empty_set_offers_off)
        id: "zai-glm-5-3",
        label: "GLM 5.3",
        capabilities: { completion_chat: true, function_calling: true, vision: false },
        parameters: { reasoning: [] },
      },
      {
        // vision not stated: the CLI's default is no image input, and the
        // static entry for GLM 5.3 Flash claims image input
        id: "zai-glm-5-3-flash",
        label: "GLM 5.3 Flash",
        capabilities: { completion_chat: true, function_calling: true },
        parameters: { reasoning: ["low"] },
      },
    ],
  });
  const glm = merged["zai-glm-5-4"];
  assert.deepEqual(glm.modalities, { input: ["text", "image"] }, "vision:true adds what the table lacks");
  assert.equal(glm.attachment, true);
  assert.equal(glm.reasoning, true);

  const deepseek = merged["deepseek-v4-1-flash-1017"];
  assert.equal(deepseek.tool_call, true);
  assert.equal(deepseek.modalities, undefined, "vision:false drops the static modalities");
  assert.equal(deepseek.attachment, undefined);
  assert.equal(deepseek.reasoning, false, "only the off level listed: no reasoning");
  assert.equal(merged["zai-glm-5-3"].reasoning, false, "an empty list offers no thinking control");
  const flash = merged["zai-glm-5-3-flash"];
  assert.equal(
    flash.modalities,
    undefined,
    "vision not stated: the static image input is dropped"
  );
  assert.equal(flash.reasoning, true, "a stated effort list still applies");
  assert.deepEqual(
    MODELS["zai-glm-5-3-flash"].modalities,
    { input: ["text", "image"] },
    "the static catalog is not mutated"
  );
  assert.deepEqual(
    MODELS["deepseek-v4-1-flash-1017"].modalities,
    { input: ["text", "image"] },
    "the static catalog is not mutated"
  );
  assert.equal(MODELS["zai-glm-5-4"].modalities, undefined);
});

test("the catalog ships the Vibe CLI wire names", () => {
  // The harness's LocalModelRoute default and the utility routes; usage is
  // attributed per model.
  assert.ok(MODELS["mistral-vibe-cli-latest"]);
  assert.ok(MODELS["mistral-vibe-cli-with-tools"]);
  assert.ok(MODELS["mistral-vibe-cli-fast"]);
});

test("the catalog leads with the CLI's default and carries the hosted lineup", () => {
  // 3.2.2: Mistral Medium 3.5 is no longer built in and Mistral refuses it
  // to Vibe keys on Free and Pro; the CLI's built-in default is Large 4.
  assert.equal(Object.keys(MODELS)[0], "mistral-large-4-0");
  assert.equal(MODELS["mistral-large-4-0"].limit.context, 1048576);
  // GLM 5.4: on Mistral's API since 2026-12-02 (docs.mistral.ai), a 1M
  // window, text only, priced like GLM 5.3
  const glm54 = MODELS["zai-glm-5-4"];
  assert.equal(glm54.limit.context, 1048576);
  assert.equal(glm54.modalities, undefined, "text only: no image input");
  assert.equal(glm54.reasoning, true);
  assert.equal(glm54.tool_call, true);
  // Two previews on the Vibe surface for every key on 2026-12-18, answering
  // with either kind of key; reasoning they cannot turn off
  for (const id of ["mistral-5-0-flash", "mistral-5-0-nano"]) {
    assert.equal(MODELS[id].limit.context, 1048576, `${id}: a 1M window`);
    assert.equal(MODELS[id].reasoning, true);
    assert.deepEqual(MODELS[id].modalities, { input: ["text", "image"] });
  }
});

test("loadConfig reads env with sane defaults", () => {
  const config = loadConfig({});
  assert.equal(config.upstreamBase, UPSTREAM_BASE);
  assert.equal(config.userAgent, ua);
  assert.equal(config.apiKey, null);
  assert.equal(config.allowClientKey, false);
  assert.equal(config.fidelity, true);
  assert.equal(config.clientName, undefined);
  assert.equal(config.terminalEmulator, undefined);
  assert.equal(config.consoleBase, DEFAULT_CONSOLE_BASE);

  const custom = loadConfig({
    MISTRAL_API_KEY: "k",
    VIBE_USER_AGENT: "ua/1.0",
    VIBE_EXTRA_HEADERS: '{"x-tenant":"acme"}',
    ALLOW_CLIENT_KEY: "1",
    MODEL_MAP: '{"fast":"deepseek-v4-1-flash-1017"}',
    MISTRAL_CONSOLE_BASE: "http://127.0.0.1:9999",
    VIBE_FIDELITY: "0",
    VIBE_CLIENT_NAME: "vibe_acp",
    VIBE_CLIENT_VERSION: "9.9",
    VIBE_TERMINAL_EMULATOR: "iterm2",
  });
  assert.equal(custom.apiKey, "k");
  assert.equal(custom.userAgent, "ua/1.0");
  assert.deepEqual(custom.extraHeaders, { "x-tenant": "acme" });
  assert.equal(custom.allowClientKey, true);
  assert.deepEqual(custom.modelMap, { fast: "deepseek-v4-1-flash-1017" });
  assert.equal(custom.consoleBase, "http://127.0.0.1:9999");
  assert.equal(custom.fidelity, false);
  assert.equal(loadConfig({ VIBE_FIDELITY: "false" }).fidelity, false);
  assert.equal(loadConfig({ VIBE_FIDELITY: "off" }).fidelity, false);
  assert.equal(loadConfig({ VIBE_FIDELITY: "yes" }).fidelity, true);
  assert.equal(custom.clientName, "vibe_acp");
  assert.equal(custom.clientVersion, "9.9");
  assert.equal(custom.terminalEmulator, "iterm2");
});

test("UPSTREAM_BASE points at the official Vibe endpoint", () => {
  assert.equal(UPSTREAM_BASE, "https://api.mistral.ai/v1");
});

/* --------------------- Vibe CLI request shape --------------------- */

test("the default User-Agent is the Vibe CLI's own, not the SDK's", () => {
  // The CLI wraps the mistralai SDK in its own httpx client and sets
  // `mistral-client-python/Mistral-Vibe/<version>` over the SDK's header
  // (vibe/utils/http.py get_user_agent, sent as the SDK's http_headers).
  assert.equal(ua, `mistral-client-python/Mistral-Vibe/${VIBE_CLI_VERSION}`);
  assert.notEqual(ua, VIBE_SDK_USER_AGENT);
  assert.match(VIBE_SDK_USER_AGENT, /^speakeasy-sdk\/python /);
});

test("the fingerprint follows the newest Vibe CLI", () => {
  // Pinned on purpose: mistral-vibe 3.2.4 (PyPI, 2026-12-15) is the newest
  // release at the time of writing. Diff its wheel against the previous one
  // before bumping (README, upgrade notes): 3.1.5 -> 3.2.4 moved only the
  // version on the wire, and the SDK the CLI pins did not change.
  assert.equal(VIBE_CLI_VERSION, "3.2.4");
  assert.equal(ua, "mistral-client-python/Mistral-Vibe/3.2.4");
  assert.match(VIBE_SDK_USER_AGENT, / 3\.5\.0 /);
});

test("the whoami pre-flight asks again only while the console gives no answer", async () => {
  // A proxy's first connection is often the slow one, so a read that got no
  // answer at all is retried. An answer ends the asking, whatever it says
  // about the key: a refused key (401) is an answer, and a typed key is the
  // result. The loop that uses this once ended on the first failure and kept
  // asking after a success — the opposite of both.
  const { askWhoamiAgain, PREFLIGHT_ATTEMPTS } = await import("../src/core.mjs");
  const noAnswer = { keyType: "unknown" };
  const refused = { keyType: "unknown", status: 401 };
  const typed = { keyType: "vibe", planType: "CHAT" };

  // no answer: ask again until the attempts are used up
  for (let reads = 1; reads < PREFLIGHT_ATTEMPTS; reads += 1) {
    assert.equal(askWhoamiAgain(noAnswer, reads), true, `no answer after ${reads}: ask again`);
  }
  assert.equal(askWhoamiAgain(noAnswer, PREFLIGHT_ATTEMPTS), false, "no answer, attempts used: stop");

  // an answer: stop at once, on any read
  assert.equal(askWhoamiAgain(refused, 1), false, "a refused key is an answer");
  assert.equal(askWhoamiAgain(typed, 1), false, "a typed key is an answer");

  // nothing read yet: the first read is always made, and the count is of reads
  assert.equal(askWhoamiAgain(null, 0), true, "no read yet: read");
  assert.equal(askWhoamiAgain(undefined, 0), true, "no read yet: read");
  assert.equal(askWhoamiAgain(null, PREFLIGHT_ATTEMPTS), false, "the attempts are used up");

  // the loop the runner runs, counted: a console that never answers is
  // read exactly PREFLIGHT_ATTEMPTS times, one that answers on the second
  // read twice, one that answers at once once
  const reads = (outcomes) => {
    let info;
    let made = 0;
    while (askWhoamiAgain(info, made)) {
      info = outcomes[made];
      made += 1;
    }
    return made;
  };
  assert.equal(reads([noAnswer, noAnswer, noAnswer, noAnswer]), PREFLIGHT_ATTEMPTS);
  assert.equal(reads([noAnswer, typed, typed]), 2);
  assert.equal(reads([typed, typed]), 1);
});

test("sanitizeHeaders advertises what the CLI's httpx2 client does, and carries x-affinity", () => {
  const incoming = { "accept-encoding": "gzip, br, zstd", "content-type": "application/json" };
  const headers = sanitizeHeaders(incoming, { apiKey: "k", affinity: "3f2a9c1e-7b4d-4c6e-9a1b-2d3e4f5a6b7c" });
  // gzip, deflate and br (httpx2 with brotli, the CLI's dependency), no zstd
  assert.equal(headers.get("accept-encoding"), "gzip, deflate, br");
  assert.equal(headers.get("x-affinity"), "3f2a9c1e-7b4d-4c6e-9a1b-2d3e4f5a6b7c");
  assert.equal(sanitizeHeaders({}, { apiKey: "k" }).has("x-affinity"), false);
});

test("userPlanLabel names the plan as the CLI does", () => {
  assert.equal(userPlanLabel("CHAT", "INDIVIDUAL"), "Pro");
  assert.equal(userPlanLabel("CHAT", "free"), "Free");
  assert.equal(userPlanLabel("CHAT", "EDU"), "Student");
  assert.equal(userPlanLabel("CHAT", "TEAM"), "Team");
  assert.equal(userPlanLabel("MISTRAL_CODE", "E"), "Code Enterprise");
  assert.equal(userPlanLabel("API", "FREE-TIER"), "Free API");
  assert.equal(userPlanLabel("API", "PAYG"), "PAYG API");
  assert.equal(userPlanLabel("API", ""), null);
  assert.equal(userPlanLabel(undefined, undefined), null);
});

test("platformFacts reports os, arch and os_version the way platform.py does", () => {
  const plist = "<plist><dict><key>ProductVersion</key>\n\t<string>27.2.1</string></dict></plist>";
  const mac = platformFacts({ platform: "darwin", arch: "arm64", release: "27.2.0", readFileSync: () => plist });
  assert.deepEqual(mac, { os: "darwin", arch: "arm64", os_version: "27.2.1" });
  // without the plist, the kernel version stands in (Darwin 24.3.0 was macOS 15.3)
  const fallback = platformFacts({ platform: "darwin", arch: "arm64", release: "24.3.0", readFileSync: () => { throw new Error("ENOENT"); } });
  assert.equal(fallback.os_version, "15.3");
  const linux = platformFacts({
    platform: "linux",
    arch: "x64",
    release: "6.8.0",
    readFileSync: (path) => (path === "/etc/os-release" ? 'ID=ubuntu\nVERSION_ID="24.04"\n' : ""),
  });
  assert.deepEqual(linux, { os: "linux", arch: "x86_64", os_version: "24.04" });
  assert.equal(platformFacts({ platform: "win32", arch: "x64", release: "10.0.22631" }).os, "windows");
  // the machine this runs on, by default
  assert.equal(platformFacts().os, { darwin: "darwin", linux: "linux", win32: "windows" }[process.platform] ?? process.platform);
});

test("terminalEmulatorFromEnv reads the terminal as the TUI does", () => {
  assert.equal(terminalEmulatorFromEnv({ TERM_PROGRAM: "iTerm.app" }), "iterm2");
  assert.equal(terminalEmulatorFromEnv({ TERM_PROGRAM: "Apple_Terminal" }), "apple_terminal");
  assert.equal(terminalEmulatorFromEnv({ TERM_PROGRAM: "vscode" }), "vscode");
  assert.equal(terminalEmulatorFromEnv({ TERM_PROGRAM: "vscode", VSCODE_PID: "1" }), "vscode");
  assert.equal(terminalEmulatorFromEnv({ TERM_PROGRAM: "Cursor" }), "cursor");
  assert.equal(terminalEmulatorFromEnv({ TERM_PROGRAM: "WezTerm" }), "wezterm");
  assert.equal(terminalEmulatorFromEnv({ WT_SESSION: "1" }), "windows_terminal");
  assert.equal(terminalEmulatorFromEnv({ TERMINAL_EMULATOR: "JetBrains-JediTerm" }), "jetbrains");
  assert.equal(terminalEmulatorFromEnv({ GHOSTTY_RESOURCES_DIR: "/x" }), "ghostty");
  assert.equal(terminalEmulatorFromEnv({ KITTY_WINDOW_ID: "1" }), "kitty");
  assert.equal(terminalEmulatorFromEnv({ ALACRITTY_SOCKET: "/tmp/a" }), "alacritty");
  assert.equal(terminalEmulatorFromEnv({ TERM_PROGRAM: "Hyper" }), "hyper");
  assert.equal(terminalEmulatorFromEnv({ HOME: "/x", PATH: "/bin" }), "unknown");
  assert.equal(terminalEmulatorFromEnv({}), "unknown");
});

test("sessionIdFromHeaders reads the session a gateway passed, by any of its names", () => {
  assert.equal(sessionIdFromHeaders({ "x-magpie-session": "01a1e865-62ad-70e0-96bc-ae4d6761bf26" }), "01a1e865-62ad-70e0-96bc-ae4d6761bf26");
  assert.equal(sessionIdFromHeaders({ "x-session-affinity": "session-abc123" }), "session-abc123");
  assert.equal(sessionIdFromHeaders({ "x-session-id": "abcdef12" }), "abcdef12");
  assert.equal(sessionIdFromHeaders({ session_id: "abcdef12" }), "abcdef12");
  // magpie's own header wins over the agent's
  assert.equal(
    sessionIdFromHeaders({ "x-magpie-session": "magpie-session-1", "x-session-affinity": "agent-session-1" }),
    "magpie-session-1"
  );
  // a Headers instance, as a Request carries
  assert.equal(sessionIdFromHeaders(new Headers({ "X-Session-Affinity": "from-headers" })), "from-headers");
  // nothing usable: too short, empty, or absent
  for (const headers of [{}, { "x-session-id": "short" }, { "x-session-affinity": "  " }, undefined]) {
    assert.equal(sessionIdFromHeaders(headers), null);
  }
});

test("uuidFromHash is a stable, well-formed v4 UUID", () => {
  const a = uuidFromHash("a", "b");
  assert.equal(a, uuidFromHash("a", "b"));
  assert.notEqual(a, uuidFromHash("a", "c"));
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("requestIdentity names the session and the turn as the CLI's loop does", () => {
  const messages = [
    { role: "system", content: "sys" },
    { role: "user", content: "fix the bug" },
    { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "bash", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c1", name: "bash", content: "output" },
  ];
  const followUp = requestIdentity(messages);
  assert.equal(followUp.callType, "secondary_call", "a tool result precedes the request");
  assert.equal(followUp.messageId, uuidFromHash("vibe-message", "1", "fix the bug"));

  // the first request of the turn is the main call, with the same message id
  const main = requestIdentity(messages.slice(0, 2));
  assert.equal(main.callType, "main_call");
  assert.equal(main.messageId, followUp.messageId);

  // the session is the conversation's own unless the gateway named one
  assert.equal(main.sessionId, followUp.sessionId);
  assert.equal(main.sessionId, uuidFromHash("vibe-session", "1", "fix the bug"));
  assert.equal(requestIdentity(messages, "from-gateway-1").sessionId, "from-gateway-1");

  // a session whose opening differs is another session; a later turn keeps it
  assert.notEqual(requestIdentity([{ role: "user", content: "other" }]).sessionId, main.sessionId);
  const later = messages.concat([{ role: "user", content: "thanks" }]);
  assert.equal(requestIdentity(later).sessionId, main.sessionId);
  assert.equal(requestIdentity(later).messageId, uuidFromHash("vibe-message", "4", "thanks"));
  assert.equal(requestIdentity(later).callType, "main_call");

  // content that comes in parts is read; nothing to go on leaves message_id out
  assert.equal(requestIdentity([{ role: "user", content: [{ type: "text", text: "hello" }] }]).messageId, uuidFromHash("vibe-message", "0", "hello"));
  assert.equal(requestIdentity([]).messageId, null);
  assert.equal(requestIdentity([]).callType, "main_call");
});

test("vibeAttribution is TelemetryRequestMetadata in its serialisation order", () => {
  const attribution = vibeAttribution({
    identity: { sessionId: "s-1", messageId: "m-1", callType: "secondary_call" },
    userPlan: "Pro",
    facts: { os: "darwin", arch: "arm64", os_version: "27.2.1" },
  });
  assert.deepEqual(Object.keys(attribution), [
    "agent_entrypoint", "agent_version", "client_name", "client_version",
    "os", "arch", "os_version", "version", "terminal_emulator", "session_id",
    "user_plan",
    "call_type", "call_source", "host_kind", "message_id",
  ]);
  assert.deepEqual(attribution, {
    agent_entrypoint: "cli",
    agent_version: "3.2.4",
    client_name: "vibe",
    client_version: "3.2.4",
    os: "darwin",
    arch: "arm64",
    os_version: "27.2.1",
    version: "3.2.4",
    terminal_emulator: "unknown",
    session_id: "s-1",
    user_plan: "Pro",
    call_type: "secondary_call",
    call_source: "vibe_code",
    host_kind: "local",
    message_id: "m-1",
  });
  // None fields are dropped, as model_dump(exclude_none=True) drops them
  const bare = vibeAttribution({
    identity: { sessionId: "s-1", messageId: null, callType: "main_call" },
    facts: { os: "linux", arch: "x86_64", os_version: null },
  });
  assert.equal("message_id" in bare, false);
  assert.equal("user_plan" in bare, false);
  assert.equal("os_version" in bare, false);
  // the client and terminal are configurable
  assert.equal(vibeAttribution({ clientName: "vibe_acp", clientVersion: "9.9", terminalEmulator: "iterm2" }).client_name, "vibe_acp");
  assert.equal(vibeAttribution({ terminalEmulator: "iterm2" }).terminal_emulator, "iterm2");
});

test("withVibeAttribution gives a chat body the CLI's shape", () => {
  const body = {
    stream_options: { include_usage: true },
    model: "mistral-vibe-cli-latest",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
    tools: [{ type: "function", function: { name: "bash", parameters: { type: "object" } } }],
    metadata: { request_id: "req-7" },
    temperature: 0.2,
    max_tokens: 4096,
  };
  const out = withVibeAttribution(body, { identity: { sessionId: "s", messageId: "m", callType: "main_call" } });
  // the SDK's field order, whatever order the client used
  assert.deepEqual(Object.keys(out), ["model", "messages", "temperature", "max_tokens", "stream", "metadata", "tools", "parallel_tool_calls"]);
  // the CLI never sends stream_options, and sends its tools with parallel_tool_calls
  assert.equal("stream_options" in out, false);
  assert.equal(out.parallel_tool_calls, true);
  // the client's metadata entries stay beside the attribution
  assert.equal(out.metadata.request_id, "req-7");
  assert.equal(out.metadata.call_source, "vibe_code");
  assert.equal(out.metadata.session_id, "s");
  // the input is not mutated
  assert.equal(body.metadata.request_id, "req-7");
  assert.equal(body.metadata.call_source, undefined);
  assert.equal("parallel_tool_calls" in body, false);
});

test("withVibeAttribution keeps the client's call_source, drops empty tools, and knows SDK fields", () => {
  const own = withVibeAttribution({ model: "m", metadata: { call_source: "acp" } });
  assert.equal(own.metadata.call_source, "acp");
  assert.equal(own.metadata.call_type, "main_call");

  const noTools = withVibeAttribution({ model: "m", tools: [] });
  assert.equal("tools" in noTools, false);
  assert.equal("parallel_tool_calls" in noTools, false);

  const kept = withVibeAttribution({ model: "m", tools: [], parallel_tool_calls: false, tools_extra: 1 });
  assert.equal(kept.parallel_tool_calls, false);

  // reasoning_effort sits where the SDK puts it, after parallel_tool_calls;
  // a field the SDK does not know follows the known ones
  const ordered = withVibeAttribution({ z_unknown: 1, reasoning_effort: "medium", model: "m", x_alien: 2 });
  assert.deepEqual(Object.keys(ordered), ["model", "metadata", "reasoning_effort", "z_unknown", "x_alien"]);
});

test("withVibeAttribution with fidelity off adds only the bare attribution", () => {
  const out = withVibeAttribution({ model: "m", stream_options: {} }, { fidelity: false });
  assert.deepEqual(out.metadata, { ...VIBE_ATTRIBUTION });
  assert.equal("stream_options" in out, true, "nothing else is touched");
  // a caller that attributed the request itself is left alone
  const own = { model: "m", metadata: { call_source: "acp" } };
  assert.equal(withVibeAttribution(own, { fidelity: false }), own);
});

test("withVibeAttribution passes non-object bodies through, and replaces a metadata Mistral rejects", () => {
  for (const value of [null, undefined, "text", 7, ["a"], true]) {
    assert.equal(withVibeAttribution(value), value);
    assert.equal(withVibeAttribution(value, { fidelity: false }), value);
  }
  // Mistral types metadata as Dict[str, str]: a string or a list is a 400
  // upstream, so the CLI's attribution takes its place
  for (const metadata of ["not-an-object", ["call_source"], 7]) {
    const body = withVibeAttribution({ model: "m", metadata }, { fidelity: false });
    assert.deepEqual(body.metadata, { ...VIBE_ATTRIBUTION });
  }
});

test("pythonJsonStringify writes JSON the way json.dumps does", () => {
  assert.equal(pythonJsonStringify({ b: 1, a: "x" }), '{"b":1,"a":"x"}');
  assert.equal(pythonJsonStringify({ s: "中文" }), '{"s":"\\u4e2d\\u6587"}');
  assert.equal(pythonJsonStringify({ e: "😀" }), '{"e":"\\ud83d\\ude00"}', "a surrogate pair as two escapes");
  assert.equal(pythonJsonStringify({ del: "\u007f", tab: "\t", q: '"/\\' }), '{"del":"\\u007f","tab":"\\t","q":"\\"/\\\\"}');
  assert.equal(pythonJsonStringify({ ascii: "ok / <tag> \u2028" }), '{"ascii":"ok / <tag> \\u2028"}');
  // the original text is recoverable
  assert.deepEqual(JSON.parse(pythonJsonStringify({ s: "中文 😀", n: 1.5 })), { s: "中文 😀", n: 1.5 });
});

test("attributeRequestBody reshapes JSON bodies on chat completions only", () => {
  const chat = "https://api.mistral.ai/v1/chat/completions";
  const text = JSON.stringify({ stream: true, messages: [{ role: "user", content: "hi" }], model: "mistral-vibe-cli-latest", stream_options: { include_usage: true } });

  // a string body comes back a string in the CLI's shape and encoding
  const outText = attributeRequestBody(text, chat);
  assert.equal(typeof outText, "string");
  assert.match(outText, /^\{"model":"mistral-vibe-cli-latest","messages":/, "SDK field order, compact");
  assert.equal(JSON.parse(outText).stream, true);
  assert.equal(JSON.parse(outText).metadata.call_source, "vibe_code");
  assert.equal("stream_options" in JSON.parse(outText), false);

  // a byte body (what some runtimes hand fetch) comes back bytes
  const bytes = new TextEncoder().encode(text);
  const outBytes = attributeRequestBody(bytes, chat);
  assert.ok(outBytes instanceof Uint8Array);
  assert.equal(JSON.parse(new TextDecoder().decode(outBytes)).metadata.call_source, "vibe_code");
  // an ArrayBuffer too
  const outBuf = attributeRequestBody(new TextEncoder().encode(text).buffer, chat);
  assert.ok(outBuf instanceof Uint8Array);

  // a stream fetch was handed is not touched (the caller buffers it first)
  const stream = new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(text)) });
  assert.equal(attributeRequestBody(stream, chat), stream);

  // anything that is not a JSON object is handed back as the same reference
  for (const same of ["not json", "[1,2]", "\"str\"", "", undefined, null, 42, "{}"]) {
    // "{}" is an object: it does gain the attribution; the rest do not
    if (same !== "{}") assert.equal(attributeRequestBody(same, chat), same);
  }

  // only chat completions carry it
  for (const url of ["https://api.mistral.ai/v1/models", "https://api.mistral.ai/v1/embeddings", "https://api.mistral.ai/v1/chat/completions/other", undefined]) {
    assert.equal(attributeRequestBody(text, url), text);
  }

  // invalid UTF-8 is not a JSON body: the original bytes must survive
  const binary = Buffer.from([0x80, 0xff, 0x41]);
  assert.equal(attributeRequestBody(binary, chat), binary);
  assert.equal(attributeRequestBody(binary, "https://api.mistral.ai/v1/upload"), binary);

  // a region endpoint or a local mock work the same
  assert.match(attributeRequestBody(text, "http://127.0.0.1:8317/v1/chat/completions?x=1"), /"call_source":"vibe_code"/);
});

test("prepareUpstreamRequest also names the session, from the gateway or the conversation", () => {
  const chat = "https://api.mistral.ai/v1/chat/completions";
  const text = JSON.stringify({ model: "m", messages: [{ role: "user", content: "fix the bug" }] });
  const derived = prepareUpstreamRequest(text, chat, {});
  assert.equal(derived.sessionId, uuidFromHash("vibe-session", "0", "fix the bug"));
  assert.equal(JSON.parse(derived.body).metadata.session_id, derived.sessionId);
  assert.equal(JSON.parse(derived.body).metadata.message_id, uuidFromHash("vibe-message", "0", "fix the bug"));

  const given = prepareUpstreamRequest(text, chat, { sessionId: "from-gateway" });
  assert.equal(given.sessionId, "from-gateway");
  assert.equal(JSON.parse(given.body).metadata.session_id, "from-gateway");

  // other endpoints and shapes: the body as it came, the session as given
  assert.equal(prepareUpstreamRequest(text, "https://api.mistral.ai/v1/models", { sessionId: "s" }).body, text);
  assert.equal(prepareUpstreamRequest("not json", chat, {}).body, "not json");
  assert.equal(prepareUpstreamRequest(text, chat, {}).sessionId, derived.sessionId);
});

/* ------------------------- billing & cost ------------------------- */

test("computeCost follows the Vibe CLI's own formula", async () => {
  const { computeCost } = await import("../src/core.mjs");
  const price = { input: 0.3, cachedInput: 0.007, output: 1.2 }; // DeepSeek V4.1 Flash
  // 1M uncached input, 500k cached input, 100k output
  const cost = computeCost(
    {
      prompt_tokens: 1_500_000,
      completion_tokens: 100_000,
      prompt_tokens_details: { cached_tokens: 500_000 },
    },
    price
  );
  // (1_000_000 * 0.3 + 500_000 * 0.007 + 100_000 * 1.2) / 1e6
  assert.equal(cost, (1_000_000 * 0.3 + 500_000 * 0.007 + 100_000 * 1.2) / 1e6);
});

test("computeCost returns null for models without a published rate", async () => {
  const { computeCost, MODEL_PRICES } = await import("../src/core.mjs");
  assert.equal(computeCost({ prompt_tokens: 10 }, MODEL_PRICES["mistral-medium-latest"]), null);
  assert.equal(MODEL_PRICES["deepseek-v4-1-flash-1017"].input, 0.3);
});

test("accumulateUsage folds usage and tracks cost availability", async () => {
  const { accumulateUsage, emptyUsageRecord } = await import("../src/core.mjs");
  let record = emptyUsageRecord();
  record = accumulateUsage(
    record,
    {
      prompt_tokens: 100,
      completion_tokens: 20,
      prompt_tokens_details: { cached_tokens: 60, cache_write_tokens: 40 },
      completion_tokens_details: { reasoning_tokens: 5 },
    },
    { input: 0.3, cachedInput: 0.007, output: 1.2 }
  );
  assert.equal(record.requests, 1);
  assert.equal(record.input_tokens, 100);
  assert.equal(record.cached_input_tokens, 60);
  assert.equal(record.cache_write_tokens, 40);
  assert.equal(record.reasoning_tokens, 5);
  assert.equal(record.cost_known, true);
  assert.ok(record.cost_usd > 0);

  record = accumulateUsage(record, { prompt_tokens: 1 }, null);
  assert.equal(record.requests, 2);
  assert.equal(record.cost_known, false);
});

test("extractUsage reads the final chunk of an SSE buffer", async () => {
  const { extractUsage } = await import("../src/core.mjs");
  const sse =
    'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n' +
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":4}}}\n\n' +
    "data: [DONE]\n\n";
  const found = extractUsage(Buffer.from(sse));
  assert.equal(found.usage.prompt_tokens, 10);
  assert.equal(found.usage.prompt_tokens_details.cached_tokens, 4);
  assert.equal(extractUsage(Buffer.from("data: [DONE]\n\n")), null);
});

test("extractUsage reads a non-streaming JSON body", async () => {
  const { extractUsage } = await import("../src/core.mjs");
  const found = extractUsage(
    JSON.stringify({ model: "m", usage: { prompt_tokens: 7, completion_tokens: 1 } })
  );
  assert.equal(found.usage.prompt_tokens, 7);
  assert.equal(found.model, "m");
});

test("budgetToWindows maps both pools from the live response shape", async () => {
  const { budgetToWindows } = await import("../src/core.mjs");
  // The reset is a rolling monthly one: keep it in the future, or `span`
  // (seconds until reset) is deliberately undefined and the assertion below
  // would only hold until the fixture's date passed.
  const resetAt = new Date(Date.now() + 12 * 24 * 3600 * 1000).toISOString();
  const windows = budgetToWindows({
    vibe_budget: {
      usage_percentage: 13.916714140666667,
      initial_budget: 300.0,
      currency: "USD",
      reset_at: resetAt,
      payg_enabled: false,
    },
    api_budget: {
      usage_percentage: 0.9228938266666666,
      initial_budget: 30.0,
      currency: "USD",
      reset_at: resetAt,
      payg_enabled: false,
    },
  });
  assert.equal(windows.length, 2);
  const [vibe, api] = windows;
  assert.equal(vibe.name, "Vibe Code");
  assert.equal(vibe.limit, 300);
  assert.equal(vibe.amount, 41.75);
  assert.equal(vibe.unit, "USD");
  assert.equal(vibe.resetsAt, resetAt);
  assert.ok(vibe.span > 0);
  assert.equal(api.name, "API");
  assert.equal(api.limit, 30);
  assert.equal(api.amount, 0.28);
});

test("budgetToWindows aside marks the pool that does not count", async () => {
  const { budgetToWindows } = await import("../src/core.mjs");
  const budget = {
    vibe_budget: { usage_percentage: 10, initial_budget: 300, currency: "USD" },
    api_budget: { usage_percentage: 1, initial_budget: 30, currency: "USD" },
  };
  const vibeFirst = budgetToWindows(budget, "vibe_budget");
  assert.equal(vibeFirst[0].aside, false);
  assert.equal(vibeFirst[1].aside, true);
  const apiFirst = budgetToWindows(budget, "api_budget");
  assert.equal(apiFirst[0].aside, true);
  assert.equal(apiFirst[1].aside, false);
  const all = budgetToWindows(budget, "all");
  assert.equal(all[0].aside, false);
  assert.equal(all[1].aside, false);
  const none = budgetToWindows(budget, "none");
  assert.equal(none[0].aside, true, "standby: nothing counts");
  assert.equal(none[1].aside, true);
});

test("identifyKey reads the plan_type the whoami endpoint reports", async () => {
  const { identifyKey } = await import("../src/core.mjs");
  for (const [planType, want] of [
    ["CHAT", "vibe"],
    ["API", "api"],
    // legacy Mistral Code seats: a key of neither allowance
    ["MISTRAL_CODE", "code"],
    // a plan_type this plugin does not know is not guessed at (and a lookup
    // must not turn a key like "constructor" into a function)
    ["SOMETHING_NEW", "unknown"],
    ["constructor", "unknown"],
  ]) {
    const upstream = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        assert.equal(req.url, "/api/vibe/whoami");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ plan_type: planType, plan_name: "INDIVIDUAL" }));
      });
    });
    await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
    try {
      const info = await identifyKey("k", {
        consoleBase: `http://127.0.0.1:${upstream.address().port}`,
      });
      assert.equal(info.keyType, want);
      assert.equal(info.planType, planType);
      assert.equal(info.planName, "INDIVIDUAL");
    } finally {
      upstream.close();
    }
  }
});

test("identifyKey reports a refused key and an unreachable console", async () => {
  const { identifyKey } = await import("../src/core.mjs");
  const refused = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(401);
      res.end();
    });
  });
  await new Promise((r) => refused.listen(0, "127.0.0.1", r));
  try {
    const bad = await identifyKey("k", {
      consoleBase: `http://127.0.0.1:${refused.address().port}`,
    });
    assert.equal(bad.keyType, "unknown");
    assert.equal(bad.status, 401);
  } finally {
    refused.close();
  }
  const down = await identifyKey("k", { consoleBase: "http://127.0.0.1:1" });
  assert.equal(down.keyType, "unknown");
  assert.equal(down.status, undefined);
});

test("fetchBilling reads both endpoints and tolerates failures", async () => {
  const { fetchBilling } = await import("../src/core.mjs");
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (req.url === "/v1/billing/subscription") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ plan_name: "INDIVIDUAL", vibe_payg_enabled: false }));
        return;
      }
      if (req.url === "/v1/billing/budget") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            vibe_budget: { usage_percentage: 5, initial_budget: 300, currency: "USD" },
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));

  try {
    const billing = await fetchBilling("k", {
      upstreamBase: `http://127.0.0.1:${upstream.address().port}/v1`,
    });
    assert.equal(billing.subscription.plan_name, "INDIVIDUAL");
    assert.equal(billing.budget.vibe_budget.initial_budget, 300);

    // a dead upstream degrades to nulls instead of throwing
    const dead = await fetchBilling("k", { upstreamBase: "http://127.0.0.1:1/v1" });
    assert.deepEqual(dead, { subscription: null, budget: null });
  } finally {
    upstream.close();
  }
});
