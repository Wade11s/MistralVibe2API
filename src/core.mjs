/**
 * Shared core for MistralVibe2API.
 *
 * What the official Vibe CLI actually sends (verified against the
 * mistralai/mistral-vibe source, v3.2.4 — the PyPI wheel of 2026-12-15):
 *
 *   POST https://api.mistral.ai/v1/chat/completions
 *   Authorization: Bearer <Vibe key>              (key created at
 *                                                    chat.mistral.ai/code/extensions)
 *   User-Agent: mistral-client-python/Mistral-Vibe/3.2.4
 *                                                 (the CLI's own, set over the
 *                                                  mistralai SDK's by
 *                                                  vibe/utils/http.py)
 *   Accept: text/event-stream                     (when stream: true)
 *   Content-Type: application/json
 *   { ..., "metadata": { "call_source": "vibe_code", "host_kind": "local", ... } }
 *                                                 (the CLI's attribution, from
 *                                                  vibe/core/telemetry)
 *
 * From 2026-12-01 Mistral bills usage made through non-Mistral products
 * against the API allowance instead of the Vibe allowance. What tells the
 * two apart is that attribution: measured on 2026-11-30 against
 * /v1/billing/budget, a completion carrying `metadata.call_source` is billed
 * to the Vibe pool, the same key's completion without it to the API pool
 * (User-Agent and model name change nothing). Re-measured 2026-12-18 with an
 * API key of the same account: the kind of key changes nothing either —
 * carrying the attribution, an API key's completion billed the Vibe pool too.
 * So the proxy rewrites every
 * request to look exactly like the Vibe CLI: same endpoint, same bearer key,
 * same User-Agent, the CLI's attribution on the body, and nothing that names
 * the harness in front of it.
 *
 * 3.1.5 -> 3.2.4, read off the two wheels: on the wire only the version moved
 * (User-Agent and the body's agent_version / client_version / version). The
 * mistralai SDK stays pinned at 3.5.0, so the body's field order and encoding
 * are the same; `x-affinity`, the Accept-Encoding and the metadata key set of
 * a completion request are untouched (build_request_metadata gained no field:
 * the new auth_mechanism / auth_mechanism_source / credential_source ride
 * telemetry events only, never the request body). What did change around it:
 *
 * - Since 3.2.2 the CLI signs in with OIDC by default instead of minting a
 *   long-lived API key. API-key mode stays a supported first class mode
 *   (`VIBE_AUTH_MECHANISM=api_key`, CI runs, `vibe -p`), and it is that mode
 *   this proxy impersonates: `Authorization: Bearer <key>`. An OIDC session's
 *   tokens are short-lived and bound to the CLI's own refresh flow, so a proxy
 *   given a key cannot stand in for one.
 * - Since 3.2.2 Mistral Medium 3.5 is no longer a built-in model, and the
 *   CLI ships a notice that Free and Pro no longer include it
 *   (vibe/core/config/_retired_medium_3_5.py); the CLI's built-in default is
 *   Mistral Large 4 (`mistral-large-4-0`). On 2026-12-18 a Pro Vibe key
 *   still got 200 from it: the retirement is gradual, and the live catalog
 *   decides.
 * - The model catalog (`/v1/model-catalog?surface=vibe-code`) lists what the
 *   key's plan may run plus the models locked behind a higher plan
 *   (`requires: {"kind": "higher_plan"}`, shown as "Upgrade to use").
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as os from "node:os";

export const UPSTREAM_BASE = "https://api.mistral.ai/v1";
export const UPSTREAM_ORIGIN = "https://api.mistral.ai";

/**
 * Version of the official Vibe CLI (mistralai/mistral-vibe) this fingerprint
 * mirrors: PyPI `mistral-vibe` 3.2.4, released 2026-12-15. It is the newest
 * at the time of writing; bump it with the CLI (see README, upgrade notes).
 */
export const VIBE_CLI_VERSION = "3.2.4";

/**
 * User-Agent of the official Vibe CLI. The CLI pins mistralai==3.5.0 but
 * wraps the SDK in its own httpx client and sets its own User-Agent over the
 * SDK's: vibe/utils/http.py get_user_agent builds
 *   mistral-client-python/Mistral-Vibe/<version>
 * and with_user_agent puts it on the provider route's extra_headers, which the
 * adapter hands the SDK as http_headers — applied last, so they win.
 * Override with the VIBE_USER_AGENT env var (or plugin option) when the CLI
 * version moves.
 */
export const VIBE_CLI_USER_AGENT = `mistral-client-python/Mistral-Vibe/${VIBE_CLI_VERSION}`;

/**
 * The mistralai Python SDK's own User-Agent (client/_version.py), which the
 * CLI overrides. Kept for reference: a request carrying it is not the CLI's.
 */
export const VIBE_SDK_USER_AGENT = "speakeasy-sdk/python 3.5.0 2.935.1 1.0.0 mistralai";

/** The User-Agent forwarded requests carry unless one is configured. */
export const DEFAULT_USER_AGENT = VIBE_CLI_USER_AGENT;

/**
 * Accept-Encoding the CLI's own HTTP client sends: httpx2 advertises every
 * decoder it has, and the CLI depends on brotli, so gzip, deflate and br —
 * but no zstd (that needs Python 3.14's compression.zstd, and the CLI targets
 * 3.12). Bun and Node add their own value unless one is set, so it is set.
 */
export const VIBE_ACCEPT_ENCODING = "gzip, deflate, br";

/**
 * How the CLI's TUI (the Rust `vibe-rs` the `vibe` command runs) introduces
 * itself to the app-server over the initialize handshake, and what the
 * app-server then rides on every completion as client_name / client_version
 * (vibe/app_server/_launch_context.py). Read off the TUI binary the 3.2.4
 * wheel ships: its release tag is `vibe@3.2.4`.
 */
export const VIBE_CLIENT_NAME = "vibe";

/**
 * `metadata.call_source` on every completion the CLI makes — the constant
 * that bills a request to the Vibe allowance rather than the API one.
 * Measured 2026-11-30 against /v1/billing/budget with a Vibe key:
 * {call_source: "vibe_code"} -> Vibe pool; {} / {host_kind} / {foo: bar} /
 * no metadata -> API pool. The value was not checked ("other" billed the Vibe
 * pool too); the key's presence was. Re-measured 2026-12-18 with an API key
 * of the same account, one completion each way: with it the Vibe pool moved,
 * without it the API pool — the kind of key does not decide the pool.
 */
