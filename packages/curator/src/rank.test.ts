import { describe, it, expect } from "vitest";
import type { Card } from "@idex/types";
import { emptyPreferences, applyFeedback, MAX_WEIGHT } from "./preferences.js";
import { preferenceWeight, applyPreferences } from "./rank.js";

/** Minimal valid card factory. Pass `over` to customise any field. */
function card(over: Partial<Card> & { id: string }): Card {
  return {
    source: "x",
    url: `https://x.com/p/${over.id}`,
    oembed: null,
    relevanceReason: "",
    score: 0.5,
    fetchedAt: 0,
    fallback: {
      text: "",
      author: { name: "Test", handle: "testhandle" },
      createdAt: "2026-01-01T00:00:00Z",
    },
    ...over,
  };
}

describe("preferenceWeight", () => {
  it("returns 0 for empty preferences", () => {
    const c = card({ id: "c1", relevanceReason: "About LangGraph workflows" });
    expect(preferenceWeight(c, emptyPreferences(0))).toBe(0);
  });

  it("returns a positive weight when a card topic is boosted", () => {
    let prefs = emptyPreferences(0);
    prefs = applyFeedback(prefs, { action: "more", topics: ["langgraph"], now: 1 });
    const c = card({ id: "c2", relevanceReason: "LangGraph multi-agent pipeline" });
    expect(preferenceWeight(c, prefs)).toBeGreaterThan(0);
  });

  it("returns a negative weight when a card topic is suppressed", () => {
    let prefs = emptyPreferences(0);
    prefs = applyFeedback(prefs, { action: "less", topics: ["crypto"], now: 1 });
    const c = card({ id: "c3", relevanceReason: "crypto trading bots and nft launches" });
    expect(preferenceWeight(c, prefs)).toBeLessThan(0);
  });

  it("is bounded to [-MAX_WEIGHT, MAX_WEIGHT] even for many matching topics", () => {
    // Build prefs with many boosted topics, each at MAX_WEIGHT.
    let prefs = emptyPreferences(0);
    const topics = ["rust", "wasm", "postgres", "redis", "docker", "graphql",
                    "prisma", "svelte", "deno", "bun", "elysia", "hono",
                    "pgvector", "rag", "langgraph", "trpc"];
    for (const t of topics) {
      // Saturate each topic boost.
      for (let i = 0; i < 10; i++) {
        prefs = applyFeedback(prefs, { action: "more", topics: [t], now: i });
      }
    }
    // Build a card that mentions all 16 topics.
    const c = card({
      id: "c4",
      relevanceReason: topics.join(" "),
    });
    const w = preferenceWeight(c, prefs);
    expect(w).toBeLessThanOrEqual(MAX_WEIGHT);
    expect(w).toBeGreaterThanOrEqual(-MAX_WEIGHT);
  });

  it("returns 0 for a card with no matching topics", () => {
    let prefs = emptyPreferences(0);
    prefs = applyFeedback(prefs, { action: "more", topics: ["rust"], now: 1 });
    // Card that doesn't mention rust at all.
    const c = card({ id: "c5", relevanceReason: "Postgres migration guide pgvector" });
    expect(preferenceWeight(c, prefs)).toBe(0);
  });
});

describe("applyPreferences — mute gate", () => {
  it("drops cards whose topic set overlaps with muted topics", () => {
    let prefs = emptyPreferences(0);
    prefs = applyFeedback(prefs, { action: "mute", topics: ["crypto"], now: 1 });

    const cards: Card[] = [
      card({ id: "a", score: 0.9, relevanceReason: "crypto trading strategies" }),
      card({ id: "b", score: 0.7, relevanceReason: "postgres replication setup" }),
    ];
    const result = applyPreferences(cards, prefs);
    expect(result.map((c) => c.id)).toEqual(["b"]);
  });

  it("drops a card if ANY of its topics is muted (partial overlap)", () => {
    let prefs = emptyPreferences(0);
    prefs = applyFeedback(prefs, { action: "mute", topics: ["nft"], now: 1 });

    const c = card({
      id: "x",
      relevanceReason: "postgres scaling tips",
      fallback: {
        text: "nft marketplace built on solana",
        author: { name: "A", handle: "h" },
        createdAt: "",
      },
    });
    const result = applyPreferences([c], prefs);
    expect(result).toHaveLength(0);
  });

  it("passes cards that have none of their topics muted", () => {
    let prefs = emptyPreferences(0);
    prefs = applyFeedback(prefs, { action: "mute", topics: ["crypto"], now: 1 });

    const c = card({ id: "safe", relevanceReason: "langgraph rag pipeline" });
    const result = applyPreferences([c], prefs);
    expect(result).toHaveLength(1);
  });
});

