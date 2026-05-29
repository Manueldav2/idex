import type { Card } from "@idex/types";

interface HNHit {
  objectID: string;
  title: string | null;
  url: string | null;
  author: string;
  created_at: string;
  points: number | null;
  num_comments: number | null;
  story_text: string | null;
  _tags?: string[];
}

interface HNResponse {
  hits: HNHit[];
  nbHits: number;
}

const BASE = "https://hn.algolia.com/api/v1/search";

/**
 * Search Hacker News via Algolia. Public, no auth, no rate-limit worth
 * worrying about. Good default feed source while the real X integration
 * is wired up.
 */
export async function searchHackerNews(query: string, count = 8): Promise<Card[]> {
  if (!query.trim()) return [];
  // Recency cutoff — only stories from the last ~18 months. Without this,
  // Algolia's relevance sort happily returns 10-year-old threads, which is
  // what produced the "669w" (≈13y) cards. The feed is meant to feel like
  // a live timeline, not an archive.
  const cutoff = Math.floor(Date.now() / 1000) - 60 * 60 * 24 * 30 * 18;
  const url =
    `${BASE}?query=${encodeURIComponent(query)}` +
    `&tags=story&hitsPerPage=${count}` +
    `&numericFilters=${encodeURIComponent(`created_at_i>${cutoff}`)}`;
  try {
    const res = await fetch(url, { method: "GET", signal: AbortSignal.timeout(4000) });
    if (!res.ok) return [];
    const body = (await res.json()) as HNResponse;
    return body.hits
      .filter((h) => h.title)
      .map((h) => hnToCard(h, query));
  } catch {
    // Timeout or network error: return empty so the starter feed takes over.
    return [];
  }
}

/**
 * Build the avatar URL for a HN poster. Asks unavatar.io to try GitHub
 * first (most dev usernames carry between HN and GitHub) with a
 * DiceBear identicon fallback so the spot is never empty.
 */
function avatarUrlFor(author: string): string {
  const identicon = `https://api.dicebear.com/9.x/identicon/svg?seed=${encodeURIComponent(author)}&backgroundColor=2f3336,3D7BFF,5EEAD4`;
  return `https://unavatar.io/github/${encodeURIComponent(author)}?fallback=${encodeURIComponent(identicon)}`;
}

function hnToCard(h: HNHit, query: string): Card {
  const maxPoints = 500;
  const score = Math.min(1, 0.35 + (h.points ?? 0) / maxPoints);
  const link = h.url ?? `https://news.ycombinator.com/item?id=${h.objectID}`;
  return {
    id: `hn-${h.objectID}`,
    source: "hackernews",
    url: link,
    oembed: null,
    fallback: {
      text: h.title ?? "",
      media: [],
      author: {
        name: h.author,
        // X-style handle (just username). HN points/comments used to
        // render here but broke the "identical to X" feel; rank is
        // still driven by `score` below.
        handle: h.author,
        // unavatar.io tries GitHub first (most HN posters share their
        // GitHub username) so a real face shows up when it can. When the
        // handle has no GitHub profile, unavatar serves the URL-encoded
        // DiceBear identicon — same seed → same fallback across renders,
        // neutral palette so HN cards read like X handles rather than
        // "orange = HN" branding.
        avatarUrl: avatarUrlFor(h.author),
      },
      createdAt: h.created_at,
    },
    relevanceReason: `Hacker News match for "${query}"`,
    score,
    fetchedAt: Date.now(),
    metrics: {
      // HN's "points" map naturally to likes; comments to replies. Reposts
      // and views don't exist on HN — left undefined so the renderer hides
      // their numbers but keeps the icons for visual parity with X cards.
      likes: h.points ?? undefined,
      replies: h.num_comments ?? undefined,
    },
  };
}
