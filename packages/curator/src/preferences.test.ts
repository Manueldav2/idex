import { describe, it, expect } from "vitest";
import type { Card } from "@idex/types";
import {
  emptyPreferences,
  applyFeedback,
  decayPreferences,
  cardTopics,
  isMuted,
  topicWeight,
  normalizeTopic,
  MAX_WEIGHT,
  DEFAULT_HALF_LIFE_MS,
  PREF_VERSION,
} from "./preferences.js";

function card(over: Partial<Card> = {}): Card {
  return {
    id: "c1",
    source: "x",
    url: "https://x.com/p/1",
    oembed: null,
    relevanceReason: "About LangGraph agent orchestration",
    score: 0.5,
    fetchedAt: 0,
    fallback: {
      text: "Shipping a LangGraph pipeline with Postgres and pgvector. So good.",
      author: { name: "Dev", handle: "devhandle" },
      createdAt: "2026-01-01T00:00:00Z",
    },
    ...over,
  };
}

describe("normalizeTopic", () => {
  it("lowercases and trims surrounding punctuation", () => {
    expect(normalizeTopic("  LangGraph!! ")).toBe("langgraph");
    expect(normalizeTopic("#Rust.")).toBe("rust");
  });
});

describe("cardTopics", () => {
  it("extracts content tokens, drops generic filler, dedups", () => {
    const topics = cardTopics(card());
    expect(topics).toContain("langgraph");
    expect(topics).toContain("postgres");
    expect(topics).toContain("pgvector");
    // generic words are filtered
    expect(topics).not.toContain("agent");
    expect(topics).not.toContain("ai");
    // dedup: langgraph appears in reason AND text but once in output
    expect(topics.filter((t) => t === "langgraph")).toHaveLength(1);
  });

  it("caps the number of topics", () => {
    const many = Array.from({ length: 40 }, (_, i) => `topicword${i}`).join(" ");
    const topics = cardTopics(card({ fallback: { text: many, author: { name: "a", handle: "h" }, createdAt: "" } }));
    expect(topics.length).toBeLessThanOrEqual(16);
  });
});

describe("emptyPreferences", () => {
  it("is a clean versioned object", () => {
    const p = emptyPreferences(123);
    expect(p).toEqual({ version: PREF_VERSION, boosts: {}, muted: [], saved: [], updatedAt: 123 });
  });
});

describe("applyFeedback — weights", () => {
  it("'up' nudges, 'more' boosts harder", () => {
    let p = emptyPreferences(0);
    p = applyFeedback(p, { action: "up", topics: ["langgraph"], now: 1 });
    expect(topicWeight(p, "langgraph")).toBeCloseTo(0.25);
    p = applyFeedback(p, { action: "more", topics: ["langgraph"], now: 2 });
    expect(topicWeight(p, "langgraph")).toBeCloseTo(0.85);
    expect(p.updatedAt).toBe(2);
  });

  it("clamps to ±MAX_WEIGHT no matter how many boosts", () => {
    let p = emptyPreferences(0);
    for (let i = 0; i < 20; i++) p = applyFeedback(p, { action: "more", topics: ["rust"], now: i });
    expect(topicWeight(p, "rust")).toBe(MAX_WEIGHT);
    for (let i = 0; i < 40; i++) p = applyFeedback(p, { action: "less", topics: ["rust"], now: 100 + i });
    expect(topicWeight(p, "rust")).toBe(-MAX_WEIGHT);
  });

  it("prunes near-zero weights (up then down cancels out)", () => {
    let p = emptyPreferences(0);
    p = applyFeedback(p, { action: "up", topics: ["svelte"], now: 1 });
    p = applyFeedback(p, { action: "down", topics: ["svelte"], now: 2 });
    expect(p.boosts).not.toHaveProperty("svelte");
    expect(topicWeight(p, "svelte")).toBe(0);
  });

  it("ignores generic topics", () => {
    let p = emptyPreferences(0);
    p = applyFeedback(p, { action: "more", topics: ["ai", "agent", "app"], now: 1 });
    expect(Object.keys(p.boosts)).toHaveLength(0);
  });

  it("does not mutate the input", () => {
    const p0 = emptyPreferences(0);
    const p1 = applyFeedback(p0, { action: "more", topics: ["prisma"], now: 1 });
    expect(p0.boosts).toEqual({});
    expect(p1).not.toBe(p0);
  });
});

describe("applyFeedback — mute/unmute", () => {
  it("mute adds a hard filter and clears any boost", () => {
    let p = emptyPreferences(0);
    p = applyFeedback(p, { action: "up", topics: ["crypto"], now: 1 });
    p = applyFeedback(p, { action: "mute", topics: ["crypto"], now: 2 });
    expect(isMuted(p, "crypto")).toBe(true);
    expect(p.boosts).not.toHaveProperty("crypto");
  });

  it("a positive reaction un-mutes a topic", () => {
    let p = emptyPreferences(0);
    p = applyFeedback(p, { action: "mute", topics: ["webgl"], now: 1 });
    expect(isMuted(p, "webgl")).toBe(true);
    p = applyFeedback(p, { action: "more", topics: ["webgl"], now: 2 });
    expect(isMuted(p, "webgl")).toBe(false);
    expect(topicWeight(p, "webgl")).toBeGreaterThan(0);
  });

  it("unmute removes the filter", () => {
    let p = emptyPreferences(0);
    p = applyFeedback(p, { action: "mute", topics: ["nft"], now: 1 });
    p = applyFeedback(p, { action: "unmute", topics: ["nft"], now: 2 });
    expect(isMuted(p, "nft")).toBe(false);
  });
});

describe("applyFeedback — save/unsave", () => {
  it("saves and unsaves card ids without duplicates", () => {
    let p = emptyPreferences(0);
    p = applyFeedback(p, { action: "save", cardId: "card-7", now: 1 });
    p = applyFeedback(p, { action: "save", cardId: "card-7", now: 2 });
    expect(p.saved).toEqual(["card-7"]);
    p = applyFeedback(p, { action: "unsave", cardId: "card-7", now: 3 });
    expect(p.saved).toEqual([]);
  });
});

describe("decayPreferences", () => {
  it("halves a boost after exactly one half-life", () => {
    let p = emptyPreferences(0);
    p = applyFeedback(p, { action: "more", topics: ["rag"], now: 0 }); // 0.6
    const d = decayPreferences(p, { now: DEFAULT_HALF_LIFE_MS });
    expect(topicWeight(d, "rag")).toBeCloseTo(0.3, 5);
    expect(d.updatedAt).toBe(DEFAULT_HALF_LIFE_MS);
  });

  it("prunes boosts that decay below threshold", () => {
    let p = emptyPreferences(0);
    p = applyFeedback(p, { action: "up", topics: ["zig"], now: 0 }); // 0.25
    const d = decayPreferences(p, { now: 10 * DEFAULT_HALF_LIFE_MS }); // ~0.00024
    expect(d.boosts).not.toHaveProperty("zig");
  });

  it("never touches mutes or saves", () => {
    let p = emptyPreferences(0);
    p = applyFeedback(p, { action: "mute", topics: ["politics"], now: 0 });
    p = applyFeedback(p, { action: "save", cardId: "x", now: 0 });
    const d = decayPreferences(p, { now: 100 * DEFAULT_HALF_LIFE_MS });
    expect(d.muted).toEqual(["politics"]);
    expect(d.saved).toEqual(["x"]);
  });
});