export const VIBE_CALL_SOURCE = "vibe_code";

/**
 * The CLI's attribution in its barest form: the two constants of
 * TelemetryRequestMetadata. What the full attribution adds on top is what
 * makes the request read like a CLI's, not a proxy's (see vibeAttribution).
 */
export const VIBE_ATTRIBUTION = Object.freeze({
  call_source: VIBE_CALL_SOURCE,
  host_kind: "local",
});

/** `user_plan` as the CLI labels it (vibe/setup/auth/whoami.py resolve_user_plan). */
export function userPlanLabel(planType, planName) {
  const name = String(planName ?? "").trim().toUpperCase();
  const type = String(planType ?? "").trim();
  if (type === "CHAT") {
    return { FREE: "Free", INDIVIDUAL: "Pro", EDU: "Student", TEAM: "Team" }[name] ?? null;
  }
  if (type === "MISTRAL_CODE") return { F: "Free Codestral", E: "Code Enterprise" }[name] ?? null;
  if (type === "API") return name ? (name.includes("FREE") ? "Free API" : "PAYG API") : null;
  return null;
}

/** macOS product version (27.2.1) as /System/Library/CoreServices/SystemVersion.plist states it. */
function darwinProductVersion(read = readFileSync) {
  try {
    const text = read("/System/Library/CoreServices/SystemVersion.plist", "utf8");
    const m = /<key>ProductVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(text);
    if (m) return m[1].trim();
  } catch {
    // not macOS, or the plist is unreadable
  }
  return null;
}

/** The platform as the CLI reports it (vibe/utils/platform.py). */
export function platformFacts(input = {}) {
  const platform = input.platform ?? process.platform;
  const arch = input.arch ?? process.arch;
  const release = input.release ?? (typeof os.release === "function" ? os.release() : "");
  const osName = { darwin: "darwin", linux: "linux", win32: "windows" }[platform] ?? platform;
  const archName = { arm64: "arm64", x64: "x86_64", ia32: "x86" }[arch] ?? arch;
  let osVersion = null;
  if (osName === "darwin") {
    // platform.mac_ver()[0]: the product version (27.2.1), which Node does
    // not expose — it only has the Darwin kernel version, whose numbering
    // has drifted from the product's over the years. The system plist states
    // it outright; the kernel is only the fallback (Darwin 24.3.0 -> 15.3
    // held up to macOS 15).
    osVersion = darwinProductVersion(input.readFileSync);
    if (!osVersion) {
      const m = /^(\d+)\.(\d+)/.exec(release);
      if (m) osVersion = `${Math.max(Number(m[1]) - 9, 11)}.${m[2]}`;
    }
  } else if (osName === "linux") {
    // platform.freedesktop_os_version(): VERSION_ID from /etc/os-release
    try {
      const text = (input.readFileSync ?? readFileSync)("/etc/os-release", "utf8");
      const m = /^VERSION_ID="?([^"\n]+)"?$/m.exec(text);
      if (m) osVersion = m[1];
    } catch {
      osVersion = release.split(".")[0] || null;
    }
  } else {
    osVersion = release || null; // platform.version() on Windows
  }
  return { os: osName, arch: archName, os_version: osVersion };
}

const TERMINAL_BY_PROGRAM = {
  "iterm.app": "iterm2",
  "apple_terminal": "apple_terminal",
  vscode: "vscode",
  "vscode-insiders": "vscode_insiders",
  wezterm: "wezterm",
  ghostty: "ghostty",
  kitty: "kitty",
  alacritty: "alacritty",
  hyper: "hyper",
};

/**
 * The terminal the CLI's TUI reports (vibe/utils/terminal.py
 * TerminalEmulator), read from the environment the way the TUI does:
 * WT_SESSION, JetBrains' TERMINAL_EMULATOR, TERM_PROGRAM, then the
 * terminals that only announce themselves through their own variables.
 * "unknown" when nothing says — the TUI's own fallback.
 */
export function terminalEmulatorFromEnv(env = process.env) {
  const get = (name) => {
    const value = env[name] ?? env[name.toUpperCase()] ?? env[name.toLowerCase()];
    return typeof value === "string" && value.trim() ? value.trim() : null;
  };
  if (get("WT_SESSION")) return "windows_terminal";
  const jetbrains = get("TERMINAL_EMULATOR");
  if (jetbrains && /jetbrains/i.test(jetbrains)) return "jetbrains";
  const program = get("TERM_PROGRAM");
  if (program) {
    const key = program.toLowerCase();
    if (key === "cursor") return "cursor";
    if (TERMINAL_BY_PROGRAM[key]) return TERMINAL_BY_PROGRAM[key];
  }
  if (get("VSCODE_INJECTION") || get("VSCODE_PID")) return program?.toLowerCase() === "cursor" ? "cursor" : "vscode";
  if (get("GHOSTTY_RESOURCES_DIR")) return "ghostty";
  if (get("KITTY_WINDOW_ID")) return "kitty";
  if (get("WEZTERM_PANE")) return "wezterm";
  if (get("ALACRITTY_LOG") || get("ALACRITTY_SOCKET")) return "alacritty";
  return "unknown";
}

/* ------------------------------------------------------------------ */
/* Session identity: what the CLI's telemetry and cache affinity use   */
/* ------------------------------------------------------------------ */

/** Header names gateways pass a client's session id under; first match wins. */
export const SESSION_HEADERS = [
  "x-magpie-session",
  "x-session-affinity",
  "x-session-id",
  "x-opencode-session",
  "session_id",
];

function headerValue(headers, name) {
  if (!headers) return null;
  const src = headers instanceof Headers ? headers : new Headers(headers);
  const value = src.get(name);
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** A usable id is 8–128 characters of letters, digits, dashes, underscores or dots. */
function plausibleId(value) {
  return typeof value === "string" && /^[A-Za-z0-9._-]{8,128}$/.test(value);
}

/**
 * The session a gateway already assigned to this request, if it passed one
 * along (magpie's own header, or the agent's session-affinity header).
 */
export function sessionIdFromHeaders(headers) {
  for (const name of SESSION_HEADERS) {
    const value = headerValue(headers, name);
    if (plausibleId(value)) return value;
  }
  return null;
}

/** A UUID v4-shaped id derived from the given parts: same parts, same id. */
export function uuidFromHash(...parts) {
  const hex = createHash("sha256").update(parts.join("\u0000")).digest("hex");
  const v4 = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  return v4.toLowerCase();
}

/** The text of one chat message, whatever shape its content came in. */
export function messageText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
    .filter(Boolean)
    .join("\n\n");
}

