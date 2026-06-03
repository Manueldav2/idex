/**
 * User-feedback preferences for the curator.
 *
 * The curator already derives WHAT the user is working on (goal.ts) and ranks
 * live cards by source + media + relevance. What it never had was a *memory of
 * what the user actually liked*. The roadmap calls for a thumbs-up/down loop and
 * user-controlled topic boosts ("more like this" / "less like this"); this
 * module is the persistent, pure core of that loop.
 *
 * A `TopicPreferences` is a small, serialisable object the desktop app stores at
 * `~/.idex/preferences.json`. Every reaction the user gives a card is turned
 * into per-TOPIC weight — not per-card — so the signal generalises: thumbs-down
 * on three crypto cards quietly suppresses the whole topic, not just those three
 * posts. `rank.ts` then folds these weights into the feed ranking.
 *
 * Design choices:
 *   - **Topic-level, not card-level.** Cards are ephemeral; topics recur. We
 *     extract a card's topics the same way the goal extractor reads the user
 *     (lowercase content tokens, generic AI filler dropped) so boosts line up
 *     with the curator's own vocabulary.
 *   - **Bounded weights.** Boosts are clamped to ±`MAX_WEIGHT` so a user who
 *     mashes "more like this" can nudge, never hijack, the ranking — relevance
 *     and recency still matter.
 *   - **Decay.** Tastes drift. `decayPreferences` half-lifes boosts toward zero
 *     so a topic you cared about last month fades unless you keep reinforcing
 *     it. Mutes and saves do NOT decay — those are explicit, durable choices.
 *   - **Pure + injectable clock.** No I/O, no `Date.now()` baked in; every
 *     mutator takes `now` so the logic is deterministic and unit-testable.
 */
import type { Card } from "@idex/types";

export type FeedbackAction =
  | "up" // thumbs up — mild boost
  | "down" // thumbs down — mild suppression
  | "more" // "more like this" — strong boost
  | "less" // "less like this" — strong suppression
  | "mute" // hard-hide this topic
  | "unmute" // undo a mute
  | "save" // bookmark a card for "read later"
  | "unsave"; // remove a bookmark

export interface TopicPreferences {
  /** Schema version, so a stored file can be migrated forward later. */
  version: number;
  /** Normalised topic → weight in [-MAX_WEIGHT, MAX_WEIGHT]. */
  boosts: Record<string, number>;
  /** Topics the user explicitly muted — a hard filter applied during ranking. */
  muted: string[];
  /** Card ids saved for "read later". */
  saved: string[];
  /** ms epoch of the last mutation — the anchor for time decay. */
  updatedAt: number;
}

export const PREF_VERSION = 1;

/** Boosts never exceed this magnitude — feedback nudges, it can't dominate. */
export const MAX_WEIGHT = 1.5;

/** How far each action moves a topic's weight. */
const STEP: Record<"up" | "down" | "more" | "less", number> = {
  up: 0.25,
  down: -0.25,
  more: 0.6,
  less: -0.6,
};

/** Default decay half-life: a boost loses half its strength every 14 days. */
export const DEFAULT_HALF_LIFE_MS = 14 * 24 * 60 * 60 * 1000;

/** Below this magnitude a boost is dropped entirely to keep the map small. */
const PRUNE_THRESHOLD = 0.02;

/**
 * Generic / filler tokens that should never become a preference topic — the
 * same family the curator's relevance gate rejects. Boosting "ai" or "app"
 * would match almost everything and make the signal meaningless.
 */
const GENERIC = new Set([
  "ai", "agent", "agents", "agentic", "tool", "tools", "llm", "llms",
  "token", "tokens", "app", "apps", "code", "coding", "model", "models",
  "api", "dev", "build", "building", "data", "prompt", "prompts",
  "software", "tech", "startup", "feature", "features", "thing", "stuff",
  "the", "and", "for", "with", "you", "your", "this", "that", "from",
  "new", "how", "why", "what", "when", "are", "was", "out", "via", "use",
  "using", "just", "like", "via", "into", "over", "more", "less", "best",
]);

/** Lowercase, strip punctuation edges, collapse — the canonical topic key. */
export function normalizeTopic(t: string): string {
  return t
    .toLowerCase()
    .trim()
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
}

/**
 * Extract the topic tokens a card is "about". Reads the relevance reason
 * (curator's own words), the post text, and the author handle. This is the
 * shared contract `rank.ts` relies on: a card's topics are matched against the
 * preference weights.
 */
