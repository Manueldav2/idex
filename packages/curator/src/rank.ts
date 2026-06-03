/**
 * Preference-aware ranking layer for the curator.
 *
 * The curator's base pipeline scores cards 0..1 using relevance, recency, and
 * source quality (`curator.ts`). What it cannot know is what *this user* finds
 * interesting after spending time with the feed. That signal lives in their
 * `TopicPreferences` (built up by `preferences.ts` from thumbs-up / mute /
 * "more like this" reactions). This module applies those preferences to turn a
 * generic relevance ranking into a personalised one.
 *
 * The process is three steps, applied to each fresh card batch:
 *
 *   1. **Mute gate** — any card that mentions a topic the user hard-muted is
 *      dropped entirely, before scoring, so muted topics never surface even if
 *      they score highly on general relevance. `isMuted` normalises topics so
 *      the check is consistent with how mutes were recorded.
 *
 *   2. **Preference weight** — for each surviving card, `preferenceWeight`
 *      sums the user's per-topic boosts over the card's topic set and clamps
 *      the result to `[-MAX_WEIGHT, MAX_WEIGHT]`. This keeps one heavily-boosted
 *      topic from dominating; it can nudge, not hijack.
 *
 *   3. **Score merge + sort** — the preference weight is added to the card's
 *      existing `score` and the result is clamped to `[0, 1]` (the UI assumes
 *      scores live in that range). Cards are then sorted descending by the
 *      adjusted score. The sort is stable (V8 ≥ 70 / Node ≥ 11): cards with
 *      equal adjusted scores preserve their original order, which is useful when
 *      the batch arrives pre-sorted by recency or a base relevance pass.
 *
 * Design principles carried over from `preferences.ts`:
 *   - **Pure, no I/O.** No `Date.now()`, no file reads, no async. Safe to call
 *     in any environment including tests and server-side rendering.
 *   - **Non-mutating.** Both `cards` and `prefs` inputs are left untouched.
 *     Every card object in the returned array is a new spread copy.
 *   - **Cards with no matching topics are unchanged in relative order.**
 *     `preferenceWeight` returns `0` for them; the stable sort preserves their
 *     relative position among other zero-weight cards.
 */
import type { Card } from "@idex/types";

import {
  cardTopics,
  topicWeight,
  isMuted,
  MAX_WEIGHT,
  type TopicPreferences,
} from "./preferences.js";

/**
 * Options accepted by `applyPreferences`. All fields are optional so callers
 * can pass only what they need; new options can be added here without breaking
 * existing call sites.
 */
export interface ApplyPreferencesOpts {
  /** Hard limit on returned cards. Applied after ranking; defaults to all. */
  limit?: number;
}

/**
 * Compute the personalisation weight for a single card against the user's
 * current preferences.
 *
 * Iterates over the card's topic tokens (as returned by `cardTopics` — already
 * normalised and de-duped) and sums each topic's weight from `prefs.boosts`.
 * Topics with no recorded preference contribute 0. The raw sum is clamped to
 * `[-MAX_WEIGHT, MAX_WEIGHT]` so that a card matching many boosted topics
 * cannot accumulate an outsized advantage over base relevance.
 *
 * @param card  A curator card whose topics will be matched against `prefs`.
 * @param prefs The user's current `TopicPreferences`.
 * @returns     A number in `[-MAX_WEIGHT, MAX_WEIGHT]`. Returns `0` when the
 *              user has no preferences or none of the card's topics are
 *              weighted.
 */
export function preferenceWeight(
  card: Card,
  prefs: TopicPreferences,
): number {
  const topics = cardTopics(card);
  let sum = 0;
  for (const topic of topics) {
    sum += topicWeight(prefs, topic);
  }
  return Math.max(-MAX_WEIGHT, Math.min(MAX_WEIGHT, sum));
}

/**
 * Apply user preferences to a batch of cards and return a personalised,
 * re-ranked copy of the list.
 *
 * The input array and its card objects are never mutated. Every card in the
 * returned array is a new object (shallow spread with an updated `score`).
 *
 * **Mute gate**: cards whose topic set intersects `prefs.muted` are silently
 * dropped. A card is muted if *any* of its topics is muted — partial overlap
 * is enough. The check uses `isMuted` (which normalises) so it stays in sync
 * with how mutes were recorded.
 *
 * **Score adjustment**: `preferenceWeight(card, prefs)` is added to the
 * card's `score`. The result is clamped to `[0, 1]` so the UI's invariant
 * that scores are a unit fraction always holds. Cards with no matching topics
 * receive 0 weight and keep their original score.
 *
 * **Stable sort**: cards are sorted by adjusted score, highest first. Cards
 * with equal scores preserve their original relative order. Cards with no
 * matching topics are therefore unchanged relative to each other.
 *
 * @param cards Raw cards from the curator. Not mutated.
 * @param prefs The user's current `TopicPreferences`.
 * @param opts  Optional tuning — e.g., `limit` to cap the returned count.
 * @returns     A new array, sorted by personalised score descending.
 */
export function applyPreferences(
  cards: Card[],
  prefs: TopicPreferences,
  opts: ApplyPreferencesOpts = {},
): Card[] {
  // Step 1: mute gate — filter before scoring to avoid wasted work.
  const unmuted = cards.filter((card) => {
    const topics = cardTopics(card);
    return !topics.some((t) => isMuted(prefs, t));
  });

  // Step 2: score adjustment — new card objects, clamped to [0, 1].
  const adjusted = unmuted.map((card) => {
    const pw = preferenceWeight(card, prefs);
    const score = Math.max(0, Math.min(1, card.score + pw));
    return { ...card, score };
  });

  // Step 3: stable descending sort. V8's Array.prototype.sort is stable
  // (ECMAScript 2019+), so ties preserve insertion order from Step 2.
  adjusted.sort((a, b) => b.score - a.score);

  return opts.limit !== undefined ? adjusted.slice(0, opts.limit) : adjusted;
}