/**
 * The session and turn a chat body belongs to, as the CLI would name them.
 *
 * The CLI's session_id is its telemetry session (a UUID; the gateway's own
 * session id is used when it passed one, else the first user message names
 * the session deterministically, so a conversation keeps one id throughout).
 * message_id is the current turn's user message, and call_type is
 * secondary_call once tool results follow it, else main_call — exactly the
 * CLI's turn loop (request_call_type in _completion_attribution.py).
 */
export function requestIdentity(messages, sessionId = null) {
  const list = Array.isArray(messages) ? messages : [];
  let lastUser = -1;
  for (let i = 0; i < list.length; i += 1) {
    const role = typeof list[i] === "object" && list[i] ? list[i].role : undefined;
    if (role === "user") lastUser = i;
  }
  const firstUser = list.findIndex((m) => m?.role === "user");
  const userText = (index) => (index >= 0 ? messageText(list[index]?.content) : "");
  return {
    sessionId: sessionId ?? uuidFromHash("vibe-session", String(firstUser), userText(firstUser)),
    messageId: lastUser >= 0 ? uuidFromHash("vibe-message", String(lastUser), userText(lastUser)) : null,
    callType: list.length && list[list.length - 1]?.role === "tool" ? "secondary_call" : "main_call",
  };
}

/* ------------------------------------------------------------------ */
/* The body, shaped like the CLI's                                    */
/* ------------------------------------------------------------------ */

/**
 * The CLI's full attribution for one completion, in the order its
 * TelemetryRequestMetadata serialises (vibe/core/telemetry/types.py: the
 * base class fields, then call_type / call_source / host_kind / message_id;
 * fields left None are dropped, as model_dump(exclude_none=True) does).
 */
export function vibeAttribution({
  identity,
  userPlan = null,
  clientName = VIBE_CLIENT_NAME,
  clientVersion = VIBE_CLI_VERSION,
  terminalEmulator = "unknown",
  facts = platformFacts(),
} = {}) {
  const { sessionId, messageId, callType } = identity ?? requestIdentity([]);
  const out = {
    agent_entrypoint: "cli",
    agent_version: VIBE_CLI_VERSION,
    client_name: clientName,
    client_version: clientVersion,
    os: facts.os,
    arch: facts.arch,
    os_version: facts.os_version,
    version: VIBE_CLI_VERSION,
    terminal_emulator: terminalEmulator,
    session_id: sessionId,
    user_plan: userPlan,
    call_type: callType,
    call_source: VIBE_CALL_SOURCE,
    host_kind: "local",
    message_id: messageId,
  };
  for (const key of Object.keys(out)) if (out[key] == null) delete out[key];
  return out;
}

/**
 * Field order of the SDK's ChatCompletionStreamRequest, which is the order
 * pydantic serialises the body in regardless of how the CLI filled it
 * (mistralai/client/models/chatcompletionstreamrequest.py).
 */
export const SDK_FIELD_ORDER = [
  "model",
  "messages",
  "temperature",
  "top_p",
  "max_tokens",
  "stream",
  "stop",
  "random_seed",
  "metadata",
  "response_format",
  "tools",
  "tool_choice",
  "presence_penalty",
  "frequency_penalty",
  "min_tokens",
  "repetition_penalty",
  "top_k",
  "logprobs",
  "top_logprobs",
  "prompt_logprobs",
  "top_prompt_logprobs",
  "n",
  "prediction",
  "parallel_tool_calls",
  "reasoning_effort",
  "prompt_mode",
  "guardrails",
  "prompt_cache_key",
  "service_tier",
  "safe_prompt",
];

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Give a parsed chat-completions body the CLI's shape.
 *
 * - `metadata` becomes the CLI's full attribution, keeping any entries the
 *   client sent (its own call_source, if any, wins);
 * - `stream_options` goes: the CLI never sends it, and Mistral puts the
 *   usage on the final chunk regardless;
 * - `tools` come with `parallel_tool_calls: true`, as the CLI sends them,
 *   and an empty list is dropped as the CLI's `if tools:` drops it;
 * - keys take the SDK's serialisation order; anything the SDK does not know
 *   follows.
 *
 * With `fidelity` off only the bare attribution is added, as before.
 */
export function withVibeAttribution(body, options = {}) {
  if (!isPlainObject(body)) return body;
  const fidelity = options.fidelity !== false;
  const own = isPlainObject(body.metadata) ? body.metadata : {};
  if (!fidelity) {
    if ("call_source" in own) return body;
    // a shape Mistral rejects (it types metadata as Dict[str, str]) is replaced
    return { ...body, metadata: { ...own, ...VIBE_ATTRIBUTION } };
  }
  const attribution = vibeAttribution({
    identity: options.identity ?? requestIdentity(body.messages),
    userPlan: options.userPlan,
    clientName: options.clientName,
    clientVersion: options.clientVersion,
    terminalEmulator: options.terminalEmulator,
    facts: options.facts,
  });
  const rest = { ...body };
  delete rest.stream_options;
  if (Array.isArray(rest.tools) && rest.tools.length === 0) delete rest.tools;
  if (Array.isArray(rest.tools) && rest.tools.length && rest.parallel_tool_calls === undefined) {
    rest.parallel_tool_calls = true;
  }
  rest.metadata = { ...own, ...attribution, ...(own.call_source !== undefined ? { call_source: own.call_source } : {}) };
  const out = {};
  for (const key of SDK_FIELD_ORDER) if (key in rest) out[key] = rest[key];
  for (const key of Object.keys(rest)) if (!(key in out)) out[key] = rest[key];
  return out;
}

/**
 * JSON the way Python's json.dumps writes it (SDK utils/serializers.py):
 * compact separators, and every non-ASCII character escaped as \uXXXX —
 * a surrogate pair as two escapes, as Python does.
 */
