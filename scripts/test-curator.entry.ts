/**
 * tsx entry — actual e2e curator test. Loaded by test-curator.mjs so
 * we can import .ts files directly without an emit step.
 */
import { planFromContext, curateLive } from "../packages/curator/src/curator.ts";
import { planQueriesWithAgent } from "../packages/curator/src/agent-planner.ts";
import { callGLM46 } from "../packages/curator/src/openrouter.ts";
import type { ContextEvent } from "../packages/types/src/index.ts";

const C = {
  R: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  cyan: "\x1b[36m",
  grey: "\x1b[90m",
};

const log = {
  header: (s: string) =>
    console.log(`\n${C.bold}${C.cyan}━━━ ${s} ━━━${C.R}\n`),
  ok: (s: string) => console.log(`  ${C.green}✓${C.R} ${s}`),
  fail: (s: string) => console.log(`  ${C.red}✗${C.R} ${s}`),
  data: (s: string) => console.log(`  ${C.grey}${s}${C.R}`),
};

import { readFileSync } from "node:fs";
import { homedir } from "node:os";

const prompt = process.env.PROMPT ?? "";
const openrouterApiKey = process.env.OPENROUTER_API_KEY ?? "";
const composioApiKey = process.env.COMPOSIO_API_KEY ?? "";
const composioConnectedAccountId =
  process.env.COMPOSIO_CONNECTED_ACCOUNT_ID || null;

// The X bearer token lives in ~/.idex/config.json (not the keychain), which
// is what the running app reads. Load it here so the harness reflects the
// real feed the user sees.
let xBearerToken = "";
try {
  const cfg = JSON.parse(readFileSync(`${homedir()}/.idex/config.json`, "utf8"));
  if (typeof cfg.xBearerToken === "string") xBearerToken = cfg.xBearerToken;
} catch {
  /* ignore */
}

log.header("Curator e2e — credentials");
console.log(
  `  OPENROUTER_API_KEY:           ${openrouterApiKey ? C.green + "✓" : C.red + "✗ missing"}${C.R}`,
);
console.log(
  `  COMPOSIO_API_KEY:             ${composioApiKey ? C.green + "✓" : C.red + "✗ missing"}${C.R}`,
);
console.log(
  `  COMPOSIO_CONNECTED_ACCOUNT_ID: ${composioConnectedAccountId ? C.green + "✓" : C.red + "✗"} ${C.dim}(optional)${C.R}`,
);

const events: ContextEvent[] = [
  { kind: "user_input", text: prompt, ts: Date.now() },
];
const input = { recentEvents: events, projectHint: "idex" };

log.header("Phase 1 — the prompt");
console.log(`  ${C.bold}${prompt}${C.R}`);

log.header("Phase 2 — deterministic plan (token extraction)");
const det = planFromContext(input);
log.data(`directTopics:   [${det.directTopics.join(", ")}]`);
log.data(`adjacentTopics: [${det.adjacentTopics.join(", ")}]`);
log.data(`xQueries:       [${det.xQueries.join(", ")}]`);

if (openrouterApiKey) {
  log.header("Phase 3a — GLM-4.6 plan (via OpenRouter)");
  try {
    const conv = `USER: ${prompt}`;
    const plan = await callGLM46({
      apiKey: openrouterApiKey,
      conversation: conv,
      projectHint: "idex",
    });
    log.data(`summary:        ${plan.summary}`);
    log.data(`directTopics:   [${plan.directTopics.join(", ")}]`);
    log.data(`adjacentTopics: [${plan.adjacentTopics.join(", ")}]`);
    log.data(`xQueries:       [${plan.xQueries.join(", ")}]`);
  } catch (e: any) {
    log.fail(`GLM-4.6 failed: ${e.message}`);
  }

  log.header("Phase 3b — agent-planner (natural-phrase X queries)");
  try {
    const agentPlan = await planQueriesWithAgent({
      recentEvents: events,
      projectHint: "idex",
      openRouterKey: openrouterApiKey,
    });
    if (agentPlan) {
      log.data(`reason:  ${agentPlan.reason}`);
      log.data(`queries: [${agentPlan.queries.join(", ")}]`);
    } else {
      log.fail("agent-planner returned null");
    }
  } catch (e: any) {
    log.fail(`agent-planner failed: ${e.message}`);
  }
} else {
  log.fail("Skipping LLM planners — no OPENROUTER_API_KEY");
}

log.header("Phase 4 — full curateLive pipeline (real API calls)");
console.log(
  `  X_BEARER_TOKEN:               ${xBearerToken ? C.green + "✓ (from config.json)" : C.red + "✗ missing"}${C.R}`,
);
const result = await curateLive(input, {
  limit: 40,
  xBearerToken: xBearerToken || null,
  credentials: {
    openrouterApiKey,
    composioApiKey,
    composioConnectedAccountId,
  },
  openRouterKey: openrouterApiKey,
});

log.data(`plan summary:    ${result.plan.summary}`);
log.data(`plan directTopics: [${result.plan.directTopics.join(", ")}]`);
log.data(`plan xQueries:   [${result.plan.xQueries.join(", ")}]`);
log.data(`final card count: ${result.cards.length}`);

const bySource = result.cards.reduce(
  (acc: Record<string, number>, c) => {
    acc[c.source] = (acc[c.source] || 0) + 1;
    return acc;
  },
  {},
);
log.header("Phase 5 — final cards (top 20)");
console.log(`  source breakdown:`);
for (const [src, n] of Object.entries(bySource)) {
  console.log(`    ${C.blue}${src.padEnd(11)}${C.R} ${n}`);
}
console.log();
result.cards.slice(0, 20).forEach((c, i) => {
  const author = c.fallback?.author?.handle || "?";
  const text = (c.fallback?.text || "").slice(0, 100).replace(/\n/g, " ");
  const score = (c.score || 0).toFixed(2);
  const src = (c.source || "?").padEnd(11);
  console.log(
    `  ${C.dim}${String(i + 1).padStart(2)}.${C.R} ${C.blue}${src}${C.R} ${C.dim}[${score}]${C.R} ${C.bold}@${author}${C.R} ${C.grey}— ${text}${C.R}`,
  );
});

console.log(
  `\n${C.bold}${C.cyan}Done.${C.R} Inspect cards above against:\n  "${prompt}"\n`,
);
