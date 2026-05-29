import React from "react";

/**
 * Dependency-free markdown renderer for chat messages. Covers what agents
 * actually emit — headings, bold/italic, inline code, fenced code blocks,
 * bullet/numbered lists, blockquotes, links — so the transcript shows
 * formatted text instead of raw ** / *** / ` markup.
 *
 * Kept dep-free on purpose: adding react-markdown would change the lockfile
 * and re-trigger Vite's cold-boot dep optimization (which caused the black
 * screen earlier). This covers the common cases without that risk.
 */

let _k = 0;
const key = () => `md-${_k++}`;

/** Inline: `code`, **bold**, ***bold italic***, *italic*, _italic_, links. */
function renderInline(text: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  // Split out inline code first so emphasis inside code isn't parsed.
  const codeParts = text.split(/(`[^`]+`)/g);
  for (const part of codeParts) {
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      out.push(
        <code
          key={key()}
          className="rounded bg-ink-2/70 px-1 py-0.5 font-mono text-[0.85em]"
        >
          {part.slice(1, -1)}
        </code>,
      );
      continue;
    }
    out.push(...renderEmphasis(part));
  }
  return out;
}

const INLINE_RE =
  /\[([^\]]+)\]\(([^)\s]+)\)|\*\*\*([^*]+)\*\*\*|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*?)\*|_([^_\s][^_]*?)_|(https?:\/\/[^\s)]+)/g;

function renderEmphasis(text: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  INLINE_RE.lastIndex = 0;
  while ((m = INLINE_RE.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const [, linkText, linkUrl, bi, bold, boldU, ital, italU, bareUrl] = m;
    if (linkText && linkUrl) {
      out.push(<Link key={key()} url={linkUrl}>{linkText}</Link>);
    } else if (bi) {
      out.push(<strong key={key()}><em>{bi}</em></strong>);
    } else if (bold || boldU) {
      out.push(<strong key={key()}>{bold || boldU}</strong>);
    } else if (ital || italU) {
      out.push(<em key={key()}>{ital || italU}</em>);
    } else if (bareUrl) {
      out.push(<Link key={key()} url={bareUrl}>{bareUrl}</Link>);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function Link({ url, children }: { url: string; children: React.ReactNode }) {
  return (
    <a
      href={url}
      onClick={(e) => {
        e.preventDefault();
        void window.idex?.openExternal(url);
      }}
      className="text-accent hover:underline"
    >
      {children}
    </a>
  );
}

export function Markdown({ text }: { text: string }) {
  if (!text) return null;
  const blocks: React.ReactNode[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fence = line.match(/^\s*```(\w*)\s*$/);
    if (fence) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        code.push(lines[i]);
        i++;
      }
      i++; // closing fence
      blocks.push(
        <pre
          key={key()}
          className="my-2 overflow-auto rounded-lg border border-line bg-ink-2/60 px-3 py-2 font-mono text-[12.5px] leading-snug"
        >
          {code.join("\n")}
        </pre>,
      );
      continue;
    }

    // Heading
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const sizes = ["text-[19px]", "text-[17px]", "text-[15px]", "text-[14px]", "text-[14px]", "text-[14px]"];
      blocks.push(
        <div key={key()} className={`mt-3 mb-1 font-bold ${sizes[level - 1]}`}>
          {renderInline(heading[2])}
        </div>,
      );
      i++;
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push(<hr key={key()} className="my-3 border-line" />);
      i++;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      blocks.push(
        <blockquote key={key()} className="my-2 border-l-2 border-line pl-3 text-text-secondary">
          {renderInline(quote.join("\n"))}
        </blockquote>,
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ""));
        i++;
      }
      blocks.push(
        <ul key={key()} className="my-1.5 list-disc space-y-0.5 pl-5">
          {items.map((it) => (
            <li key={key()}>{renderInline(it)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      blocks.push(
        <ol key={key()} className="my-1.5 list-decimal space-y-0.5 pl-5">
          {items.map((it) => (
            <li key={key()}>{renderInline(it)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Blank line
    if (line.trim() === "") {
      i++;
      continue;
    }

    // Paragraph — gather consecutive non-blank, non-special lines.
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^\s*```/.test(lines[i]) &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={key()} className="my-1 leading-relaxed">
        {renderInline(para.join("\n"))}
      </p>,
    );
  }

  return <div className="break-words">{blocks}</div>;
}
