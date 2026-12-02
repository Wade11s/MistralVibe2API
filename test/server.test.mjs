import assert from "node:assert/strict";
import { test } from "node:test";
import http from "node:http";

import { createProxyServer } from "../src/server.mjs";
import { DEFAULT_USER_AGENT, loadConfig, VIBE_ATTRIBUTION } from "../src/core.mjs";

/**
 * The billing reset in the fixtures: relative, so the fixtures keep describing
 * a live allowance instead of a date that has already passed. A past reset_at
 * makes budgetToWindows leave `span` undefined on purpose.
 */
const RESET_AT = new Date(Date.now() + 12 * 24 * 3600 * 1000).toISOString();


/** Mock Mistral upstream: records requests, answers OpenAI-style. */
function startMockUpstream() {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      received.push({ method: req.method, url: req.url, headers: req.headers, body });

      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [
              { id: "mistral-medium-latest", object: "model", max_context_length: 262144 },
              // the API surface's non-chat half: filtered out of the reply
              { id: "mistral-embed", object: "model", capabilities: { completion_chat: false } },
            ],
          })
        );
        return;
      }

      // the console's whoami, which the proxy reads once for the plan label
      if (req.method === "GET" && req.url === "/api/vibe/whoami") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ plan_type: "CHAT", plan_name: "INDIVIDUAL" }));
        return;
      }

      if (req.method === "GET" && req.url === "/v1/billing/subscription") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ plan_name: "INDIVIDUAL", vibe_payg_enabled: false }));
        return;
      }

      if (req.method === "GET" && req.url === "/v1/billing/budget") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            vibe_budget: {
              usage_percentage: 13.92,
              initial_budget: 300,
              currency: "USD",
              reset_at: RESET_AT,
              payg_enabled: false,
            },
            api_budget: {
              usage_percentage: 0.92,
              initial_budget: 30,
              currency: "USD",
              reset_at: RESET_AT,
              payg_enabled: false,
            },
          })
        );
        return;
      }

      let parsed = {};
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = {};
      }

      if (parsed.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
        chunk({ choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] });
        chunk({ choices: [{ index: 0, delta: { content: "Hello" }, finish_reason: null }] });
        chunk({ choices: [{ index: 0, delta: { content: " there" }, finish_reason: null }] });
        chunk({
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 },
        });
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "cmpl-1",
          model: parsed.model,
          choices: [
            { index: 0, finish_reason: "stop", message: { role: "assistant", content: "Hello there" } },
          ],
          usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 },
        })
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, received, port: server.address().port });
    });
  });
}

async function startProxy(upstreamPort, extraEnv = {}) {
  const config = loadConfig({
    MISTRAL_UPSTREAM_BASE: `http://127.0.0.1:${upstreamPort}/v1`,
    MISTRAL_CONSOLE_BASE: `http://127.0.0.1:${upstreamPort}`,
    MISTRAL_API_KEY: "vibe-secret-key",
    QUIET: "1",
    ...extraEnv,
  });
  const server = createProxyServer(config);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: server.address().port };
}

/** The one chat completion the mock upstream received. */
function chatSeen(upstream) {
  const seen = upstream.received.filter((r) => r.url === "/v1/chat/completions");
  assert.equal(seen.length, 1, "exactly one chat completion reached the upstream");
  return seen[0];
}

