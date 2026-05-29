import type { Card, CardMedia } from "@idex/types";

/**
 * Bluesky's public search endpoint — no auth, good dev content volume,
 * returns real posts with authors + engagement counts. This is the
 * closest thing to real X without a paid X API key: same dev voices
 * (simonw, dhh, swyx…), real avatars, real images AND video.
 * Docs: https://docs.bsky.app/docs/api/app-bsky-feed-search-posts
 */
interface BskyAuthor {
  did: string;
  handle: string;
  displayName?: string;
  avatar?: string;
}

interface BskyEmbedImage {
  thumb?: string;
  fullsize?: string;
  alt?: string;
}

interface BskyEmbedExternal {
  uri?: string;
  title?: string;
  description?: string;
  thumb?: string;
}

/**
 * Bluesky embed `#view` shapes returned by searchPosts. One post carries
 * exactly one of: images, a video (HLS playlist + thumbnail), an external
 * link card (with a thumbnail), or a recordWithMedia wrapper whose real
 * media lives under `.media`.
 */
interface BskyEmbed {
  $type?: string;
  images?: BskyEmbedImage[];
  // app.bsky.embed.video#view
  playlist?: string;
  thumbnail?: string;
  alt?: string;
  // app.bsky.embed.external#view
  external?: BskyEmbedExternal;
  // app.bsky.embed.recordWithMedia#view
  media?: BskyEmbed;
}

interface BskyPostRecord {
  text?: string;
  createdAt?: string;
}

interface BskyPost {
  uri: string;
  cid: string;
  author: BskyAuthor;
  record: BskyPostRecord;
  indexedAt: string;
  likeCount?: number;
  repostCount?: number;
  replyCount?: number;
  embed?: BskyEmbed;
}

/**
 * Pull every renderable piece of media out of a Bluesky embed: images
 * (multi), video (HLS .m3u8 — WebKit plays it natively), and link-card
 * thumbnails as a last resort so link posts still carry a visual.
 */
function extractBskyMedia(embed: BskyEmbed | undefined): CardMedia[] {
  if (!embed) return [];
  // recordWithMedia#view nests the actual media under `.media`.
  const e = embed.media ?? embed;
  const out: CardMedia[] = [];

  if (Array.isArray(e.images)) {
    for (const img of e.images) {
      const url = img.fullsize ?? img.thumb;
      if (url) out.push({ kind: "image", url, alt: img.alt });
    }
  }
  if (e.playlist) {
    out.push({ kind: "video", url: e.playlist, poster: e.thumbnail, alt: e.alt });
  }
  // Only fall back to a link-card thumbnail when there's no first-class media.
  if (out.length === 0 && e.external?.thumb) {
    out.push({ kind: "image", url: e.external.thumb, alt: e.external.title });
  }
  return out;
}

interface BskySearchResp {
  posts: BskyPost[];
  cursor?: string;
}

// The correct no-auth public endpoint is api.bsky.app (not the
// public.api. subdomain, which returns 403 from most geos).
const BASE = "https://api.bsky.app/xrpc/app.bsky.feed.searchPosts";

export async function searchBluesky(query: string, count = 10): Promise<Card[]> {
  if (!query.trim()) return [];
  const url = `${BASE}?q=${encodeURIComponent(query)}&limit=${count}&sort=top`;
  try {
    const res = await fetch(url, {
      method: "GET",
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as BskySearchResp;
    return body.posts.map((p) => bskyToCard(p, query));
  } catch {
    return [];
  }
}

function bskyToCard(p: BskyPost, query: string): Card {
  const likes = p.likeCount ?? 0;
  const media = extractBskyMedia(p.embed);
  // Real social posts with media are the whole point of the X feel — give
  // them a head start so they rank above text-only surrogates downstream.
  const mediaBoost = media.some((m) => m.kind === "video")
    ? 0.18
    : media.length > 0
      ? 0.1
      : 0;
  const score = Math.min(1, 0.35 + likes / 220 + mediaBoost);
  // Build the web URL: bsky.app/profile/<handle>/post/<rkey>
  const rkey = p.uri.split("/").pop() ?? "";
  const webUrl = `https://bsky.app/profile/${p.author.handle}/post/${rkey}`;
  return {
    id: `bsky-${p.cid}`,
    // Render as twitter-style — bluesky is the closest thing to real twitter UX.
    source: "twitter",
    url: webUrl,
    oembed: null,
    fallback: {
      text: p.record.text ?? "",
      media,
      author: {
        name: p.author.displayName ?? p.author.handle,
        handle: p.author.handle,
        avatarUrl: p.author.avatar,
      },
      createdAt: p.record.createdAt ?? p.indexedAt,
    },
    relevanceReason: `Bluesky discussion on "${query}"`,
    score,
    fetchedAt: Date.now(),
    metrics: {
      likes: p.likeCount,
      retweets: p.repostCount,
      replies: p.replyCount,
      // Bluesky doesn't expose impressions/views.
    },
  };
}