export function cardTopics(card: Card): string[] {
  const parts = [
    card.relevanceReason ?? "",
    card.fallback?.text ?? "",
    card.fallback?.author?.handle ?? "",
  ];
  const text = parts.join(" ").toLowerCase();
  const raw = text.match(/[a-z][a-z0-9_.+-]{2,}/g) ?? [];
  const seen = new Set<string>();
  const topics: string[] = [];
  for (const tok of raw) {
    const t = normalizeTopic(tok);
    if (t.length < 3 || GENERIC.has(t) || seen.has(t)) continue;
    seen.add(t);
    topics.push(t);
  }
  // Cap so one verbose card can't register dozens of weak topics.
  return topics.slice(0, 16);
}

const clamp = (n: number): number => Math.max(-MAX_WEIGHT, Math.min(MAX_WEIGHT, n));

/** A fresh, empty preference object. */
export function emptyPreferences(now = 0): TopicPreferences {
  return { version: PREF_VERSION, boosts: {}, muted: [], saved: [], updatedAt: now };
}

export interface FeedbackInput {
  action: FeedbackAction;
  /** Topics the reaction applies to. Required for up/down/more/less/mute/unmute. */
  topics?: string[];
  /** Card id — required for save/unsave. */
  cardId?: string;
  /** Injected clock (ms epoch). */
  now?: number;
}

/**
 * Fold one piece of user feedback into the preferences and return a NEW object
 * (the input is never mutated). Weight actions adjust per-topic boosts; mute
 * adds a hard filter; save bookmarks a card.
 */
export function applyFeedback(
  prefs: TopicPreferences,
  input: FeedbackInput,
): TopicPreferences {
  const now = input.now ?? prefs.updatedAt;
  const next: TopicPreferences = {
    version: prefs.version,
    boosts: { ...prefs.boosts },
    muted: [...prefs.muted],
    saved: [...prefs.saved],
    updatedAt: now,
  };
  const topics = (input.topics ?? [])
    .map(normalizeTopic)
    .filter((t) => t.length >= 3 && !GENERIC.has(t));

  switch (input.action) {
    case "up":
    case "down":
    case "more":
    case "less": {
      const step = STEP[input.action];
      for (const t of topics) {
        const w = clamp((next.boosts[t] ?? 0) + step);
        if (Math.abs(w) < PRUNE_THRESHOLD) delete next.boosts[t];
        else next.boosts[t] = w;
        // A topic pushed positive again is no longer muted.
        if (w > 0 && next.muted.includes(t)) {
          next.muted = next.muted.filter((m) => m !== t);
        }
      }
      break;
    }
    case "mute": {
      for (const t of topics) {
        if (!next.muted.includes(t)) next.muted.push(t);
        delete next.boosts[t]; // a muted topic carries no boost
      }
      break;
    }
    case "unmute": {
      next.muted = next.muted.filter((m) => !topics.includes(m));
      break;
    }
    case "save": {
      if (input.cardId && !next.saved.includes(input.cardId)) {
        next.saved.push(input.cardId);
      }
      break;
    }
    case "unsave": {
      if (input.cardId) next.saved = next.saved.filter((id) => id !== input.cardId);
      break;
    }
  }
  return next;
}

/**
 * Exponentially decay every boost toward zero based on time elapsed since the
 * last update. Mutes and saves are explicit, durable choices and are left
 * untouched. Returns a NEW object with `updatedAt` advanced to `now`.
 */
export function decayPreferences(
  prefs: TopicPreferences,
  opts: { now: number; halfLifeMs?: number },
): TopicPreferences {
  const halfLife = opts.halfLifeMs ?? DEFAULT_HALF_LIFE_MS;
  const elapsed = Math.max(0, opts.now - prefs.updatedAt);
  const factor = halfLife > 0 ? Math.pow(0.5, elapsed / halfLife) : 1;
  const boosts: Record<string, number> = {};
  for (const [t, w] of Object.entries(prefs.boosts)) {
    const decayed = w * factor;
    if (Math.abs(decayed) >= PRUNE_THRESHOLD) boosts[t] = decayed;
  }
  return {
    version: prefs.version,
    boosts,
    muted: [...prefs.muted],
    saved: [...prefs.saved],
    updatedAt: opts.now,
  };
}

/** Is a single topic muted? (normalises first). */
export function isMuted(prefs: TopicPreferences, topic: string): boolean {
  return prefs.muted.includes(normalizeTopic(topic));
}

/** The weight currently assigned to one topic (0 if none). */
export function topicWeight(prefs: TopicPreferences, topic: string): number {
  return prefs.boosts[normalizeTopic(topic)] ?? 0;
}