async function readAll(res) {
  const chunks = [];
  for await (const chunk of res.body) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

test("POST /v1/chat/completions streams through with the Vibe fingerprint", async () => {
  const upstream = await startMockUpstream();
  const proxy = await startProxy(upstream.port);

  try {
    const res = await fetch(`http://127.0.0.1:${proxy.port}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer placeholder-from-agent",
        "user-agent": "claude-cli/2.0.1",
        "x-stainless-lang": "js",
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "mistral-medium-latest",
        stream: true,
        messages: [{ role: "user", content: "hi" }],
      }),
    });

    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/event-stream/);
    const text = await readAll(res);
    assert.match(text, /Hello/);
    assert.match(text, /there/);
    assert.match(text, /\[DONE\]/);

    // the upstream saw exactly one official Vibe CLI request (besides the
    // whoami read for the plan label)
    const seen = chatSeen(upstream);
    assert.equal(seen.method, "POST");
    assert.equal(seen.url, "/v1/chat/completions");
    assert.equal(seen.headers.authorization, "Bearer vibe-secret-key");
    assert.equal(seen.headers["user-agent"], DEFAULT_USER_AGENT);
    assert.equal(seen.headers["x-stainless-lang"], undefined);
    assert.equal(seen.headers["anthropic-version"], undefined);
    assert.equal(seen.headers["content-type"], "application/json");
    assert.equal(seen.headers.accept, "text/event-stream");
    assert.equal(JSON.parse(seen.body).model, "mistral-medium-latest");
    // the CLI's attribution rides on the body: it is what bills the Vibe pool
    const sent = JSON.parse(seen.body);
    assert.equal(sent.metadata.call_source, VIBE_ATTRIBUTION.call_source);
    assert.equal(sent.metadata.host_kind, VIBE_ATTRIBUTION.host_kind);
    assert.equal(sent.metadata.user_plan, "Pro", "whoami said CHAT / INDIVIDUAL");
    assert.equal(sent.metadata.version, "3.1.5");
    // the session rides as x-affinity, and is the body's own
    assert.equal(seen.headers["x-affinity"], sent.metadata.session_id);
    // the client's accept-encoding gave way to the CLI's
    assert.equal(seen.headers["accept-encoding"], "gzip, deflate, br");
    // the SDK's field order and encoding
    assert.match(seen.body, /^\{"model":"mistral-medium-latest","messages":/);
  } finally {
    proxy.server.close();
    upstream.server.close();
  }
});

test("POST /v1/chat/completions passes non-streaming replies through", async () => {
  const upstream = await startMockUpstream();
  const proxy = await startProxy(upstream.port);

  try {
    const res = await fetch(`http://127.0.0.1:${proxy.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-v4-1-flash-1017", messages: [] }),
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.choices[0].message.content, "Hello there");
    assert.equal(chatSeen(upstream).headers.accept, "application/json");
  } finally {
    proxy.server.close();
    upstream.server.close();
  }
});

test("POST /v1/chat/completions forwards upstream errors verbatim", async () => {
  const failing = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "rate limited", type: "rate_limit" } }));
    });
  });
  await new Promise((r) => failing.listen(0, "127.0.0.1", r));
  const proxy = await startProxy(failing.address().port);

  try {
    const res = await fetch(`http://127.0.0.1:${proxy.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "m", messages: [] }),
    });
    assert.equal(res.status, 429);
    const json = await res.json();
    assert.equal(json.error.message, "rate limited");
  } finally {
    proxy.server.close();
    failing.close();
  }
});

test("POST /v1/messages converts streaming Anthropic traffic", async () => {
  const upstream = await startMockUpstream();
  const proxy = await startProxy(upstream.port);

  try {
    const res = await fetch(`http://127.0.0.1:${proxy.port}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": "placeholder",
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "claude-sonnet-4-5-20250929",
        max_tokens: 64,
        stream: true,
        system: "be terse",
        messages: [{ role: "user", content: "hi" }],
      }),
    });

    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/event-stream/);
    const text = await readAll(res);
    assert.match(text, /event: message_start/);
    assert.match(text, /event: content_block_start/);
    assert.match(text, /"text":"Hello"/);
    assert.match(text, /event: message_delta/);
    assert.match(text, /"stop_reason":"end_turn"/);
    assert.match(text, /event: message_stop/);
    assert.match(text, /"input_tokens":9/);

    // the upstream still saw a plain Vibe CLI chat completion
    const seen = chatSeen(upstream);
    assert.equal(seen.headers["user-agent"], DEFAULT_USER_AGENT);
    assert.equal(seen.headers["x-api-key"], undefined);
    const sent = JSON.parse(seen.body);
    assert.equal(sent.model, "claude-sonnet-4-5-20250929");
    assert.equal(sent.stream, true);
    assert.equal(sent.max_tokens, 64);
    assert.equal(sent.messages[0].role, "system");
    assert.equal(sent.messages[1].content, "hi");
    assert.equal(sent.metadata.call_source, VIBE_ATTRIBUTION.call_source);
    assert.equal(seen.headers["x-affinity"], sent.metadata.session_id);
  } finally {
    proxy.server.close();
    upstream.server.close();
  }
});

