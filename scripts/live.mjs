#!/usr/bin/env node
/**
 * Live regression, once per key.
 *
 *   npm run test:live                                 # every key it can find
 *   npm run test:live -- --test-name-pattern=billing  # extra args reach node --test
 *
 * Keys and other settings come from the environment first, then from
 * `.env.local` at the repo root, a git-ignored file (see .env.local.example)
 * that holds:
 *
 *   MISTRAL_VIBE_KEY   the Plan key: a Vibe key, created at chat.mistral.ai →
 *                      Code › Extensions › Vibe CLI (whoami: plan_type CHAT).
 *   MISTRAL_API_KEY    an API key from the Console (whoami: plan_type API).
 * Either kind draws the Vibe allowance through the plugin and the API
 * allowance without the attribution; the kind only decides which models the
 * key may run.
 *
 * With only one of them the suite runs once, for whatever kind of key that
 * is: the tests read the kind off whoami and adapt. With both, each key gets
 * its own `node --test test/live.test.mjs` process, so the pool tests answer
 * for each key on its own: through the plugin a completion has to move
 * vibe_budget for either kind, and without the attribution it has to move
 * api_budget for either kind (the attribution decides the pool, not the key).
 *
 * Every other variable in `.env.local` reaches the test processes as well,
 * so network settings live there too: MISTRAL_UPSTREAM_BASE,
 * MISTRAL_CONSOLE_BASE, and a proxy. Node's fetch ignores HTTPS_PROXY and
 * the like unless NODE_USE_ENV_PROXY is set before the process starts, and
 * it cannot be switched on from inside a process: when a proxy variable is in
 * effect and the switch is off, this script starts itself over once, with
 * the switch on.
 *
 * Each run opens with the key's label, its last four characters and what
 * whoami says it is (so two swapped values are caught before any quota
 * moves). A whoami that cannot be reached at all, three attempts in a row
 * (a proxy's first connection is often the slow one), stops the whole run
 * there, before the suite spends minutes on connect timeouts (LIVE_FORCE=1
 * runs it anyway). Everything a run prints goes through a redactor first:
 * no run of eight or more characters of a key reaches the terminal, however
 * the output split it.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  askWhoamiAgain,
  DEFAULT_USER_AGENT,
  identifyKey,
  PREFLIGHT_ATTEMPTS,
} from "../src/core.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const KEYS_FILE = join(root, ".env.local");
const TEST_FILE = join("test", "live.test.mjs");
/** Read by the suite, or by this script, as a key: one goes to a run, alone. */
const KEY_VARIABLES = ["MISTRAL_VIBE_KEY", "MISTRAL_API_KEY", "VIBE_API_KEY"];
const PROXY_VARIABLES = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "ALL_PROXY",
  "all_proxy",
];

/** The shortest piece of a key that is redacted (see redact). */
const PIECE = 8;

/** `NAME=value` lines of a dotenv-style file; comments and blanks skipped. */
function loadDotenv(file) {
  if (!existsSync(file)) return {};
  const values = {};
  for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const value = match[2].trim().replace(/^(['"])([\s\S]*)\1$/, "$2");
    if (value) values[match[1]] = value;
  }
  return values;
}

/** The environment of a run: `.env.local` under whatever the shell already set. */
function effectiveEnvironment() {
  const env = { ...loadDotenv(KEYS_FILE) };
  for (const [name, value] of Object.entries(process.env)) {
    if (value) env[name] = value;
  }
  return env;
}

/**
 * Node only honours the proxy variables when NODE_USE_ENV_PROXY was set
 * before it started. When a proxy is in effect and the switch is off, this
 * script runs itself again with the switch on and returns that exit status;
 * null when no restart was needed.
 */
function restartBehindProxy() {
  const env = effectiveEnvironment();
  if (env.NODE_USE_ENV_PROXY || !PROXY_VARIABLES.some((name) => env[name])) return null;
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), ...process.argv.slice(2)],
    { env: { ...env, NODE_USE_ENV_PROXY: "1" }, stdio: "inherit" }
  );
  return result.error ? 1 : (result.status ?? 1);
}

/** Every run of the suite: which key, and how to name it. */
function planRuns(env) {
  const vibe = env.MISTRAL_VIBE_KEY;
  const api = env.MISTRAL_API_KEY || env.VIBE_API_KEY;
  if (vibe && api && vibe !== api) {
    return [
      { key: vibe, label: "Plan key (MISTRAL_VIBE_KEY)" },
      { key: api, label: `API key (${env.MISTRAL_API_KEY ? "MISTRAL_API_KEY" : "VIBE_API_KEY"})` },
    ];
  }
  // One key (or the same one under both names): its kind is not implied by
  // its name, so the tests read it off whoami.
  const key = vibe || api;
  if (!key) return [];
  const name = vibe ? "MISTRAL_VIBE_KEY" : env.MISTRAL_API_KEY ? "MISTRAL_API_KEY" : "VIBE_API_KEY";
  return [{ key, label: `key (${name})` }];
}

/**
 * Where `line` holds a piece of a key: the [start, end) spans of PIECE or
 * more consecutive characters that one of `secrets` contains, each grown as
 * far as that key still contains it. Left to right, never overlapping.
 */
function keyPieces(line, secrets) {
  const spans = [];
  let i = 0;
  while (i + PIECE <= line.length) {
    const secret = secrets.find((s) => s.includes(line.slice(i, i + PIECE)));
    if (secret === undefined) {
      i += 1;
      continue;
    }
    let end = i + PIECE;
    while (end < line.length && secret.includes(line.slice(i, end + 1))) end += 1;
    spans.push([i, end]);
    i = end;
  }
  return spans;
}

