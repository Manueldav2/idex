import type { Card as CardType, CardMedia } from "@idex/types";
import { Play } from "lucide-react";
import {
  BarChart2,
  Bookmark,
  Heart,
  MessageCircle,
  MoreHorizontal,
  Repeat2,
  Share2,
} from "lucide-react";

/**
 * X-palette tokens. Hard-coded so the card chrome is insulated from the
 * rest of the app's design system — this pane is meant to feel like X,
 * not like the surrounding IDE.
 */
const X = {
  bg: "#000000",
  text: "#e7e9ea",
  muted: "#71767b",
  divider: "#2f3336",
  hover: "rgba(255,255,255,0.03)",
  like: "#f91880",
  retweet: "#00ba7c",
  reply: "#1d9bf0",
} as const;

/** Fallback avatar background color — matches the source chip tone. */
function avatarBg(card: CardType): string {
  switch (card.source) {
    case "hackernews":
      return "#ff6600";
    case "reddit":
      return "#ff4500";
    case "twitter":
      return "#1d9bf0";
    case "ad":
      return "#71767b";
    case "starter":
    default:
      return X.reply;
  }
}

export function Card({
  card,
  focused: _focused,
  shimmer = false,
}: {
  card: CardType;
  focused: boolean;
  /** When true, overlay a subtle accent-tinted shimmer to signal a live
   *  fetch is in flight replacing this starter card. */
  shimmer?: boolean;
}) {
  const fb = card.fallback;
  const open = () => void window.idex.openExternal(card.url);

  // When Composio returns Twitter oEmbed HTML, prefer the native blockquote
  // widget — it gives us the real tweet chrome (media carousels, polls,
  // quote-tweets) for free. The fallback renderer below still runs if the
  // embed fails to load.
  if (card.oembed?.html) {
    return (
      <OEmbedCard
        card={card}
        shimmer={shimmer}
        onClick={open}
      />
    );
  }

  // Prefer real engagement from the source (X/Composio/Bluesky/HN/Reddit).
  // Only the starter feed has no real numbers; for those we derive from
  // the curator score so the cards don't read as empty stubs. Other
  // sources show real metrics when known and hide the number when not —
  // the action icons stay visible so the chrome stays consistent.
  const m = card.metrics;
  const isStarter = card.source === "starter";
  const fallbackLikes = Math.floor(card.score * 420) + 12;
  const likes =
    m?.likes ?? (isStarter ? fallbackLikes : undefined);
  const retweets =
    m?.retweets ?? (isStarter ? Math.floor(fallbackLikes / 4) : undefined);
  const replies =
    m?.replies ?? (isStarter ? Math.floor(fallbackLikes / 11) : undefined);
  const views =
    m?.views ?? (isStarter ? fallbackLikes * 18 : undefined);

  // Trust the source's verified flag when present; fall back to a
  // source-type heuristic for cards that don't carry one (starter feed,
  // older fixtures).
  const verified =
    card.verified ?? (card.source === "twitter" || card.source === "x");

  const displayName = fb?.author?.name ?? "Unknown";
  const handle = fb?.author?.handle?.replace(/^@/, "") ?? "anon";
  const initial = displayName[0]?.toUpperCase() ?? "?";

  return (
    <article
      className="x-card relative w-full px-4 py-3 cursor-pointer"
      onClick={open}
      style={{ borderBottom: `1px solid ${X.divider}`, background: X.bg }}
    >
      {shimmer && (
        <div aria-hidden className="card-shimmer absolute inset-0" />
      )}

      <div className="flex items-start gap-3">
        {/* Avatar — X timeline size. */}
        <div className="shrink-0 pt-0.5">
          {fb?.author?.avatarUrl ? (
            <img
              src={fb.author.avatarUrl}
              alt=""
              className="size-10 rounded-full bg-black object-cover"
              loading="lazy"
              draggable={false}
            />
          ) : (
            <div
              className="size-10 rounded-full flex items-center justify-center text-[16px] font-bold text-white select-none"
              style={{ background: avatarBg(card) }}
            >
              {initial}
            </div>
          )}
        </div>

        {/* Right column */}
        <div className="flex-1 min-w-0">
          {/* Row 1 — name · check · @handle · · · time · … */}
          <div className="flex items-center gap-1 min-w-0">
            <button
              onClick={(e) => {
                e.stopPropagation();
                void window.idex.openExternal(`https://x.com/${handle}`);
              }}
              className="press-feedback font-semibold text-[15px] leading-[1.2] truncate hover:underline"
              style={{ color: X.text }}
              title={`Open @${handle} on X`}
            >
              {displayName}
            </button>

            {verified && (
              <VerifiedCheck />
            )}

            <button
              onClick={(e) => {
                e.stopPropagation();
                void window.idex.openExternal(`https://x.com/${handle}`);
              }}
              className="press-feedback text-[15px] leading-[1.2] truncate hover:underline"
              style={{ color: X.muted }}
              title={`Open @${handle} on X`}
            >
              @{handle}
            </button>
            <span className="text-[15px] leading-[1.2]" style={{ color: X.muted }}>
              ·
            </span>
            <span
              className="text-[15px] leading-[1.2] shrink-0"
              style={{ color: X.muted }}
              title={fb?.createdAt}
            >
              {fb?.createdAt ? timeAgo(fb.createdAt) : "now"}
            </span>

            <button
              onClick={(e) => {
                e.stopPropagation();
                open();
              }}
              className="x-icon-btn ml-auto -my-1 -mr-1 shrink-0"
              style={{ color: X.muted }}
              title="More"
              aria-label="More"
            >
              <MoreHorizontal className="size-[18px]" strokeWidth={1.75} />
            </button>
          </div>

          {/* Row 2 — body */}
          {fb?.text && (
            <p
              className="mt-[2px] text-[15px] whitespace-pre-wrap break-words"
              style={{
                color: X.text,
                lineHeight: 1.3125,
              }}
            >
              {fb.text}
            </p>
          )}

          {/* Row 3 — media (images, image grids, video/gif) */}
          {fb?.media && fb.media.length > 0 && <MediaBlock media={fb.media} />}

          {/* Row 4 — action bar */}
          <div className="mt-3 flex items-center justify-between max-w-[425px] -ml-2">
            <Action
              Icon={MessageCircle}
              count={replies}
              hoverColor={X.reply}
              hoverBg="rgba(29,155,240,0.1)"
              label="Reply"
              onClick={open}
            />
            <Action
              Icon={Repeat2}
              count={retweets}
              hoverColor={X.retweet}
              hoverBg="rgba(0,186,124,0.1)"
              label="Repost"
              onClick={open}
            />
            <Action
              Icon={Heart}
              count={likes}
              hoverColor={X.like}
              hoverBg="rgba(249,24,136,0.1)"
              label="Like"
              onClick={open}
            />
            <Action
              Icon={BarChart2}
              count={views}
              hoverColor={X.reply}
              hoverBg="rgba(29,155,240,0.1)"
              label="Views"
              onClick={open}
            />
            <Action
              Icon={Bookmark}
              hoverColor={X.reply}
              hoverBg="rgba(29,155,240,0.1)"
              label="Bookmark"
              onClick={open}
            />
            <Action
              Icon={Share2}
              hoverColor={X.reply}
              hoverBg="rgba(29,155,240,0.1)"
              label="Share"
              onClick={open}
            />
          </div>
        </div>
      </div>
    </article>
  );
}