test("POST /v1/messages converts non-streaming Anthropic traffic", async () => {
  const upstream = await startMockUpstream();
  const proxy = await startProxy(upstream.port);

  try {
    const res = await fetch(`http://127.0.0.1:${proxy.port}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "claude-sonnet-4-5",
        max_tokens: 32,
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.type, "message");
    assert.equal(json.role, "assistant");
    assert.equal(json.content[0].type, "text");
    assert.equal(json.content[0].text, "Hello there");
    assert.equal(json.stop_reason, "end_turn");
    assert.deepEqual(json.usage, { input_tokens: 9, output_tokens: 4 });
  } finally {
    proxy.server.close();
    upstream.server.close();
  }
});

test("POST /v1/messages/count_tokens estimates without calling upstream", async () => {
  const upstream = await startMockUpstream();
  const proxy = await startProxy(upstream.port);

  try {
    const res = await fetch(`http://127.0.0.1:${proxy.port}/v1/messages/count_tokens`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "m",
        messages: [{ role: "user", content: "a".repeat(400) }],
      }),
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.input_tokens, 100);
    assert.equal(upstream.received.length, 0);
  } finally {
    proxy.server.close();
    upstream.server.close();
  }
});

test("GET /v1/models proxies the upstream list", async () => {
  const upstream = await startMockUpstream();
  const proxy = await startProxy(upstream.port);

  try {
    const res = await fetch(`http://127.0.0.1:${proxy.port}/v1/models`, {
      headers: { authorization: "Bearer anything" },
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.data[0].id, "mistral-medium-latest");
    assert.equal(json.data[0].max_context_length, 262144, "entries pass through untouched");
    assert.deepEqual(
      json.data.map((m) => m.id),
      ["mistral-medium-latest"],
      "non-chat models are dropped from the list"
    );
    assert.equal(upstream.received[0].headers["user-agent"], DEFAULT_USER_AGENT);
  } finally {
    proxy.server.close();
    upstream.server.close();
  }
});

test("GET /v1/models falls back to the static catalog when upstream fails", async () => {
  const dead = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(500);
      res.end("nope");
    });
  });
  await new Promise((r) => dead.listen(0, "127.0.0.1", r));
  const proxy = await startProxy(dead.address().port);

  try {
    const res = await fetch(`http://127.0.0.1:${proxy.port}/v1/models`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.ok(json.data.some((m) => m.id === "mistral-medium-latest"));
    assert.ok(json.data.some((m) => m.id === "deepseek-v4-1-flash-1017"));
  } finally {
    proxy.server.close();
    dead.close();
  }
});

test("requests without any key are rejected with 401", async () => {
  const config = loadConfig({
    MISTRAL_UPSTREAM_BASE: "http://127.0.0.1:1/v1",
    QUIET: "1",
  });
  const server = createProxyServer(config);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));

  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "m", messages: [] }),
    });
    assert.equal(res.status, 401);
    const json = await res.json();
    assert.match(json.error.message, /API key/);
  } finally {
    server.close();
  }
});

test("GET /health reports the service", async () => {
  const proxy = await startProxy(1);
  try {
    const res = await fetch(`http://127.0.0.1:${proxy.port}/health`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.service, "mistral-vibe-2api");
  } finally {
    proxy.server.close();
  }
});

test("MODEL_MAP rewrites the model before it reaches Mistral", async () => {
  const upstream = await startMockUpstream();
  const proxy = await startProxy(upstream.port, {
    MODEL_MAP: '{"fast":"deepseek-v4-1-flash-1017"}',
  });

  try {
    await fetch(`http://127.0.0.1:${proxy.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "fast", messages: [] }),
    });
    assert.equal(JSON.parse(chatSeen(upstream).body).model, "deepseek-v4-1-flash-1017");
  } finally {
    proxy.server.close();
    upstream.server.close();
  }
});

test("GET /usage reports local stats plus the live billing read", async () => {
  const upstream = await startMockUpstream();
  const proxy = await startProxy(upstream.port);

  try {
    // one non-streaming completion so stats have something to show
    const chat = await fetch(`http://127.0.0.1:${proxy.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-v4-1-flash-1017", messages: [] }),
    });
    assert.equal(chat.status, 200);
    await readAll(chat);

    const res = await fetch(`http://127.0.0.1:${proxy.port}/usage`, {
      headers: { authorization: "Bearer anything" },
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.local.total.requests, 1);
    assert.equal(json.local.total.input_tokens, 9);
    assert.equal(json.local.total.output_tokens, 4);
    assert.equal(json.local.total.cost_known, true);
    assert.ok(json.local.total.cost_usd > 0);
    assert.ok(json.local.by_model["deepseek-v4-1-flash-1017"]);
    // billing read flows through the same upstream
    assert.equal(json.billing.subscription.plan_name, "INDIVIDUAL");
    assert.equal(json.billing.budget.vibe_budget.initial_budget, 300);
  } finally {
    proxy.server.close();
    upstream.server.close();
  }
});