/**
 * The environment of one run: the effective one, with `run.key` as the only
 * key under any of the names the suite or this script read.
 */
function environmentFor(run, env) {
  const childEnv = { ...env, MISTRAL_API_KEY: run.key };
  for (const name of KEY_VARIABLES) {
    if (name !== "MISTRAL_API_KEY") delete childEnv[name];
  }
  return childEnv;
}

/** One `node --test` run on `run.key`, its output redacted line by line. */
function runSuite(run, secrets, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--test", ...args, TEST_FILE], {
      cwd: root,
      env: environmentFor(run, env),
      stdio: ["ignore", "pipe", "pipe"],
    });

    // Line-buffered, so a key written in two chunks is seen whole. Beyond
    // that, a piece of a key is as sensitive as all of it: every run of
    // PIECE or more consecutive characters of a key goes, wherever the
    // output broke it and whatever it is glued to. Four characters are what
    // the header shows on purpose; a random key shares no longer run with
    // ordinary output by chance.
    const redact = (line) => {
      let out = line;
      for (const [start, end] of keyPieces(line, secrets).reverse()) {
        out = `${out.slice(0, start)}<redacted>${out.slice(end)}`;
      }
      return out.replace(/Bearer\s+\S{12,}/g, "Bearer <redacted>");
    };
    const pipe = (stream, sink) => {
      let leftover = "";
      stream.on("data", (chunk) => {
        leftover += chunk.toString("utf8");
        const lines = leftover.split("\n");
        leftover = lines.pop();
        for (const line of lines) sink(`${redact(line)}\n`);
      });
      stream.on("end", () => {
        if (leftover) sink(`${redact(leftover)}\n`);
      });
    };
    pipe(child.stdout, (text) => process.stdout.write(text));
    pipe(child.stderr, (text) => process.stderr.write(text));

    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (signal) process.stderr.write(`[live] run ended on signal ${signal}\n`);
      resolve(code ?? 1);
    });
  });
}

/** One whoami read. `status` is missing when whoami was not reached at all. */
async function askWhoami(run, env) {
  try {
    return await identifyKey(run.key, {
      userAgent: DEFAULT_USER_AGENT,
      consoleBase: env.MISTRAL_CONSOLE_BASE || undefined,
    });
  } catch (error) {
    return { keyType: "unknown", error };
  }
}

/**
 * Asks whoami what kind of key this is, before any quota moves, and gives
 * it PREFLIGHT_ATTEMPTS tries to answer at all.
 */
async function typeOf(run, env) {
  let info;
  let reads = 0;
  while (askWhoamiAgain(info, reads)) {
    info = await askWhoami(run, env);
    reads += 1;
  }
  return info;
}

/** True when whoami gave no answer at all, as against refusing the key. */
function unreachable(info) {
  return info.keyType === "unknown" && info.status === undefined;
}

/** One line on what whoami said; `info.status` is absent when it was not reached. */
function verdict(info) {
  if (info.error) return `whoami failed (${info.error.message ?? info.error})`;
  if (unreachable(info)) {
    return `whoami unreachable (no answer in ${PREFLIGHT_ATTEMPTS} attempts)`;
  }
  if (info.keyType === "unknown") {
    return `whoami did not type it (HTTP ${info.status})`;
  }
  return `whoami: ${info.keyType} key (plan_type ${info.planType}, ${info.planName ?? "no plan name"})`;
}

async function main() {
  const restarted = restartBehindProxy();
  if (restarted !== null) return restarted;

  const env = effectiveEnvironment();
  const runs = planRuns(env);
  if (!runs.length) {
    process.stderr.write(
      "[live] no key to test. Put one or both keys in .env.local (see .env.local.example), " +
        "or set MISTRAL_VIBE_KEY / MISTRAL_API_KEY in your shell.\n"
    );
    return 2;
  }

  // Anything given to this script after `--` goes to node --test. The spec
  // reporter is the readable one when output is piped, as it is here.
  const args = process.argv.slice(2);
  if (!args.some((arg) => arg.startsWith("--test-reporter"))) {
    args.unshift("--test-reporter=spec");
  }
  const secrets = runs.map((run) => run.key);
  const force = ["1", "true", "yes"].includes(String(env.LIVE_FORCE ?? "").toLowerCase());
  const rule = "=".repeat(72);

  const results = [];
  for (const [i, run] of runs.entries()) {
    const info = await typeOf(run, env);
    const head = `[${i + 1}/${runs.length}] ${run.label}, …${run.key.slice(-4)}`;
    process.stdout.write(`\n${rule}\n[live] ${head} — ${verdict(info)}\n${rule}\n`);
    if (unreachable(info) && !force) {
      process.stdout.write(
        "[live] stopped here: the console could not be reached, so the suite would only wait " +
          "out its connect timeouts. On a network that reaches Mistral through a proxy, put " +
          "HTTPS_PROXY in .env.local or your shell (this script switches Node's fetch over to " +
          "it). Set LIVE_FORCE=1 to run anyway.\n"
      );
      return 1;
    }
    const code = await runSuite(run, secrets, args, env);
    results.push(code);
    process.stdout.write(`[live] ${run.label}: ${code === 0 ? "passed" : `exit ${code}`}\n`);
  }

  const failed = results.filter((code) => code !== 0).length;
  process.stdout.write(`\n[live] ${runs.length - failed}/${runs.length} run(s) passed\n`);
  return failed ? 1 : 0;
}

process.exitCode = await main();