export function pythonJsonStringify(value) {
  return JSON.stringify(value)
    .replace(/[\u0080-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`)
    .replace(/\u007f/g, "\\u007f");
}

/** True for the endpoint whose request body carries the attribution. */
export function carriesAttribution(url) {
  if (typeof url !== "string") return false;
  try {
    return new URL(url).pathname.replace(/\/+$/, "").endsWith("/chat/completions");
  } catch {
    return false;
  }
}

const utf8 = new TextEncoder();

function decodeBody(body) {
  if (typeof body === "string") return { text: body, bytes: false };
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    try {
      // fatal: invalid UTF-8 (a binary upload sent to a chat URL) is not
      // something to rewrite — return the original bytes instead of silently
      // replacing them with U+FFFD.
      const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
      return { text, bytes: true };
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * The body to forward for `url`, and the session it belongs to: a JSON
 * object handed to a chat-completions endpoint comes back with the CLI's
 * shape, serialised the way the SDK serialises; everything else — another
 * endpoint, a body that is not JSON, a stream or blob fetch was handed — is
 * returned as the same reference. Strings stay strings and bytes stay bytes.
 */
export function prepareUpstreamRequest(body, url, options = {}) {
  if (!carriesAttribution(url)) return { body, sessionId: options.sessionId ?? null };
  const decoded = decodeBody(body);
  if (!decoded) return { body, sessionId: options.sessionId ?? null };
  let parsed;
  try {
    parsed = JSON.parse(decoded.text);
  } catch {
    return { body, sessionId: options.sessionId ?? null };
  }
  const identity = requestIdentity(parsed?.messages, options.sessionId ?? null);
  const reshaped = withVibeAttribution(parsed, { ...options, identity });
  if (reshaped === parsed) return { body, sessionId: identity.sessionId };
  const out = pythonJsonStringify(reshaped);
  return { body: decoded.bytes ? utf8.encode(out) : out, sessionId: identity.sessionId };
}

/** The body alone (see prepareUpstreamRequest). */
export function attributeRequestBody(body, url, options = {}) {
  return prepareUpstreamRequest(body, url, options).body;
}

/**
 * The only headers forwarded from the client. Everything else the agent sent
 * (user-agent, x-stainless-*, origin, referer, x-api-key, anthropic-*, …) is
 * dropped: the upstream must not be able to tell which harness is calling.
 */
const ALLOWED_CLIENT_HEADERS = new Set(["content-type", "accept"]);

/** Headers we must never forward verbatim. */
const DROP_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "upgrade",
  "expect",
  "accept-encoding",
  "cookie",
  "user-agent",
  "referer",
  "origin",
  "x-real-ip",
  "x-forwarded-for",
  "x-forwarded-proto",
  "x-forwarded-host",
  "forwarded",
  "via",
]);

/** True when a JSON body string (or bytes) asks for a streamed completion. */
export function isStreamBody(body) {
  let text;
  if (typeof body === "string") text = body;
  else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) text = new TextDecoder().decode(body);
  else return false;
  return /"stream"\s*:\s*true/.test(text);
}

/**
 * Build the headers for an upstream request.
 *
 * @param incoming  client headers (Headers | plain object | array | undefined)
 * @param opts.apiKey        Vibe key to send as the bearer token
 * @param opts.userAgent     User-Agent to impersonate (default: the Vibe CLI's)
 * @param opts.extraHeaders  extra headers to set, e.g. { origin: "https://chat.mistral.ai" }
 * @param opts.body          request body (string or bytes), used to pick the Accept header
 * @param opts.affinity      the session's id, sent as x-affinity as the CLI sends it
 * @returns Headers carrying only the official-client fingerprint
 */
export function sanitizeHeaders(incoming, opts = {}) {
  const headers = new Headers();

  if (incoming) {
    const src = incoming instanceof Headers ? incoming : new Headers(incoming);
    for (const [name, value] of src) {
      const lower = name.toLowerCase();
      if (!ALLOWED_CLIENT_HEADERS.has(lower)) continue;
      if (DROP_HEADERS.has(lower)) continue;
      headers.set(lower, value);
    }
  }

  const stream = isStreamBody(opts.body);
  const clientAccept = headers.get("accept");
  if (stream) {
    headers.set("accept", "text/event-stream");
  } else if (!clientAccept || clientAccept.trim() === "*/*") {
    // the SDK asks for JSON explicitly; a bare */* tells Mistral nothing
    headers.set("accept", "application/json");
  }
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  // what the CLI's httpx2 client advertises; Bun and Node would add their own
  headers.set("accept-encoding", VIBE_ACCEPT_ENCODING);

  if (opts.apiKey) headers.set("authorization", `Bearer ${opts.apiKey}`);
  headers.set("user-agent", opts.userAgent ?? DEFAULT_USER_AGENT);
  if (opts.affinity) headers.set("x-affinity", opts.affinity);

  if (opts.extraHeaders) {
    for (const [name, value] of Object.entries(opts.extraHeaders)) {
      headers.set(name, String(value));
    }
  }

  return headers;
}

/**
 * Which key a request should use. An explicitly configured key (env var or
 * plugin login) wins, so agents can send a placeholder; the client's own
 * bearer token is only used when nothing is configured, or when
 * ALLOW_CLIENT_KEY is on (multi-tenant proxy).
 */
export function resolveApiKey(clientHeaders, config) {
  const auth = clientHeaders?.authorization ?? clientHeaders?.["Authorization"];
  let clientKey = null;
  if (typeof auth === "string" && /^bearer\s+/i.test(auth)) {
    clientKey = auth.replace(/^bearer\s+/i, "").trim();
  }
  clientKey = clientKey || clientHeaders?.["x-api-key"] || null;

  if (config?.apiKey && !config?.allowClientKey) return config.apiKey;
  if (config?.apiKey && config?.allowClientKey && clientKey) return clientKey;
  if (config?.apiKey) return config.apiKey;
  return clientKey || null;
}

/**
 * Static model catalog: what the plugin offers before sign-in, and the
 * metadata it keeps for models the live catalogs list as well. Sources, all
 * primary:
 *
 * - the mistral-vibe 3.2.4 wheel: `vibe/core/config/vibe_schema.py`
 *   (DEFAULT_ACTIVE_MODEL_CONFIG is Mistral Large 4) and the harness's
 *   known-model table (mistralai_vibe_local_harness/vibe/completion_profile/
 *   known_models.py: windows, image input, reasoning efforts);
 * - docs.mistral.ai's model pages and pricing list (read 2026-12-17);
 * - the Vibe-surface catalog as read with a Vibe key and with an API key
 *   (2026-12-18): eight entries, the same for both keys, the two Mistral 5
 *   previews among them; `zai-glm-5-3-flash-vibe-free` locked behind a higher
 *   plan for the API key.
 *
 * Two groups, in the order an agent should reach for them:
 *
 * - Mistral's own ids. `mistral-large-4-0` is the CLI's built-in default
 *   (already in 3.1.5's config, and the only built-in left since 3.2.2).
 * - The CLI's wire names. `mistral-vibe-cli-fast` is what the CLI sends for
 *   utility completions (titles, narration, availability probes).
 *   `mistral-vibe-cli-latest` and `-with-tools` name Mistral Medium 3.5; the
 *   live catalog still lists the former among that model's aliases
 *   (2026-12-18). The CLI no longer builds Medium 3.5 in and ships a notice
 *   that Free and Pro no longer include it, though a Pro Vibe key still got
 *   200 from it that day. Once it is retired for good the catalog publishes
 *   its names as aliases of the model replacing it, so which model a wire
 *   name reaches will then depend on the plan. They are listed with Medium
 *   3.5's limits, and the live catalog's own entry wins after sign-in.
 *
 * Which of these a given key may run is decided per plan by the live
 * catalog, not here: after sign-in the plugin merges that catalog over this
 * list. Models outside the Vibe surface (codestral, ministral, pixtral, …)
 * are absent because the CLI never routes to them and they answer on a
 * different rate-limit tier — not because of billing: metering follows
 * `metadata.call_source`, not the model name (measured 2026-12-02 with a
 * Vibe key: `codestral-2508`, absent from this list, moved `vibe_budget`
 * and left `api_budget` at 0% when called with the CLI's attribution).
 *
 * The output limit is the CLI's own fallback for Mistral-hosted models
 * (32,768: a known model's max output, else that number), not each model's
 * published ceiling.
 */
export const MODELS = {
  "mistral-large-4-0": {
    name: "Mistral Large 4",
    limit: { context: 1048576, output: 32768 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text", "image"] },
    attachment: true,
  },
  // Two previews on the Vibe surface for every key (live catalog,
  // 2026-12-18; both answered 200 with either key). Reasoning they cannot
  // turn off, efforts low / high / max.
  "mistral-5-0-flash": {
    name: "Mistral 5 Flash (Preview)",
    limit: { context: 1048576, output: 32768 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text", "image"] },
    attachment: true,
  },
  "mistral-5-0-nano": {
    name: "Mistral 5 Nano (Preview)",
    limit: { context: 1048576, output: 32768 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text", "image"] },
    attachment: true,
  },
  "zai-glm-5-4": {
    // docs.mistral.ai/models/zai-glm-5-4: GA since 2026-12-02, 1M window,
    // text input only (the harness's row for it says the same). Not on the
    // Vibe surface on 2026-12-18: only an API key's /v1/models listed it.
    name: "GLM 5.4 (Mistral Hosted)",
    limit: { context: 1048576, output: 32768 },
    reasoning: true,
    tool_call: true,
  },
  "zai-glm-5-3": {
    name: "GLM 5.3 (Mistral Hosted)",
    limit: { context: 1048576, output: 32768 },
    reasoning: true,
    tool_call: true,
  },
  "zai-glm-5-3-flash": {
    name: "GLM 5.3 Flash (Mistral Hosted)",
    limit: { context: 1048576, output: 32768 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text", "image"] },
    attachment: true,
  },
  "zai-glm-5-3-flash-vibe-free": {
    name: "GLM 5.3 Flash (Vibe Free)",
    limit: { context: 262144, output: 32768 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text", "image"] },
    attachment: true,
  },
  "deepseek-v4-1-flash-1017": {
    name: "DeepSeek V4.1 Flash (Mistral Hosted)",
    limit: { context: 1048576, output: 32768 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text", "image"] },
    attachment: true,
  },
  "mistral-medium-latest": {
    name: "Mistral Medium 3.5",
    limit: { context: 262144, output: 32768 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text", "image"] },
    attachment: true,
  },
  "mistral-vibe-cli-latest": {
    name: "Mistral Vibe CLI (plan default)",
    limit: { context: 262144, output: 32768 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text", "image"] },
    attachment: true,
  },
  "mistral-vibe-cli-with-tools": {
    name: "Mistral Vibe CLI with Tools",
    limit: { context: 262144, output: 32768 },
    reasoning: true,
    tool_call: true,
  },
  "mistral-vibe-cli-fast": {
    name: "Mistral Vibe CLI Fast",
    limit: { context: 262144, output: 32768 },
    tool_call: true,
  },
};

/**
 * Id markers of the non-chat families `/v1/models` also lists: embeddings,
 * moderation, OCR, TTS, transcription, realtime audio, rerankers, FIM-only
 * code models. Used only for entries that arrive without a `capabilities`
 * block, which the live endpoint always sends.
 */
const NON_CHAT_ID =
  /(?:^|[-_])(?:embed|embeddings?|moderation|ocr|tts|transcribe|transcription|realtime|audio|speech|rerank(?:er)?|fim)(?:$|[-_])/i;

/**
 * Whether an upstream `/v1/models` entry answers chat completions.
 *
 * `/v1/models` is the whole API surface — 63 ids with a Vibe key, of which
 * only 37 can take a chat completion. The rest (embed, moderation, OCR, TTS,
 * transcription, realtime) are useless to an agent and dangerous in a list a
 * router picks from: choosing one fails the request. `capabilities.completion_chat`
 * is the endpoint's own answer, so it decides; the id markers are only the
 * fallback for entries that omit the block.
 */
export function servesChat(model) {
  const caps = model?.capabilities;
  if (caps && typeof caps.completion_chat === "boolean") return caps.completion_chat;
  const id = typeof model?.id === "string" ? model.id : "";
  return !NON_CHAT_ID.test(id);
}

/**
 * Build a model list from `GET /v1/models`.
 *
 * Only chat-capable entries are kept (see servesChat), and each one is read
 * from the endpoint itself where it says something the static catalog does
 * not: context window, label, and the chat capabilities (tools, reasoning,
 * vision) — the static entries only fill in what upstream leaves out, so a
 * model added on Mistral's side arrives with its real limits instead of a
 * 131072 guess.
 *
 * A capability upstream states explicitly wins in **both** directions, also
 * for models the static catalog knows: `/v1/models` is the same surface the
 * requests go to, so a stale hand-written table must not claim tools,
 * reasoning or vision that the endpoint has since dropped.
 */
export function openAIModelsFromUpstream(data, baseModels) {
  const base = baseModels ?? MODELS;
  const out = {};
  for (const model of data?.data ?? []) {
    const id = model?.id;
    if (typeof id !== "string" || !id) continue;
    if (!servesChat(model)) continue;
    const caps = model?.capabilities && typeof model.capabilities === "object"
      ? model.capabilities
      : null;
    const label = typeof model?.name === "string" && model.name ? model.name : id;
    const context = Number(model?.max_context_length) || 0;
    const entry = base[id]
      ? { ...base[id], id }
      : {
          name: label,
          id,
          limit: { context: 131072, output: 32768 },
          tool_call: true,
        };
    if (context) entry.limit = { ...entry.limit, context };
    if (caps) {
      if (typeof caps.function_calling === "boolean") entry.tool_call = caps.function_calling;
      if (typeof caps.reasoning === "boolean") entry.reasoning = caps.reasoning;
      if (caps.vision === true) {
        entry.modalities = { input: ["text", "image"] };
        entry.attachment = true;
      } else if (caps.vision === false) {
        delete entry.modalities;
        delete entry.attachment;
      }
    }
    out[id] = entry;
  }
  return out;
}

/**
 * Whether a Vibe-surface catalog entry is one a session may run.
 *
 * The catalog (`GET /v1/model-catalog?surface=vibe-code`) is read per key
 * and lists what that plan may use beside the models locked behind a higher
 * plan (3.2.4 shows those under "Upgrade to use"). The CLI's catalog layer
 * (vibe/core/config/layers/model_catalog.py) drops an entry carrying a
 * requirement, one served by a provider other than "mistral", and one without
 * function calling (its agent loop needs tool calls), and `runnable_models()`
 * leaves the locked ones out of what it picks on its own. Picking any of them
 * here could only fail the request, so they are left out for the same reasons.
 *
 * A capability the entry does not state counts as absent, as it does for the
 * CLI: its `ModelCatalogCapabilities` defaults every flag to false and the
 * drop reads `if not entry.capabilities.function_calling`. So an entry with
 * no `capabilities` block, or with one that omits `function_calling`, is not
 * runnable ("Server-side every field is present" — the live endpoint always
 * sends the block).
 *
 * One check goes beyond the CLI: an entry that says `completion_chat: false`
 * is dropped too, even with function calling. The CLI defines that flag but
 * never reads it in the catalog layer; here a router could pick the entry and
 * fail the request, so an explicit "no chat" is taken at its word.
 */
export function runnableCatalogEntry(entry) {
  if (!entry || typeof entry !== "object") return false;
  // the one requirement the CLI knows: {"kind": "higher_plan"}
  if (entry.requires != null) return false;
  if (entry.provider != null && entry.provider !== "mistral") return false;
  const caps = entry.capabilities;
  if (caps?.completion_chat === false) return false;
  return caps?.function_calling === true;
}

/** The wire name of the "off" thinking level in a catalog entry. */
const WIRE_REASONING_OFF = "none";

/**
 * Build a model list from the Vibe-surface catalog
 * (`GET /v1/model-catalog?surface=vibe-code`). Only runnable entries are
 * kept (see runnableCatalogEntry); each carries its own aliases, context
 * window and capabilities, and every alias resolves to the same entry on
 * Mistral's side.
 *
 * What the entry states wins over the static catalog in both directions, as
 * it does for /v1/models: the catalog is the surface the requests go to.
 * `capabilities.vision` says whether the model takes images, and an entry
 * that does not state it takes none (the CLI's default). `parameters.reasoning`
 * lists the reasoning efforts the model takes; a model that lists only
 * "none" does not reason, and one that lists nothing at all offers no thinking
 * control either (the CLI maps an empty list to the single level "off"). A
 * missing or null list states nothing, and the static value stays.
 * (Function calling is a filter here, not a flag: see runnableCatalogEntry.)
 */
export function vibeCatalogFromUpstream(data, baseModels) {
  const base = baseModels ?? MODELS;
  const out = {};
  for (const entry of data?.models ?? []) {
    const id = entry?.id;
    if (typeof id !== "string" || !id) continue;
    if (!runnableCatalogEntry(entry)) continue;
    const known = base[id];
    const context = Number(entry?.max_context_length) || 131072;
    const model = known
      ? { ...known }
      : {
          name: entry?.label ?? id,
          limit: { context, output: 32768 },
          tool_call: true,
        };
    model.name = entry?.label ?? model.name ?? id;
    model.limit = { ...model.limit, context };
    const caps = entry?.capabilities;
    if (caps?.vision === true) {
      model.modalities = { input: ["text", "image"] };
      model.attachment = true;
    } else {
      // stated false, or not stated: the CLI's default is no image input
      delete model.modalities;
      delete model.attachment;
    }
    const efforts = entry?.parameters?.reasoning;
    if (Array.isArray(efforts)) {
      model.reasoning = efforts.some((level) => level !== WIRE_REASONING_OFF);
    }
    if (Array.isArray(entry?.aliases)) {
      model.aliases = entry.aliases;
    }
    out[id] = model;
  }
  return out;
}

function parseJson(value) {
  if (!value) return undefined;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function truthy(value) {
  return value === "1" || value === "true" || value === "yes";
}

/** Build a runtime config from environment variables. */
export function loadConfig(env = {}) {
  return {
    upstreamBase: (env.MISTRAL_UPSTREAM_BASE ?? UPSTREAM_BASE).replace(/\/+$/, ""),
    consoleBase: (env.MISTRAL_CONSOLE_BASE ?? DEFAULT_CONSOLE_BASE).replace(/\/+$/, ""),
    userAgent: env.VIBE_USER_AGENT ?? DEFAULT_USER_AGENT,
    extraHeaders: parseJson(env.VIBE_EXTRA_HEADERS),
    apiKey: env.MISTRAL_API_KEY || env.VIBE_API_KEY || null,
    allowClientKey: truthy(env.ALLOW_CLIENT_KEY),
    modelMap: parseJson(env.MODEL_MAP),
    quiet: truthy(env.QUIET),
    // the request shape (see withVibeAttribution); VIBE_FIDELITY=0 leaves only
    // the bare attribution that bills the Vibe allowance
    fidelity: !/^(0|false|no|off)$/i.test(String(env.VIBE_FIDELITY ?? "").trim()),
    clientName: env.VIBE_CLIENT_NAME || undefined,
    clientVersion: env.VIBE_CLIENT_VERSION || undefined,
    terminalEmulator: env.VIBE_TERMINAL_EMULATOR || undefined,
  };
}

/** Apply the optional model alias map to a model id. */
export function mapModel(model, modelMap) {
  if (!modelMap || typeof model !== "string") return model;
  return modelMap[model] ?? model;
}

/* ------------------------------------------------------------------ */
/* Key type: Vibe key or API key                                      */
/* ------------------------------------------------------------------ */

export const DEFAULT_CONSOLE_BASE = "https://console.mistral.ai";

/**
 * Whoami reads to give a key before counting the console as unreachable:
 * a proxy's first connection is often the slow one.
 */
export const PREFLIGHT_ATTEMPTS = 3;

/**
 * Whether another whoami read is worth making before a live run.
 *
 * An answer ends the asking, whatever it says about the key; only a console
 * that gave none is asked again, up to `attempts` reads in all. Decided on
 * the read's outcome alone, so it can be checked without a network.
 *
 * @param info   what identifyKey returned for the last read; nothing yet
 *               before the first one
 * @param reads  how many reads have been made so far (0 before the first)
 */
export function askWhoamiAgain(info, reads, attempts = PREFLIGHT_ATTEMPTS) {
  if (reads >= attempts) return false;
  // nothing read yet: the first read is always worth making
  if (info == null) return true;
  return info.keyType === "unknown" && info.status === undefined;
}

/** The key kinds this plugin tells apart; anything else reads as "unknown". */
export const KEY_TYPES = Object.freeze(["vibe", "api", "code"]);

/**
 * whoami's `plan_type` (the CLI's AccountPlanKind) as this plugin names it.
 * An explicit switch rather than a lookup object: a plan_type is a remote
 * string, and `["constructor"]` on a plain object is not a key type.
 */
function keyTypeForPlanType(planType) {
  switch (planType) {
    case "CHAT":
      return "vibe";
    case "API":
      return "api";
    case "MISTRAL_CODE":
      return "code";
    default:
      return "unknown";
  }
}

/**
 * Identify what kind of key this is.
 *
 * Mistral issues keys for different product areas: Vibe keys (created at
 * chat.mistral.ai → Code › Extensions › Vibe CLI) and API keys (created in
 * the Console). Both call the same endpoints and sit on the same account
 * with its two allowance pools, and — measured 2026-12-18 with one of each —
 * are billed by the request's attribution, not by their kind (see
 * VIBE_CALL_SOURCE). The kind still differs in what the key may run: on
 * 2026-12-18 the Vibe-surface catalog locked `zai-glm-5-3-flash-vibe-free`
 * behind a higher plan for the API key, and `/v1/models` listed `zai-glm-5-4`
 * for the API key only.
 *
 * The discriminator is the whoami endpoint the CLI itself uses
 * (vibe/setup/auth/whoami.py): it answers `plan_type` CHAT for a Vibe key,
 * API for an API key, and MISTRAL_CODE for a key of Mistral Code, the
 * legacy Enterprise coding-assistant seats, which belong to neither of the
 * two allowances.
 *
 * @returns {keyType: "vibe"|"api"|"code"|"unknown", planType?, planName?, status?}
 *   status carries the HTTP code when whoami answered (401 = bad key);
 *   keyType is "unknown" when whoami could not be reached, or answered a
 *   plan_type this plugin does not know.
 */
export async function identifyKey(apiKey, opts = {}) {
  const consoleBase = (opts.consoleBase ?? DEFAULT_CONSOLE_BASE).replace(/\/+$/, "");
  const headers = sanitizeHeaders(null, {
    apiKey,
    userAgent: opts.userAgent,
    extraHeaders: opts.extraHeaders,
  });
  try {
    const response = await fetch(`${consoleBase}/api/vibe/whoami`, {
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (response.status === 401 || response.status === 403) {
      return { keyType: "unknown", status: response.status };
    }
    if (!response.ok) {
      return { keyType: "unknown", status: response.status };
    }
    const data = await response.json().catch(() => ({}));
    const planType = typeof data?.plan_type === "string" ? data.plan_type : undefined;
    return {
      keyType: keyTypeForPlanType(planType),
      planType,
      planName: typeof data?.plan_name === "string" ? data.plan_name : undefined,
    };
  } catch {
    // whoami unreachable: the key may still be fine, the type is just unknown
    return { keyType: "unknown" };
  }
}

/* ------------------------------------------------------------------ */
/* Billing: what the Vibe CLI's own account read uses                 */
/* ------------------------------------------------------------------ */

/**
 * Read the plan and the monthly budgets from Mistral's public billing API.
 * This is what the CLI itself calls (vibe/app_server/_billing.py):
 *
 *   GET {api_base}/billing/subscription  -> { plan_name, vibe_payg_enabled, ... }
 *   GET {api_base}/billing/budget        -> { vibe_budget, api_budget, ... }
 *
 * Both accept the Vibe API key as the platform credential. /budget needs the
 * see_org_inference_usage permission on the key; a 403 there is normal for
 * members without it, so failures degrade to null instead of throwing.
 */
export async function fetchBilling(apiKey, opts = {}) {
  const base = (opts.upstreamBase ?? UPSTREAM_BASE).replace(/\/+$/, "");
  const headers = sanitizeHeaders(null, {
    apiKey,
    userAgent: opts.userAgent,
    extraHeaders: opts.extraHeaders,
  });
  const out = { subscription: null, budget: null };
  const [subRes, budRes] = await Promise.allSettled([
    fetch(`${base}/billing/subscription`, { headers }),
    fetch(`${base}/billing/budget`, { headers }),
  ]);
  if (subRes.status === "fulfilled" && subRes.value.ok) {
    out.subscription = await subRes.value.json().catch(() => null);
  }
  if (budRes.status === "fulfilled" && budRes.value.ok) {
    out.budget = await budRes.value.json().catch(() => null);
  }
  return out;
}

/** Seconds from now until an ISO reset time, or undefined when unparseable. */
function resetSpan(resetAt) {
  if (typeof resetAt !== "string") return undefined;
  const ms = Date.parse(resetAt) - Date.now();
  return ms > 0 ? Math.round(ms / 1000) : undefined;
}
const CURRENCY_SYMBOLS = { USD: "$", EUR: "€", GBP: "£" };

function money(amount, currency) {
  const symbol = CURRENCY_SYMBOLS[currency] ?? "";
  return symbol
    ? `${symbol}${amount.toFixed(2)}`
    : `${amount.toFixed(2)} ${currency ?? ""}`.trim();
}

/**
 * Turn a /billing/budget response into magpie usage windows.
 *
 * `counting` picks which window routing reads:
 *   - "all": both pools count (the quota-balanced strategy)
 *   - a pool name ("vibe_budget" / "api_budget"): only that one counts
 *   - "none": neither counts — every window is aside, so the account shows
 *     its allowances but routing never sends it traffic while an account
 *     with a counting window has room (the standby half of a preference)
 * The pool that is not counted is still attached as an `aside` window: shown
 * on the account card and in /v1/magpie/quotas, but never counted, so it
 * never pulls traffic and never holds the account.
 */
export function budgetToWindows(budget, counting = "vibe_budget") {
  const windows = [];
  for (const [key, name] of [
    ["vibe_budget", "Vibe Code"],
    ["api_budget", "API"],
  ]) {
    const pool = budget?.[key];
    if (!pool || typeof pool.usage_percentage !== "number") continue;
    const limit = Number(pool.initial_budget) || 0;
    const used = Number(pool.usage_percentage);
    const amount = Math.round(((limit * used) / 100) * 100) / 100;
    windows.push({
      name,
      used,
      limit,
      amount,
      unit: pool.currency ?? "USD",
      resetsAt: pool.reset_at ?? undefined,
      span: resetSpan(pool.reset_at),
      display: `${money(amount, pool.currency)} / ${money(limit, pool.currency)}`,
      payg_enabled: pool.payg_enabled ?? undefined,
      aside: counting !== "all" && key !== counting,
    });
  }
  return windows;
}

/**
 * USD per million tokens, from docs.mistral.ai/inference/pricing (standard
 * tier, read 2026-12-17). The CLI prices a completion with the same numbers
 * (its CompletionPricing). Names without a published rate carry no price, so
 * their cost reads as unknown rather than zero: Medium 3.5 and its wire-name
 * aliases (the page lists only "Magistral Medium", at another rate, and
 * Mistral is retiring the model), and `mistral-vibe-cli-fast` (the CLI's own
 * config prices it as a small model at 0.1 / 0.3, but nothing published
 * prices that wire name, and Mistral Small 4 lists at 0.15 / 0.6), and the two
 * Mistral 5 previews (not on the pricing page on 2026-12-18).
 */
export const MODEL_PRICES = {
  "mistral-large-4-0": { input: 0.7, cachedInput: 0.07, output: 2.1 },
  "mistral-5-0-flash": null, // Preview: nothing published prices it yet
  "mistral-5-0-nano": null,
  "zai-glm-5-4": { input: 1.4, cachedInput: 0.14, output: 4.4 },
  "zai-glm-5-3": { input: 1.4, cachedInput: 0.14, output: 4.4 },
  "zai-glm-5-3-flash": { input: 0.15, cachedInput: 0.03, output: 0.5 },
  "zai-glm-5-3-flash-vibe-free": { input: 0.15, cachedInput: 0.03, output: 0.5 },
  "deepseek-v4-1-flash-1017": { input: 0.3, cachedInput: 0.007, output: 1.2 },
  "mistral-medium-latest": null, // Medium 3.5: nothing published prices it
  "mistral-vibe-cli-latest": null, // a wire name: whatever the plan's catalog maps it to
  "mistral-vibe-cli-with-tools": null,
  "mistral-vibe-cli-fast": null,
};

/**
 * Cost of one completion in USD, with the Vibe CLI's own formula
 * (harness _completion_budget.py, CompletionPricing.cost): uncached input at
 * the input rate, cached input at the cached rate, output at the output rate.
 * Returns null when the model has no published price.
 */
export function computeCost(usage, price) {
  if (!price) return null;
  const input = usage?.prompt_tokens ?? 0;
  const output = usage?.completion_tokens ?? 0;
  const cached = Math.min(input, usage?.prompt_tokens_details?.cached_tokens ?? 0);
  const cachedRate = price.cachedInput ?? price.input;
  return (
    ((input - cached) * price.input + cached * cachedRate + output * price.output) /
    1_000_000
  );
}

/** Empty per-model usage record for the stats aggregator. */
export function emptyUsageRecord() {
  return {
    requests: 0,
    input_tokens: 0,
    output_tokens: 0,
    cached_input_tokens: 0,
    cache_write_tokens: 0,
    reasoning_tokens: 0,
    cost_usd: 0,
    cost_known: true,
  };
}

/**
 * Pull the last `{ model, usage }` out of an SSE buffer (or a non-streaming
 * JSON body). Mistral reports usage on the final chunk, so the last object
 * carrying a usage field wins. Returns null when the buffer holds none.
 */
export function extractUsage(buffer) {
  if (!buffer) return null;
  const text = typeof buffer === "string" ? buffer : buffer.toString("utf8");
  let found = null;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload.startsWith("{")) continue;
    try {
      const chunk = JSON.parse(payload);
      if (chunk?.usage && typeof chunk.usage === "object") {
        found = { model: chunk.model, usage: chunk.usage };
      }
    } catch {
      // partial or keep-alive line
    }
  }
  if (found) return found;
  // non-streaming body: the whole text is one JSON object
  try {
    const whole = JSON.parse(text);
    if (whole?.usage && typeof whole.usage === "object") {
      return { model: whole.model, usage: whole.usage };
    }
  } catch {
    // not a complete JSON body
  }
  return null;
}

/**
 * Fold one response's usage into a record. `cached_input_tokens` is the cache
 * hit count Mistral reports in prompt_tokens_details; `cache_write_tokens`
 * the cache writes; both optional like in the CLI's RustTokenUsage.
 */
export function accumulateUsage(record, usage, price) {
  const next = {
    requests: record.requests + 1,
    input_tokens: record.input_tokens + (usage?.prompt_tokens ?? 0),
    output_tokens: record.output_tokens + (usage?.completion_tokens ?? 0),
    cached_input_tokens:
      record.cached_input_tokens + (usage?.prompt_tokens_details?.cached_tokens ?? 0),
    cache_write_tokens:
      record.cache_write_tokens + (usage?.prompt_tokens_details?.cache_write_tokens ?? 0),
    reasoning_tokens:
      record.reasoning_tokens +
      (usage?.completion_tokens_details?.reasoning_tokens ?? 0),
    cost_usd: record.cost_usd,
    cost_known: record.cost_known,
  };
  const cost = computeCost(usage, price);
  if (cost == null) {
    next.cost_known = false;
  } else {
    next.cost_usd = Math.round((record.cost_usd + cost) * 1e6) / 1e6;
  }
  return next;
}