test("streaming completions count usage from the final chunk", async () => {
  const upstream = await startMockUpstream();
  const proxy = await startProxy(upstream.port);

  try {
    const res = await fetch(`http://127.0.0.1:${proxy.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "deepseek-v4-1-flash-1017",
        stream: true,
        messages: [],
      }),
    });
    await readAll(res);
    const usage = await (await fetch(`http://127.0.0.1:${proxy.port}/usage`)).json();
    assert.equal(usage.local.total.requests, 1);
    assert.equal(usage.local.total.input_tokens, 9);
    assert.equal(usage.local.total.cached_input_tokens, 0);
    assert.equal(usage.local.total.cache_hit_rate, 0);
  } finally {
    proxy.server.close();
    upstream.server.close();
  }
});

test("user_plan comes from the key actually used, not always the configured one", async () => {
  const whoamiKeys = [];
  const chats = [];
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const key = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      if (req.url === "/api/vibe/whoami") {
        whoamiKeys.push(key);
        const name = key === "client-key-team" ? "TEAM" : "INDIVIDUAL";
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ plan_type: "CHAT", plan_name: name }));
      }
      if (req.url === "/v1/chat/completions") {
        chats.push({ key, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({
          choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }));
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));

  const config = loadConfig({
    MISTRAL_UPSTREAM_BASE: `http://127.0.0.1:${upstream.address().port}/v1`,
    MISTRAL_CONSOLE_BASE: `http://127.0.0.1:${upstream.address().port}`,
    MISTRAL_API_KEY: "vibe-secret-key",
    ALLOW_CLIENT_KEY: "1",
    QUIET: "1",
  });
  const proxy = createProxyServer(config);
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${proxy.address().port}`;

  try {
    const send = (key) => fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }] }),
    });

    assert.equal((await send("client-key-team")).status, 200);
    assert.equal((await send(null)).status, 200);

    assert.equal(chats.length, 2);
    assert.equal(chats[0].key, "client-key-team");
    assert.equal(chats[0].body.metadata.user_plan, "Team", "the client key's plan");
    assert.equal(chats[1].key, "vibe-secret-key");
    assert.equal(chats[1].body.metadata.user_plan, "Pro", "the configured key's plan");
    // one whoami per key, cached after that
    assert.deepEqual(whoamiKeys, ["client-key-team", "vibe-secret-key"]);
  } finally {
    proxy.close();
    upstream.close();
  }
});

test("fidelity=0 skips the whoami lookup entirely", async () => {
  let whoamiCalls = 0;
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      if (req.url === "/api/vibe/whoami") {
        whoamiCalls += 1;
        // The old code waited for this before starting the chat request.
        setTimeout(() => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ plan_type: "CHAT", plan_name: "INDIVIDUAL" }));
        }, 1500);
        return;
      }
      if (req.url === "/v1/chat/completions") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({
          choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }));
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));

  const config = loadConfig({
    MISTRAL_UPSTREAM_BASE: `http://127.0.0.1:${upstream.address().port}/v1`,
    MISTRAL_CONSOLE_BASE: `http://127.0.0.1:${upstream.address().port}`,
    MISTRAL_API_KEY: "vibe-secret-key",
    VIBE_FIDELITY: "0",
    QUIET: "1",
  });
  const proxy = createProxyServer(config);
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));

  try {
    const t0 = Date.now();
    const res = await fetch(`http://127.0.0.1:${proxy.address().port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "m", messages: [] }),
    });
    assert.equal(res.status, 200);
    assert.ok(Date.now() - t0 < 1200, "the chat did not wait for whoami");
    assert.equal(whoamiCalls, 0, "minimal mode never asks whoami");
  } finally {
    proxy.close();
    upstream.close();
  }
});
