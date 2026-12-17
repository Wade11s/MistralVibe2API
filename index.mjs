/**
 * MistralVibe2API — magpie / OpenCode provider plugin.
 *
 * Turns a Mistral Vibe API key into a provider every agent can use. Each
 * request is forwarded to Mistral's official Vibe endpoint
 * (https://api.mistral.ai/v1/chat/completions) with the fingerprint of the
 * Vibe CLI itself: the same bearer key, the same User-Agent as the CLI sets
 * over the mistralai SDK, the CLI's attribution (metadata.call_source) on the
 * body — which is what bills the Vibe allowance rather than the API one —
 * and with every header that could name the calling harness stripped.
 *
 * Every account's key is typed — Vibe key, API key, or Mistral Code key —
 * at login and, for accounts that predate the typing, on first use: the type
 * is written back to the account so it costs one whoami call per key, not one
 * per read. The usage hook then reports the allowance pool that requests
 * through this plugin are billed to — the Vibe pool, whatever kind of key:
 * the attribution the loader puts on every completion is what bills it — and
 * the key's kind only decides who serves (see countingPool).
 *
 * Add it with:
 *   magpie plugin add /path/to/MistralVibe2API
 *   magpie plugin login mistral-vibe
 */

import {
  carriesAttribution,
  prepareUpstreamRequest,
  budgetToWindows,
  DEFAULT_CONSOLE_BASE,
  fetchBilling,
  identifyKey,
  isStreamBody,
  KEY_TYPES,
  loadConfig,
  MODELS,
  openAIModelsFromUpstream,
  sanitizeHeaders,
  sessionIdFromHeaders,
  terminalEmulatorFromEnv,
  UPSTREAM_BASE,
  userPlanLabel,
  vibeCatalogFromUpstream,
} from "./src/core.mjs";

const PROVIDER = "mistral-vibe";
/** Which key type's pool routing should prefer: "vibe" | "api" | "quota". */
const KEY_PREFERENCES = ["vibe", "api", "quota"];

/** Options accepted as the plugin's second argument (plugins.json "options"). */
function resolveOptions(options = {}) {
  const preference = KEY_PREFERENCES.includes(options.keyPreference)
    ? options.keyPreference
    : "vibe";
  return {
    upstreamBase: (options.upstreamBase ?? UPSTREAM_BASE).replace(/\/+$/, ""),
    consoleBase: (options.consoleBase ?? DEFAULT_CONSOLE_BASE).replace(/\/+$/, ""),
    userAgent: options.userAgent,
    extraHeaders: options.extraHeaders,
    usageUrl: options.usageUrl,
    keyPreference: preference,
    // the request shape (see withVibeAttribution in src/core.mjs): the full
    // CLI attribution by default, the bare one with fidelity=false
    fidelity: options.fidelity !== false,
    clientName: options.clientName,
    clientVersion: options.clientVersion,
    terminalEmulator: options.terminalEmulator,
  };
}