describe("applyPreferences — score adjustment", () => {
  it("boosted card rises above neutral cards", () => {
    let prefs = emptyPreferences(0);
    prefs = applyFeedback(prefs, { action: "more", topics: ["langgraph"], now: 1 });

    const cards: Card[] = [
      card({ id: "neutral", score: 0.8, relevanceReason: "postgres replication tips" }),
      card({ id: "boosted", score: 0.6, relevanceReason: "LangGraph orchestration deep dive" }),
    ];
    const result = applyPreferences(cards, prefs);
    // boosted had lower base score but should now rank above neutral.
    expect(result[0].id).toBe("boosted");
    expect(result[0].score).toBeGreaterThan(result[1].score);
  });

  it("disliked card sinks below neutral cards", () => {
    let prefs = emptyPreferences(0);
    for (let i = 0; i < 3; i++) {
      prefs = applyFeedback(prefs, { action: "less", topics: ["crypto"], now: i });
    }

    const cards: Card[] = [
      card({ id: "disliked", score: 0.9, relevanceReason: "crypto trading bots" }),
      card({ id: "neutral",  score: 0.5, relevanceReason: "postgres replication tips" }),
    ];
    const result = applyPreferences(cards, prefs);
    // disliked had a higher base score but should sink below neutral.
    expect(result[0].id).toBe("neutral");
  });

  it("cards with no matching topics retain their relative order", () => {
    const prefs = emptyPreferences(0); // no boosts

    const cards: Card[] = [
      card({ id: "first",  score: 0.8, relevanceReason: "postgres scaling" }),
      card({ id: "second", score: 0.6, relevanceReason: "redis caching" }),
      card({ id: "third",  score: 0.4, relevanceReason: "docker compose tips" }),
    ];
    const result = applyPreferences(cards, prefs);
    // All get 0 weight; stable sort preserves original order.
    expect(result.map((c) => c.id)).toEqual(["first", "second", "third"]);
  });

  it("clamps adjusted score to 0 when preference pushes below zero", () => {
    let prefs = emptyPreferences(0);
    for (let i = 0; i < 5; i++) {
      prefs = applyFeedback(prefs, { action: "less", topics: ["crypto"], now: i });
    }
    const c = card({ id: "c", score: 0.1, relevanceReason: "crypto nft" });
    const [result] = applyPreferences([c], prefs);
    expect(result.score).toBeGreaterThanOrEqual(0);
  });

  it("clamps adjusted score to 1 when preference pushes above one", () => {
    let prefs = emptyPreferences(0);
    for (let i = 0; i < 5; i++) {
      prefs = applyFeedback(prefs, { action: "more", topics: ["langgraph"], now: i });
    }
    const c = card({ id: "c", score: 0.95, relevanceReason: "LangGraph orchestration" });
    const [result] = applyPreferences([c], prefs);
    expect(result.score).toBeLessThanOrEqual(1);
  });
});

describe("applyPreferences — non-mutating", () => {
  it("does not mutate the input array", () => {
    let prefs = emptyPreferences(0);
    prefs = applyFeedback(prefs, { action: "mute", topics: ["crypto"], now: 1 });

    const cards: Card[] = [
      card({ id: "a", score: 0.9, relevanceReason: "crypto" }),
      card({ id: "b", score: 0.5, relevanceReason: "langgraph" }),
    ];
    const original = [...cards];
    applyPreferences(cards, prefs);
    expect(cards).toHaveLength(original.length);
    expect(cards[0].id).toBe("a");
    expect(cards[0].score).toBe(0.9);
  });

  it("does not mutate the card objects themselves", () => {
    let prefs = emptyPreferences(0);
    prefs = applyFeedback(prefs, { action: "more", topics: ["langgraph"], now: 1 });

    const c = card({ id: "c", score: 0.5, relevanceReason: "LangGraph pipeline" });
    const originalScore = c.score;
    applyPreferences([c], prefs);
    expect(c.score).toBe(originalScore);
  });
});

describe("applyPreferences — opts.limit", () => {
  it("returns at most `limit` cards", () => {
    const prefs = emptyPreferences(0);
    const cards = [
      card({ id: "a", score: 0.9, relevanceReason: "langgraph" }),
      card({ id: "b", score: 0.7, relevanceReason: "postgres" }),
      card({ id: "c", score: 0.5, relevanceReason: "redis" }),
    ];
    const result = applyPreferences(cards, prefs, { limit: 2 });
    expect(result).toHaveLength(2);
    expect(result[0].id).toBe("a");
  });
});
