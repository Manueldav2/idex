import type { Card, CardMedia } from "@idex/types";

interface RedditVideo {
  fallback_url?: string;
  hls_url?: string;
}

interface RedditChild {
  data: {
    id: string;
    title: string;
    author: string;
    subreddit: string;
    permalink: string;
    url_overridden_by_dest?: string;
    selftext: string;
    score: number;
    num_comments: number;
    created_utc: number;
    thumbnail?: string;
    is_video?: boolean;
    media?: { reddit_video?: RedditVideo };
    secure_media?: { reddit_video?: RedditVideo };
    preview?: {
      images?: Array<{ source?: { url?: string } }>;
      reddit_video_preview?: RedditVideo;
    };
  };
}

/** Decode Reddit's HTML-escaped media URLs. */
function unesc(url?: string): string | undefined {
  return url?.replace(/&amp;/g, "&");
}

/**
 * Reddit posts carry real media too — hosted video, gifs (served as mp4),
 * and images. Pull whatever's there so the feed isn't all text.
 */
function extractRedditMedia(d: RedditChild["data"]): CardMedia[] {
  const poster = unesc(d.preview?.images?.[0]?.source?.url);

  // Hosted reddit video — prefer HLS (has audio, WebKit-native) over the
  // video-only fallback mp4.
  const rv = d.media?.reddit_video ?? d.secure_media?.reddit_video;
  const videoUrl = unesc(rv?.hls_url) ?? unesc(rv?.fallback_url);
  if (videoUrl) return [{ kind: "video", url: videoUrl, poster }];

  // Animated gif — Reddit serves these as a silent mp4 preview.
  const gif = unesc(d.preview?.reddit_video_preview?.fallback_url);
  if (gif) return [{ kind: "gif", url: gif, poster }];

  // Direct image link.
  const dest = d.url_overridden_by_dest;
  if (dest && /\.(jpe?g|png|webp|gif)(\?|$)/i.test(dest)) {
    return [{ kind: "image", url: dest }];
  }

  // Preview image as a last resort.
  if (poster) return [{ kind: "image", url: poster }];
  return [];
}

interface RedditResp {
  data: { children: RedditChild[] };
}

/**
 * Search Reddit's programming-adjacent subs via the public JSON API.
 * No auth. Results aren't sorted for dev-relevance so we bias toward
 * /r/programming, /r/webdev, /r/MachineLearning.
 */
const SUBREDDITS = ["programming", "webdev", "MachineLearning", "reactjs", "javascript"];

export async function searchReddit(query: string, count = 6): Promise<Card[]> {
  if (!query.trim()) return [];
  const sub = SUBREDDITS.join("+");
  const url =
    `https://www.reddit.com/r/${sub}/search.json` +
    `?q=${encodeURIComponent(query)}&sort=relevance&limit=${count}&restrict_sr=1`;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "IDEX/0.1 (contextual feed)" },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as RedditResp;
    return body.data.children.map((c) => redditToCard(c.data, query));
  } catch {
    return [];
  }
}

/**
 * Build the avatar URL for a Reddit poster. Asks unavatar.io to try
 * GitHub first (dev usernames travel between Reddit and GitHub) with a
 * DiceBear identicon fallback when there's no GitHub profile.
 */
function avatarUrlFor(author: string): string {
  const identicon = `https://api.dicebear.com/9.x/identicon/svg?seed=${encodeURIComponent(author)}&backgroundColor=2f3336,3D7BFF,A78BFA`;
  return `https://unavatar.io/github/${encodeURIComponent(author)}?fallback=${encodeURIComponent(identicon)}`;
}

function redditToCard(d: RedditChild["data"], query: string): Card {
  return {
    id: `rd-${d.id}`,
    source: "reddit",
    url: `https://www.reddit.com${d.permalink}`,
    oembed: null,
    fallback: {
      text: d.title,
      media: extractRedditMedia(d),
      author: {
        name: d.author,
        // X-style handle (just username). Subreddit + score used to
        // render here but broke the "identical to X" feel; rank is
        // still driven by `score` below.
        handle: d.author,
        // unavatar.io tries GitHub first — many Reddit r/programming
        // posters share their GitHub username, so a real face shows up
        // when it can. When the handle has no GitHub profile, unavatar
        // serves the URL-encoded DiceBear identicon — neutral palette so
        // Reddit cards read like X handles, not "orange = Reddit".
        avatarUrl: avatarUrlFor(d.author),
      },
      createdAt: new Date(d.created_utc * 1000).toISOString(),
    },
    relevanceReason: `Reddit r/${d.subreddit} on "${query}"`,
    score: Math.min(1, 0.3 + d.score / 1000),
    fetchedAt: Date.now(),
    metrics: {
      // Reddit upvote score maps to likes; num_comments to replies. No
      // retweet or impression equivalent — left undefined so the action
      // bar hides the number but keeps the icon.
      likes: d.score,
      replies: d.num_comments,
    },
  };
}