// Kept local on purpose: magpie treats every exported function as a plugin,
// so the plugin itself is only reachable through the default { id, server }
// export below (the OpenCode v1 shape).
const MistralVibePlugin = async (input, options = {}) => {
  const opts = resolveOptions(options);
  const client = input?.client;

  /**
   * The account's key type: what authorize stored, or a fresh whoami read
   * for accounts that signed in before the type was recorded. A type read
   * this way is written back to the account, so recognition costs one
   * whoami call per key rather than one per read.
   *
   * The write follows the community pattern for a non-conditional
   * auth.set: re-read the account and drop the write when anything changed
   * underneath us (a sign-out or refresh that landed while whoami was
   * pending), and treat a failed write as best effort — this read still
   * uses the detected type.
   */
  async function keyTypeOf(getAuth) {
    const auth = await getAuth();
    const stored = auth?.metadata?.keyType;
    if (KEY_TYPES.includes(stored)) return stored;

    const info = await identifyKey(auth?.key, opts);
    if (!KEY_TYPES.includes(info.keyType)) return info.keyType;

    if (client?.auth?.set && auth) {
      try {
        const snapshot = JSON.stringify(auth);
        if (JSON.stringify(await getAuth()) === snapshot) {
          await client.auth.set({
            path: { id: PROVIDER },
            body: {
              ...auth,
              metadata: {
                ...auth.metadata,
                keyType: info.keyType,
                planType: info.planType,
                planName: info.planName,
              },
            },
          });
        }
      } catch {
        // persisting is best effort: routing still uses the detected type
      }
    }
    return info.keyType;
  }

  /**
   * Which pool routing reads for this account, under the preference.
   *
   * Every request the plugin forwards carries the CLI's attribution, and
   * that — not the kind of key — is what bills a completion to the Vibe
   * allowance: measured 2026-12-18 on one account with a Vibe key and an API
   * key, each once with the attribution and once without. So an account that
   * serves counts the pool its requests draw: the Vibe pool where the account
   * has one, else the API pool (an account without a Vibe allowance has
   * nowhere else to bill to). The kind of key only decides who serves: under
   * "vibe" or "api" the other kind gets "none", all its windows aside — shown
   * on the card, never read, still there for failover — and "quota" seats both
   * kinds. An untyped key seats like a Vibe key.
   */
  function countingPool(keyType, preference, budget) {
    const kind = keyType === "api" ? "api" : "vibe";
    if (preference !== "quota" && kind !== preference) return "none";
    const vibeAllowance = Number(budget?.vibe_budget?.initial_budget) || 0;
    return vibeAllowance > 0 ? "vibe_budget" : "api_budget";
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {};
      cfg.provider[PROVIDER] ??= {
        name: "Mistral Vibe",
        npm: "@ai-sdk/openai-compatible", // chat completions, as Mistral serves it
        api: opts.upstreamBase,
        models: MODELS,
      };
    },

    auth: {
      provider: PROVIDER,
      methods: [
        {
          type: "api",
          label: "Mistral Vibe key or API key",
          placeholder: "mstrl_…",
          prompts: [
            {
              type: "password",
              key: "apiKey",
              // A Vibe key (chat.mistral.ai → Code › Extensions › Vibe CLI) is
              // Either kind signs in. Both bill the Vibe allowance through
              // the plugin (every completion carries the CLI's attribution);
              // the kind decides which models the key may run (see README).
              message: "Mistral key: a Vibe key (recommended) or an API key",
              placeholder: "mstrl_…（推荐 Vibe key；API key 也可登录，两种 key 经本插件都记 Vibe 额度）",
              validate: (value) =>
                String(value ?? "").trim() ? undefined : "key is required",
            },
          ],
          /**
           * Validate the key and record what it is. The account is labelled
           * "vibe · …1f01", "api · …1f01" or "code · …1f01" so the kinds are
           * tellable apart in the account list, and the type is kept in
           * metadata for the usage hook's pool choice.
           */
          async authorize(inputs) {
            const key = String(inputs?.apiKey ?? inputs?.key ?? "").trim();
            if (!key) return { type: "failed", error: "key is required" };

            const info = await identifyKey(key, opts);
            if (info.status === 401 || info.status === 403) {
              return {
                type: "failed",
                error: `Mistral refused the key (${info.status}); check it and try again`,
              };
            }
            const keyType = info.keyType; // "vibe" | "api" | "unknown"
            const tail = key.length > 4 ? `…${key.slice(-4)}` : key;
            return {
              type: "success",
              key,
              accountId: `${keyType} · ${tail}`,
              metadata: {
                keyType,
                planType: info.planType,
                planName: info.planName,
                checkedAt: new Date().toISOString(),
              },
            };
          },
        },
      ],
      async loader(getAuth) {
        const auth = await getAuth();
        if (auth?.type !== "api") return {};
        const apiKey = auth.key;
        // Accounts that signed in before key typing existed get recognised
        // here, once: the type is written back for later reads.
        keyTypeOf(getAuth).catch(() => {});
        return {
          baseURL: opts.upstreamBase,
          apiKey,
          async fetch(input, init) {
            const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
            const clientHeaders = init?.headers ?? (input instanceof Request ? input.headers : undefined);
            const headers = sanitizeHeaders(clientHeaders, {
              apiKey,
              userAgent: opts.userAgent,
              extraHeaders: opts.extraHeaders,
              body: init?.body,
            });

            // Only a chat completion needs its body read. Anything else —
            // models, billing, binary uploads — goes out byte-for-byte, with
            // the Request's own body and the caller's duplex setting intact.
            if (!carriesAttribution(url)) {
              if (input instanceof Request && init?.body == null) {
                return fetch(input, { ...init, headers });
              }
              return fetch(url, { ...init, headers });
            }

            // magpie hands the body in init; a Request carries its own, and
            // either may come as a stream, which can only be read once.
            let body = init?.body;
            if (body == null && input instanceof Request && input.body != null) {
              body = await new Response(input.body).text();
            }
            if (body instanceof ReadableStream) body = await new Response(body).text();
            // A chat completion goes out in the Vibe CLI's shape: its
            // attribution on the body (without call_source Mistral bills the
            // API allowance), its field order and encoding, no stream_options.
            // The session is the one the gateway passed, else the
            // conversation's own; it rides as x-affinity as the CLI sends it.
            const { body: forwarded, sessionId } = prepareUpstreamRequest(body, url, {
              fidelity: opts.fidelity,
              userPlan: userPlanLabel(auth.metadata?.planType, auth.metadata?.planName),
              clientName: opts.clientName,
              clientVersion: opts.clientVersion,
              terminalEmulator: opts.terminalEmulator ?? terminalEmulatorFromEnv(),
              sessionId: sessionIdFromHeaders(clientHeaders) ?? undefined,
            });
            headers.set("accept", isStreamBody(forwarded) ? "text/event-stream" : "application/json");
            if (sessionId) headers.set("x-affinity", sessionId);
            return fetch(url, {
              ...init,
              method: init?.method ?? input?.method,
              headers,
              body: forwarded,
            });
          },
        };
      },
      // Mistral exposes the plan and both monthly allowances (Vibe Code and
      // API are separate pools) on the public billing API the CLI itself
      // reads: /v1/billing/subscription and /v1/billing/budget. /budget needs
      // the see_org_inference_usage permission; without it we still report
      // the plan. A usageUrl option overrides all of this.
      async usage(getAuth) {
        const auth = await getAuth();
        if (auth?.type !== "api") return {};

        if (opts.usageUrl) {
          try {
            const response = await fetch(opts.usageUrl, {
              headers: sanitizeHeaders(null, {
                apiKey: auth.key,
                userAgent: opts.userAgent,
                extraHeaders: opts.extraHeaders,
              }),
            });
            if (!response.ok) {
              return { error: `usage endpoint answered ${response.status}`, windows: [] };
            }
            const data = await response.json();
            const windows = [];
            if (data?.used != null && data?.limit != null) {
              windows.push({
                name: data.name ?? "monthly",
                used: Number(data.used),
                limit: Number(data.limit),
                unit: data.unit ?? "requests",
              });
            }
            return { plan: data?.plan, user: data?.user, windows };
          } catch (error) {
            return { error: String(error?.message ?? error), windows: [] };
          }
        }

        try {
          const keyType = await keyTypeOf(getAuth);
          const billing = await fetchBilling(auth.key, opts);
          const planName = billing.subscription?.plan_name ?? auth.metadata?.planName;
          const plan = planName
            ? `${planName} · ${keyType === "unknown" ? "unknown" : keyType} key`
            : undefined;

          if (!billing.budget) {
            // 403/404 on /budget (no permission, self-hosted): plan only.
            return plan ? { plan } : {};
          }
          const windows = budgetToWindows(
            billing.budget,
            countingPool(keyType, opts.keyPreference, billing.budget)
          );
          if (!windows.length) return plan ? { plan } : {};
          return { plan, windows };
        } catch (error) {
          return { error: String(error?.message ?? error), windows: [] };
        }
      },
    },

    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        if (auth?.type !== "api") return provider.models;
        const headers = sanitizeHeaders(null, {
          apiKey: auth.key,
          userAgent: opts.userAgent,
          extraHeaders: opts.extraHeaders,
        });
        // The two catalogs are independent, so fetch them in parallel. The
        // Vibe-surface catalog names the models (and aliases) the Vibe
        // allowance is served on; /v1/models is wider and contains other
        // usable chat models.
        const catalogRequest = (async () => {
          try {
            const response = await fetch(
              `${opts.upstreamBase}/model-catalog?surface=vibe-code`,
              { headers }
            );
            return response.ok ? await response.json() : undefined;
          } catch {
            return undefined;
          }
        })();
        const modelsRequest = (async () => {
          try {
            const response = await fetch(`${opts.upstreamBase}/models`, { headers });
            return response.ok ? await response.json() : undefined;
          } catch {
            return undefined;
          }
        })();
        const [catalogData, modelsData] = await Promise.all([catalogRequest, modelsRequest]);

        let catalogModels;
        if (catalogData) {
          const merged = vibeCatalogFromUpstream(catalogData, provider.models);
          if (Object.keys(merged).length) catalogModels = merged;
        }
        if (!modelsData) return catalogModels ?? provider.models;

        // Keep static metadata for known ids the Vibe catalog does not list,
        // then let explicit /v1/models limits and capabilities override it.
        // Vibe-only entries remain in the result with their labels and aliases.
        const base = catalogModels
          ? { ...provider.models, ...catalogModels }
          : provider.models;
        const merged = openAIModelsFromUpstream(modelsData, base);
        if (catalogModels) return { ...catalogModels, ...merged };
        return Object.keys(merged).length ? merged : provider.models;
      },
    },
  };
};

export default { id: PROVIDER, server: MistralVibePlugin };

// Helpers for tests; an object export is never treated as a plugin.
export const _internal = { resolveOptions, sanitizeHeaders, loadConfig };