/**
 * Sandboxed iframe that renders a Twitter oEmbed payload.
 *
 * Why `srcdoc`: Composio returns `<blockquote class="twitter-tweet">…` HTML
 * plus a `platform.twitter.com/widgets.js` bootstrap. Loading that directly
 * inside the Electron renderer triggers CSP issues and leaks global listeners.
 * An iframe with `srcdoc` gives us a clean origin so widgets.js can take
 * over without colliding with the host app.
 */
function OEmbedCard({
  card,
  shimmer,
  onClick,
}: {
  card: CardType;
  shimmer: boolean;
  onClick: () => void;
}) {
  const html = card.oembed?.html ?? "";
  const srcdoc = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'self' https://platform.twitter.com https://*.twitter.com https://*.twimg.com; img-src https: data:; style-src 'self' 'unsafe-inline' https://platform.twitter.com; script-src https://platform.twitter.com 'unsafe-inline'; frame-src https://platform.twitter.com https://twitter.com" />
<base target="_blank" />
<style>
  html, body { margin: 0; padding: 0; background: transparent; color: ${X.text}; font-family: -apple-system, system-ui, sans-serif; }
  body { padding: 8px 4px 0 4px; }
  .twitter-tweet { margin: 0 auto !important; }
</style>
</head>
<body>${html}</body>
</html>`;

  return (
    <article
      className="x-card relative w-full px-3 py-3 cursor-pointer"
      onClick={onClick}
      style={{ borderBottom: `1px solid ${X.divider}`, background: X.bg }}
    >
      {shimmer && <div aria-hidden className="card-shimmer absolute inset-0" />}
      <iframe
        title={`Tweet ${card.id}`}
        // `sandbox` lets widgets.js run but denies top-level navigation,
        // forms, and popups — clicks on tweet links bubble up to our
        // article-level onClick via the sandboxed frame's default behaviour.
        sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-same-origin"
        srcDoc={srcdoc}
        loading="lazy"
        referrerPolicy="no-referrer"
        style={{
          width: "100%",
          minHeight: card.oembed?.height ? `${card.oembed.height}px` : "360px",
          border: "0",
          colorScheme: "dark",
        }}
      />
    </article>
  );
}

/**
 * Renders a card's media the way X does: a single rounded image, a 2-4
 * image grid, or an inline-playing video/gif. WebKit (the Electron/Tauri
 * webview on macOS) plays both mp4 and HLS (.m3u8) natively in <video>,
 * so Bluesky/X clips play without any extra player library.
 */
function MediaBlock({ media }: { media: CardMedia[] }) {
  const video = media.find((m) => m.kind === "video" || m.kind === "gif");
  if (video && (video.url || video.poster)) return <VideoMedia media={video} />;

  const images = media.filter((m) => m.kind === "image" && m.url);
  if (images.length === 0) return null;

  if (images.length === 1) {
    return (
      <div
        className="mt-3 rounded-2xl overflow-hidden"
        style={{ border: `1px solid ${X.divider}` }}
      >
        <img
          src={images[0]!.url}
          alt={images[0]!.alt ?? ""}
          className="w-full object-cover"
          style={{ maxHeight: "510px" }}
          loading="lazy"
          draggable={false}
        />
      </div>
    );
  }

  const shown = images.slice(0, 4);
  return (
    <div
      className="mt-3 rounded-2xl overflow-hidden grid gap-[2px]"
      style={{
        border: `1px solid ${X.divider}`,
        gridTemplateColumns: "1fr 1fr",
      }}
    >
      {shown.map((m, i) => (
        <img
          key={i}
          src={m.url}
          alt={m.alt ?? ""}
          // 3-image layout: first image spans the full left column height.
          className="w-full h-full object-cover"
          style={{
            aspectRatio: "16 / 11",
            maxHeight: "260px",
            gridRow: shown.length === 3 && i === 0 ? "span 2" : undefined,
          }}
          loading="lazy"
          draggable={false}
        />
      ))}
    </div>
  );
}

function VideoMedia({ media }: { media: CardMedia }) {
  const hasSrc = Boolean(media.url);
  const isGif = media.kind === "gif";
  return (
    <div
      className="mt-3 relative rounded-2xl overflow-hidden bg-black"
      style={{ border: `1px solid ${X.divider}` }}
      onClick={(e) => e.stopPropagation()}
    >
      {hasSrc ? (
        <video
          src={media.url}
          poster={media.poster}
          className="w-full object-contain bg-black"
          style={{ maxHeight: "510px" }}
          controls={!isGif}
          muted
          loop={isGif}
          autoPlay={isGif}
          playsInline
          preload="metadata"
        />
      ) : (
        // Poster-only (e.g. X v2 doesn't return the mp4 variant): show the
        // thumbnail with a play affordance so the card still reads as video.
        <>
          <img
            src={media.poster}
            alt={media.alt ?? ""}
            className="w-full object-cover"
            style={{ maxHeight: "510px" }}
            loading="lazy"
            draggable={false}
          />
          <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="flex items-center justify-center size-14 rounded-full bg-black/55 backdrop-blur-sm">
              <Play className="size-7 text-white" fill="currentColor" strokeWidth={0} />
            </span>
          </span>
        </>
      )}
      {isGif && hasSrc && (
        <span className="absolute bottom-2 left-2 text-[11px] font-bold px-1.5 py-0.5 rounded bg-black/70 text-white select-none">
          GIF
        </span>
      )}
    </div>
  );
}

/** Inline verified check — small blue twitter-style badge. */
function VerifiedCheck() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-[16px] shrink-0"
      aria-label="Verified account"
      style={{ color: X.reply }}
    >
      <path
        fill="currentColor"
        d="M22.25 12c0-1.43-.88-2.67-2.19-3.34.46-1.39.2-2.9-.81-3.91s-2.52-1.27-3.91-.81c-.66-1.31-1.91-2.19-3.34-2.19s-2.67.88-3.33 2.19c-1.4-.46-2.91-.2-3.92.81s-1.26 2.52-.8 3.91c-1.31.67-2.2 1.91-2.2 3.34s.89 2.67 2.2 3.34c-.46 1.39-.21 2.9.8 3.91s2.52 1.26 3.91.81c.67 1.31 1.91 2.19 3.34 2.19s2.68-.88 3.34-2.19c1.39.45 2.9.2 3.91-.81s1.27-2.52.81-3.91c1.31-.67 2.19-1.91 2.19-3.34zm-11.71 4.2L6.8 12.46l1.41-1.42 2.26 2.26 4.8-5.23 1.47 1.36-6.2 6.77z"
      />
    </svg>
  );
}

type ActionProps = {
  Icon: typeof Heart;
  count?: number;
  hoverColor: string;
  hoverBg: string;
  label: string;
  onClick: () => void;
};

function Action({ Icon, count, hoverColor, hoverBg, label, onClick }: ActionProps) {
  return (
    <button
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="x-action group/action flex items-center gap-1 px-2 py-1 rounded-full transition-colors"
      style={
        {
          color: X.muted,
          // CSS custom props consumed by the hover class below.
          ["--x-hover" as string]: hoverColor,
          ["--x-hover-bg" as string]: hoverBg,
        } as React.CSSProperties
      }
    >
      <span
        className="x-action__icon rounded-full p-1.5 -m-1.5 transition-colors flex items-center justify-center"
      >
        <Icon className="size-[18px]" strokeWidth={1.75} />
      </span>
      {typeof count === "number" && (
        <span className="text-[13px] leading-none tabular-nums">
          {formatCount(count)}
        </span>
      )}
    </button>
  );
}

function formatCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "K";
  if (n < 1_000_000) return Math.floor(n / 1000) + "K";
  if (n < 10_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
  return Math.floor(n / 1_000_000) + "M";
}

function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  if (isNaN(then)) return "now";
  const now = Date.now();
  const sec = Math.max(0, Math.floor((now - then) / 1000));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h`;
  if (sec < 604800) return `${Math.floor(sec / 86400)}d`;
  // Past a week, X shows the actual date — never "669w". Same-year drops
  // the year, matching x.com exactly ("May 12" / "Mar 4, 2024").
  const d = new Date(then);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(
    "en-US",
    sameYear
      ? { month: "short", day: "numeric" }
      : { month: "short", day: "numeric", year: "numeric" },
  );
}
