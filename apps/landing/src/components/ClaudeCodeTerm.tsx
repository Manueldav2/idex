import { useEffect, useRef, useState } from "react";

/**
 * Claude Code TUI demo for landing — rendered as styled JSX/CSS with the
 * mascot drawn from the LITERAL quarter-block Unicode characters Claude
 * Code v2.1.113 prints. Earlier iterations used either xterm.js (broke
 * at non-default cell widths) or an SVG smiley (looked generic). This
 * version renders the chars in JetBrains Mono Nerd Font with strict
 * letter-spacing and line-height so the quarter-blocks stack into the
 * intended face — same byte stream as the real CLI, just laid out by
 * the browser instead of a canvas.
 *
 * The whole panel is sized in container queries so it reads right at
 * cockpit-half-width AND full-page width.
 */
interface Props {
  greeting?: string;
  email?: string;
  cwd?: string;
  animate?: boolean;
  progress?: number;
  /**
   * Which prompt/response to play. Two demos on the landing each use
   * a different topic so the two scroll-through components don't
   * repeat content:
   *   - "agent"   → "what's the best way to build an agent?"
   *   - "hermes"  → "is the hermes agent model open source?"
   * Default keeps the original cold-email script for any other caller.
   */
  variant?: "cold-email" | "agent" | "hermes";
}

const ORANGE = "#d97757";
const ORANGE_BRIGHT = "#e8956e";
const TEXT = "#eef0f3";
const DIM = "#9a7b65";
const GREY = "#9ca3af";
const TEAL = "#5eead4";
const AMBER = "#fbbf24";
const BG = "#0a0a0a";
// Diff row backgrounds — full-width tints lifted from the real
// Claude Code Edit-tool render. Red = removed line, blue = added.
const DIFF_RED_BG = "#3a1313";
const DIFF_BLUE_BG = "#0f1a3a";
const DIFF_RED_FG = "#f5b8b8";
const DIFF_BLUE_FG = "#b8c4f5";
const LINE_NO = "#6b6258";

const PROMPTS: Record<NonNullable<Props["variant"]>, string> = {
  "cold-email":
    "fix my cold-email deliverability — emails are going to spam",
  agent: "what's the best way to build an agent in 2026?",
  hermes: "is the hermes agent model open source?",
};

interface ResponseLine {
  delay: number;
  jsx: React.ReactNode;
}

const COLD_EMAIL_RESPONSE: ResponseLine[] = [
  {
    delay: 600,
    jsx: (
      <div style={{ color: TEXT }}>
        I'll diagnose this in three passes — DNS, content, sending reputation.
      </div>
    ),
  },
  { delay: 350, jsx: <div style={{ height: 6 }} /> },
  {
    delay: 60,
    jsx: (
      <div>
        <span style={{ color: TEAL }}>●</span>{" "}
        <span style={{ color: "#fff", fontWeight: 500 }}>Bash</span>
        <span style={{ color: GREY }}>(dig +short txt mailgun._domainkey…)</span>
      </div>
    ),
  },
  {
    delay: 220,
    jsx: (
      <div style={{ color: DIM, paddingLeft: 18 }}>
        ⎿ k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUA…
      </div>
    ),
  },
  { delay: 280, jsx: <div style={{ height: 6 }} /> },
  {
    delay: 60,
    jsx: (
      <div>
        <span style={{ color: TEAL }}>●</span>{" "}
        <span style={{ color: "#fff", fontWeight: 500 }}>Read</span>
        <span style={{ color: GREY }}>(spf-checker.ts, dmarc-policy.ts)</span>
      </div>
    ),
  },
  {
    delay: 220,
    jsx: (
      <div style={{ color: DIM, paddingLeft: 18 }}>
        ⎿ Read 142 lines · 2 records flagged
      </div>
    ),
  },
  { delay: 350, jsx: <div style={{ height: 6 }} /> },
  { delay: 60, jsx: <div style={{ color: TEXT }}>Found 3 issues:</div> },
  {
    delay: 200,
    jsx: (
      <div style={{ paddingLeft: 6 }}>
        <span style={{ color: AMBER }}>●</span>{" "}
        <span style={{ color: TEXT }}>SPF includes too many lookups</span>{" "}
        <span style={{ color: DIM }}>(12 of 10)</span>
      </div>
    ),
  },
  {
    delay: 200,
    jsx: (
      <div style={{ paddingLeft: 6 }}>
        <span style={{ color: AMBER }}>●</span>{" "}
        <span style={{ color: TEXT }}>DKIM key is 1024-bit</span>{" "}
        <span style={{ color: DIM }}>(should be 2048)</span>
      </div>
    ),
  },
  {
    delay: 200,
    jsx: (
      <div style={{ paddingLeft: 6 }}>
        <span style={{ color: AMBER }}>●</span>{" "}
        <span style={{ color: TEXT }}>DMARC is</span>{" "}
        <span style={{ color: "#fff" }}>p=none</span>{" "}
        <span style={{ color: DIM }}>(recommend p=quarantine)</span>
      </div>
    ),
  },
  { delay: 350, jsx: <div style={{ height: 6 }} /> },
  // Edit tool with the actual unified-diff render Claude Code uses —
  // line numbers + colored row tints. Adds visual heft to the response.
  {
    delay: 60,
    jsx: (
      <div>
        <span style={{ color: TEAL }}>●</span>{" "}
        <span style={{ color: "#fff", fontWeight: 500 }}>Edit</span>
        <span style={{ color: GREY }}>(dns/spf.zone)</span>
      </div>
    ),
  },
  { delay: 80, jsx: <DiffBlock /> },
  { delay: 220, jsx: <div style={{ color: DIM, paddingLeft: 18 }}>⎿ 2 lines changed · 0 broken</div> },
  { delay: 400, jsx: <div style={{ height: 8 }} /> },
  {
    delay: 60,
    jsx: (
      <div style={{ color: TEXT }}>
        Done. SPF now uses a single include (under 10 lookups), DMARC is on{" "}
        <span style={{ color: "#fff", fontWeight: 500 }}>p=quarantine</span>,
        and DKIM is on a 2048-bit key. Test with{" "}
        <span style={{ color: GREY, fontStyle: "italic" }}>mail-tester.com</span>{" "}
        — inbox rate should jump from spam.
      </div>
    ),
  },
];

const AGENT_RESPONSE: ResponseLine[] = [
  {
    delay: 600,
    jsx: (
      <div style={{ color: TEXT }}>
        No single "best" — but the pattern that actually scales in 2026 is
        boring: tool-first, two-agent loop, strict schemas. Let me show you.
      </div>
    ),
  },
  { delay: 350, jsx: <div style={{ height: 6 }} /> },
  {
    delay: 60,
    jsx: (
      <div>
        <span style={{ color: TEAL }}>●</span>{" "}
        <span style={{ color: "#fff", fontWeight: 500 }}>Bash</span>
        <span style={{ color: GREY }}>(ls node_modules | grep -E 'langchain|crewai|autogen|mastra')</span>
      </div>
    ),
  },
  {
    delay: 220,
    jsx: (
      <div style={{ color: DIM, paddingLeft: 18 }}>
        ⎿ langchain, autogen-core, mastra
      </div>
    ),
  },
  { delay: 280, jsx: <div style={{ height: 6 }} /> },
  {
    delay: 60,
    jsx: (
      <div>
        <span style={{ color: TEAL }}>●</span>{" "}
        <span style={{ color: "#fff", fontWeight: 500 }}>Read</span>
        <span style={{ color: GREY }}>(src/agent/index.ts, src/agent/tools.ts)</span>
      </div>
    ),
  },
  {
    delay: 220,
    jsx: (
      <div style={{ color: DIM, paddingLeft: 18 }}>
        ⎿ Read 187 lines · 4 tools defined
      </div>
    ),
  },
  { delay: 350, jsx: <div style={{ height: 6 }} /> },
  { delay: 60, jsx: <div style={{ color: TEXT }}>The pattern that ships:</div> },
  {
    delay: 200,
    jsx: (
      <div style={{ paddingLeft: 6 }}>
        <span style={{ color: AMBER }}>●</span>{" "}
        <span style={{ color: TEXT }}>Tool-first.</span>{" "}
        <span style={{ color: DIM }}>
          Define tools with strict Zod schemas. The agent is a dumb router.
        </span>
      </div>
    ),
  },
  {
    delay: 200,
    jsx: (
      <div style={{ paddingLeft: 6 }}>
        <span style={{ color: AMBER }}>●</span>{" "}
        <span style={{ color: TEXT }}>Two-agent loop.</span>{" "}
        <span style={{ color: DIM }}>
          One plans, one executes. Handoff contract = JSON.
        </span>
      </div>
    ),
  },
  {
    delay: 200,
    jsx: (
      <div style={{ paddingLeft: 6 }}>
        <span style={{ color: AMBER }}>●</span>{" "}
        <span style={{ color: TEXT }}>Memory is a tool.</span>{" "}
        <span style={{ color: DIM }}>
          Expose <code>recall(query)</code>; never bolt on vector DB.
        </span>
      </div>
    ),
  },
  { delay: 350, jsx: <div style={{ height: 6 }} /> },
  {
    delay: 60,
    jsx: (
      <div>
        <span style={{ color: TEAL }}>●</span>{" "}
        <span style={{ color: "#fff", fontWeight: 500 }}>Write</span>
        <span style={{ color: GREY }}>(src/agent/loop.ts)</span>
      </div>
    ),
  },
  { delay: 80, jsx: <CodeBlock variant="agent" /> },
  { delay: 220, jsx: <div style={{ color: DIM, paddingLeft: 18 }}>⎿ 28 lines written · planner + executor + handoff</div> },
  { delay: 400, jsx: <div style={{ height: 8 }} /> },
  {
    delay: 60,
    jsx: (
      <div style={{ color: TEXT }}>
        This pattern wins because every step is replayable. Tool call → JSON →
        tool call. You can debug a 40-step run by reading the trace.
      </div>
    ),
  },
];

const HERMES_RESPONSE: ResponseLine[] = [
  {
    delay: 600,
    jsx: (
      <div style={{ color: TEXT }}>
        Yes — Nous Research's Hermes series is fully open weights, Apache 2.0.
        Latest is Hermes 4, top tool-use benchmarks among open models.
      </div>
    ),
  },
  { delay: 350, jsx: <div style={{ height: 6 }} /> },
  {
    delay: 60,
    jsx: (
      <div>
        <span style={{ color: TEAL }}>●</span>{" "}
        <span style={{ color: "#fff", fontWeight: 500 }}>Bash</span>
        <span style={{ color: GREY }}>(curl -s huggingface.co/api/models?author=NousResearch | jq '.[].modelId')</span>
      </div>
    ),
  },
  {
    delay: 220,
    jsx: (
      <div style={{ color: DIM, paddingLeft: 18 }}>
        ⎿ Hermes-4-70B, Hermes-4-8B, Hermes-3-405B, Hermes-3-70B, Hermes-3-8B…
      </div>
    ),
  },
  { delay: 350, jsx: <div style={{ height: 6 }} /> },
  { delay: 60, jsx: <div style={{ color: TEXT }}>Quick rundown:</div> },
  {
    delay: 200,
    jsx: (
      <div style={{ paddingLeft: 6 }}>
        <span style={{ color: AMBER }}>●</span>{" "}
        <span style={{ color: TEXT }}>Hermes 4</span>{" "}
        <span style={{ color: DIM }}>
          (70B, Apache 2.0, Nov 2025) — flagship, tool-use SOTA among open.
        </span>
      </div>
    ),
  },
  {
    delay: 200,
    jsx: (
      <div style={{ paddingLeft: 6 }}>
        <span style={{ color: AMBER }}>●</span>{" "}
        <span style={{ color: TEXT }}>Hermes 3</span>{" "}
        <span style={{ color: DIM }}>
          8B / 70B / 405B — all open, all on HF.
        </span>
      </div>
    ),
  },
  {
    delay: 200,
    jsx: (
      <div style={{ paddingLeft: 6 }}>
        <span style={{ color: AMBER }}>●</span>{" "}
        <span style={{ color: TEXT }}>Built on Llama 3.1,</span>{" "}
        <span style={{ color: DIM }}>fine-tuned for tool calling + reasoning.</span>
      </div>
    ),
  },
  { delay: 350, jsx: <div style={{ height: 6 }} /> },
  {
    delay: 60,
    jsx: (
      <div>
        <span style={{ color: TEAL }}>●</span>{" "}
        <span style={{ color: "#fff", fontWeight: 500 }}>Write</span>
        <span style={{ color: GREY }}>(examples/hermes-client.ts)</span>
      </div>
    ),
  },
  { delay: 80, jsx: <CodeBlock variant="hermes" /> },
  { delay: 220, jsx: <div style={{ color: DIM, paddingLeft: 18 }}>⎿ 14 lines · streaming + tool-use loop</div> },
  { delay: 400, jsx: <div style={{ height: 8 }} /> },
  {
    delay: 60,
    jsx: (
      <div style={{ color: TEXT }}>
        Pull from HuggingFace, run on{" "}
        <span style={{ color: GREY, fontStyle: "italic" }}>Together</span>,{" "}
        <span style={{ color: GREY, fontStyle: "italic" }}>OpenRouter</span>, or
        local via <span style={{ color: GREY, fontStyle: "italic" }}>Ollama</span>.
        Open weights, Apache 2.0, no signup gate.
      </div>
    ),
  },
];

const RESPONSES: Record<NonNullable<Props["variant"]>, ResponseLine[]> = {
  "cold-email": COLD_EMAIL_RESPONSE,
  agent: AGENT_RESPONSE,
  hermes: HERMES_RESPONSE,
};

/**
 * Code block — a snippet preview shown inside Write/Edit tool calls
 * when there's no diff (new file). Matches Claude Code's syntax-tinted
 * code render. Variant determines the language sample shown.
 */
function CodeBlock({ variant }: { variant: "agent" | "hermes" }) {
  const KW = "#c586c0"; // keyword purple
  const STR = "#ce9178"; // string orange
  const FN = "#dcdcaa"; // function yellow
  const CMT = "#6a9955"; // comment green
  const VAR = "#9cdcfe"; // variable blue
  const PUNC = "#d4d4d4";

  if (variant === "agent") {
    return (
      <div
        style={{
          marginLeft: 18,
          borderLeft: `2px solid ${ORANGE}`,
          paddingLeft: 8,
          marginTop: 2,
          fontFamily:
            "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
          fontSize: "0.92em",
          background: "rgba(255,255,255,0.02)",
          padding: "6px 10px",
          borderRadius: 4,
        }}
      >
        <Line>
          <C c={CMT}>// planner ↔ executor handoff</C>
        </Line>
        <Line>
          <C c={KW}>export async function</C>{" "}
          <C c={FN}>runAgent</C>
          <C c={PUNC}>(</C>
          <C c={VAR}>goal</C>
          <C c={PUNC}>:</C>{" "}
          <C c={VAR}>string</C>
          <C c={PUNC}>) {"{"}</C>
        </Line>
        <Line indent={1}>
          <C c={KW}>const</C> <C c={VAR}>plan</C> <C c={PUNC}>=</C>{" "}
          <C c={KW}>await</C> <C c={FN}>planner</C>
          <C c={PUNC}>.</C>
          <C c={FN}>step</C>
          <C c={PUNC}>(</C>
          <C c={VAR}>goal</C>
          <C c={PUNC}>);</C>
        </Line>
        <Line indent={1}>
          <C c={KW}>for</C> <C c={PUNC}>(</C>
          <C c={KW}>const</C> <C c={VAR}>task</C> <C c={KW}>of</C>{" "}
          <C c={VAR}>plan</C>
          <C c={PUNC}>.</C>
          <C c={VAR}>tasks</C>
          <C c={PUNC}>) {"{"}</C>
        </Line>
        <Line indent={2}>
          <C c={KW}>await</C> <C c={FN}>executor</C>
          <C c={PUNC}>.</C>
          <C c={FN}>run</C>
          <C c={PUNC}>(</C>
          <C c={VAR}>task</C>
          <C c={PUNC}>);</C>
        </Line>
        <Line indent={1}>
          <C c={PUNC}>{"}"}</C>
        </Line>
        <Line>
          <C c={PUNC}>{"}"}</C>
        </Line>
      </div>
    );
  }
  // hermes
  return (
    <div
      style={{
        marginLeft: 18,
        borderLeft: `2px solid ${ORANGE}`,
        paddingLeft: 8,
        marginTop: 2,
        fontFamily:
          "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
        fontSize: "0.92em",
        background: "rgba(255,255,255,0.02)",
        padding: "6px 10px",
        borderRadius: 4,
      }}
    >
      <Line>
        <C c={KW}>import</C> <C c={PUNC}>{"{"}</C> <C c={VAR}>OpenAI</C>{" "}
        <C c={PUNC}>{"}"}</C> <C c={KW}>from</C>{" "}
        <C c={STR}>"openai"</C>
        <C c={PUNC}>;</C>
      </Line>
      <Line>
        <C c={KW}>const</C> <C c={VAR}>client</C> <C c={PUNC}>=</C>{" "}
        <C c={KW}>new</C> <C c={FN}>OpenAI</C>
        <C c={PUNC}>({"{"}</C>
      </Line>
      <Line indent={1}>
        <C c={VAR}>baseURL</C>
        <C c={PUNC}>:</C> <C c={STR}>"https://openrouter.ai/api/v1"</C>
        <C c={PUNC}>,</C>
      </Line>
      <Line indent={1}>
        <C c={VAR}>apiKey</C>
        <C c={PUNC}>:</C> <C c={VAR}>process</C>
        <C c={PUNC}>.</C>
        <C c={VAR}>env</C>
        <C c={PUNC}>.</C>
        <C c={VAR}>OPENROUTER_KEY</C>
        <C c={PUNC}>,</C>
      </Line>
      <Line>
        <C c={PUNC}>{"}"});</C>
      </Line>
      <Line>
        <C c={KW}>const</C> <C c={VAR}>res</C> <C c={PUNC}>=</C>{" "}
        <C c={KW}>await</C> <C c={VAR}>client</C>
        <C c={PUNC}>.</C>
        <C c={VAR}>chat</C>
        <C c={PUNC}>.</C>
        <C c={VAR}>completions</C>
        <C c={PUNC}>.</C>
        <C c={FN}>create</C>
        <C c={PUNC}>({"{"}</C>
      </Line>
      <Line indent={1}>
        <C c={VAR}>model</C>
        <C c={PUNC}>:</C>{" "}
        <C c={STR}>"nousresearch/hermes-4-70b"</C>
        <C c={PUNC}>,</C>
      </Line>
      <Line indent={1}>
        <C c={VAR}>tools</C>
        <C c={PUNC}>,</C>{" "}
        <C c={VAR}>messages</C>
        <C c={PUNC}>,</C>
      </Line>
      <Line>
        <C c={PUNC}>{"}"});</C>
      </Line>
    </div>
  );
}

function Line({
  children,
  indent = 0,
}: {
  children: React.ReactNode;
  indent?: number;
}) {
  return (
    <div style={{ paddingLeft: indent * 16 }}>{children}</div>
  );
}

function C({ c: color, children }: { c: string; children: React.ReactNode }) {
  return <span style={{ color }}>{children}</span>;
}

/**
 * Compact diff block matching Claude Code's Edit-tool render.
 * Full-row tinted backgrounds for - and + lines, dim line numbers,
 * monospace code body. Inset slightly under the tool-call label.
 */
function DiffBlock() {
  const lines: Array<{ kind: "-" | "+"; n: number; code: string }> = [
    { kind: "-", n: 18, code: "v=spf1 include:_spf.google.com include:mailgun.org ~all" },
    { kind: "-", n: 19, code: "v=DMARC1; p=none; rua=mailto:r@example.com" },
    { kind: "+", n: 18, code: "v=spf1 include:_spf.google.com ~all" },
    { kind: "+", n: 19, code: "v=DMARC1; p=quarantine; rua=mailto:r@example.com" },
  ];
  return (
    <div
      style={{
        marginLeft: 18,
        borderLeft: `2px solid ${ORANGE}`,
        paddingLeft: 8,
        marginTop: 2,
      }}
    >
      {lines.map((l, i) => (
        <div
          key={i}
          style={{
            background: l.kind === "-" ? DIFF_RED_BG : DIFF_BLUE_BG,
            color: l.kind === "-" ? DIFF_RED_FG : DIFF_BLUE_FG,
            padding: "1px 6px",
            display: "flex",
            gap: 8,
            fontFeatureSettings: '"tnum"',
            lineHeight: 1.45,
          }}
        >
          <span style={{ color: LINE_NO, width: 24, textAlign: "right" }}>{l.n}</span>
          <span style={{ color: LINE_NO, width: 10 }}>{l.kind}</span>
          <span style={{ whiteSpace: "pre", overflow: "hidden", textOverflow: "ellipsis" }}>{l.code}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * Claudia — the Claude Code mascot, reproduced EXACTLY from the live
 * `claude` v2.1.154 welcome render (captured from the running CLI, not
 * approximated). The CLI draws it with quarter-block glyphs: a dusty-pink
 * body bar with two black eyes, two pink "ears" at the top corners, and
 * four little feet below.
 *
 * We render that literal quarter-cell grid as an SVG (one rect per quarter
 * cell) so it's font-independent and pixel-crisp at any scale — same shape
 * the terminal paints, just laid out by the browser instead of a font.
 *
 *   GRID legend:  P = pink (xterm-256 colour 174 = #d78787)
 *                 K = black eye (colour 16)
 *                 . = empty
 * Row 0 = body top · Row 1 = body bottom + eyes · Row 2 = feet.
 */
const MASCOT_GRID = [
  "..PPPPPPPPPPPPPP..",
  ".PPPPKPPPPPPKPPPP.",
  "....P.P....P.P....",
];

function ClaudiaMascot() {
  const PINK = "#d78787"; // literal xterm-256 colour 174 from the capture
  const EYE = "#0a0a0a";
  const COLS = MASCOT_GRID[0]!.length;
  const ROWS = MASCOT_GRID.length;
  // A terminal cell is ~2x taller than it is wide, so each quarter-cell is a
  // TALL rectangle, not a square. Equal units squashed the pig flat; a height
  // unit ~2x the width unit restores the real CLI proportions.
  const UX = 4;
  const UY = 8;
  const cells: React.ReactNode[] = [];
  for (let y = 0; y < ROWS; y++) {
    const row = MASCOT_GRID[y]!;
    for (let x = 0; x < COLS; x++) {
      const ch = row[x];
      if (ch === ".") continue;
      cells.push(
        <rect
          key={`${x}-${y}`}
          x={x * UX}
          y={y * UY}
          width={UX}
          height={UY}
          fill={ch === "K" ? EYE : PINK}
          shapeRendering="crispEdges"
        />,
      );
    }
  }
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${COLS * UX} ${ROWS * UY}`}
      width="100%"
      height="auto"
      style={{
        width: "clamp(104px, 15cqw, 148px)",
        height: "auto",
        imageRendering: "pixelated",
        filter: "drop-shadow(0 6px 16px rgba(215,135,135,0.35))",
      }}
    >
      {cells}
    </svg>
  );
}

export function ClaudeCodeTerm({
  greeting = "Welcome back Manuel!",
  email = "manuel@idex.dev",
  cwd = "~/Documents/idex",
  animate = true,
  progress,
  variant = "cold-email",
}: Props) {
  const [typed, setTyped] = useState("");
  const [responseIdx, setResponseIdx] = useState(0);
  const PROMPT_TEXT = PROMPTS[variant];
  const RESPONSE_SCRIPT = RESPONSES[variant];

  useEffect(() => {
    if (!animate) return;
    let cancelled = false;
    const timers: number[] = [];

    const schedule = (fn: () => void, ms: number) => {
      timers.push(window.setTimeout(fn, ms));
    };

    const typeChars = (i: number) => {
      if (cancelled) return;
      if (i > PROMPT_TEXT.length) {
        schedule(() => revealResponse(0), 600);
        return;
      }
      setTyped(PROMPT_TEXT.slice(0, i));
      schedule(() => typeChars(i + 1), 22 + Math.random() * 45);
    };

    const revealResponse = (i: number) => {
      if (cancelled) return;
      if (i >= RESPONSE_SCRIPT.length) {
        schedule(() => {
          setTyped("");
          setResponseIdx(0);
          schedule(() => typeChars(0), 700);
        }, 6500);
        return;
      }
      setResponseIdx(i + 1);
      schedule(() => revealResponse(i + 1), RESPONSE_SCRIPT[i]!.delay);
    };

    schedule(() => typeChars(0), 700);
    return () => {
      cancelled = true;
      for (const t of timers) window.clearTimeout(t);
    };
  }, [animate]);

  useEffect(() => {
    if (animate || progress === undefined) return;
    const typingPhase = Math.min(1, Math.max(0, progress / 0.4));
    setTyped(
      PROMPT_TEXT.slice(0, Math.floor(typingPhase * PROMPT_TEXT.length)),
    );
    const responsePhase = Math.min(1, Math.max(0, (progress - 0.6) / 0.4));
    setResponseIdx(Math.floor(responsePhase * RESPONSE_SCRIPT.length));
  }, [animate, progress]);

  // Welcome panel disappears as soon as ANY response line appears —
  // a real Claude Code session scrolls the welcome up the moment you
  // get a reply, freeing the full cockpit height for the conversation.
  // Was: only collapse when response is fully done; that left the long
  // diff + summary cut off at the bottom of the cockpit window.
  const responseDone = responseIdx >= RESPONSE_SCRIPT.length;
  const welcomeVisible = responseIdx === 0;

  // Auto-scroll the conversation column to the bottom each time a new
  // response line appears, so the latest content is always in view.
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Smooth scroll keeps streaming text in view without jumpiness.
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [responseIdx, responseDone]);

  return (
    <div
      ref={scrollRef}
      className="h-full w-full overflow-y-auto overflow-x-hidden"
      style={{
        background: BG,
        color: TEXT,
        fontFamily:
          "'JetBrains Mono', 'IdexMono', ui-monospace, SFMono-Regular, Menlo, monospace",
        fontSize: "clamp(10.5px, 1.05cqw, 13.5px)",
        lineHeight: 1.5,
        letterSpacing: 0,
        containerType: "inline-size",
      }}
    >
      <div className="px-5 py-4 space-y-3.5">
        {/* Welcome box — visible during typing; collapses away once the
            response lands so the conversation reads as a real, scrolled-
            past-welcome Claude Code session. */}
        <div
          className="relative rounded-xl overflow-hidden"
          style={{
            border: welcomeVisible ? `1px solid ${ORANGE}` : "1px solid transparent",
            background: welcomeVisible
              ? "linear-gradient(180deg, rgba(217,119,87,0.05) 0%, rgba(217,119,87,0) 65%)"
              : "transparent",
            maxHeight: welcomeVisible ? 240 : 0,
            opacity: welcomeVisible ? 1 : 0,
            transition:
              "max-height 600ms cubic-bezier(0.23,1,0.32,1), opacity 400ms ease, border-color 400ms ease",
          }}
        >
          <div
            className="absolute -top-[10px] left-6 px-2.5 whitespace-nowrap flex items-center gap-2"
            style={{ background: BG, fontSize: 11.5, letterSpacing: 0 }}
          >
            <span
              aria-hidden
              style={{
                width: 6,
                height: 6,
                borderRadius: 999,
                background: ORANGE_BRIGHT,
                boxShadow: `0 0 8px ${ORANGE_BRIGHT}`,
              }}
            />
            <span style={{ color: "#fff", fontWeight: 500 }}>
              Claude Code v2.1.154
            </span>
          </div>

          {/* Two-column body */}
          <div className="grid grid-cols-[1.4fr_1fr] min-h-[190px]">
            <div className="px-5 pt-7 pb-4 flex flex-col items-center text-center gap-4">
              <div style={{ color: "#fff", fontWeight: 500 }}>
                {greeting}
              </div>
              <ClaudiaMascot />
              <div className="self-stretch mt-2 space-y-1 text-left">
                <div style={{ color: TEXT }}>
                  Opus 4.8 (1M context) with xhigh ·{" "}
                  <span style={{ color: "#fff" }}>Claude Max</span>
                </div>
                <div style={{ color: DIM }}>{email}</div>
                <div style={{ color: DIM, paddingLeft: 14 }}>{cwd}</div>
              </div>
            </div>

            <div
              className="px-4 pt-7 pb-4 flex flex-col gap-3.5"
              style={{ borderLeft: `1px solid ${ORANGE}`, color: TEXT }}
            >
              <div>
                <div style={{ color: TEXT, fontWeight: 500 }}>
                  Tips for getting started
                </div>
                <div className="mt-1.5 space-y-0.5" style={{ color: DIM }}>
                  <div>Ask Claude to create a new app</div>
                  <div>or clone a repository</div>
                </div>
              </div>
              <div style={{ borderTop: `1px solid ${ORANGE}`, opacity: 0.5 }} />
              <div>
                <div style={{ color: TEXT, fontWeight: 500 }}>
                  Recent activity
                </div>
                <div className="mt-1.5" style={{ color: DIM }}>
                  No recent activity
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Prompt rule + caret + typed text */}
        <div className="space-y-1.5">
          <div style={{ borderTop: `1px solid ${DIM}`, opacity: 0.45 }} />
          <div className="flex items-baseline gap-2 px-1">
            <span style={{ color: ORANGE_BRIGHT, fontWeight: 600 }}>❯</span>
            <span style={{ color: TEXT }}>
              {typed}
              {typed.length < PROMPT_TEXT.length && (
                <span
                  aria-hidden
                  style={{
                    display: "inline-block",
                    width: 7,
                    height: 13,
                    background: "#3d7bff",
                    marginLeft: 1,
                    transform: "translateY(2px)",
                    animation: "claudecode-blink 1s steps(2) infinite",
                  }}
                />
              )}
            </span>
          </div>
          <div style={{ borderTop: `1px solid ${DIM}`, opacity: 0.45 }} />
          <div
            style={{ color: DIM, paddingLeft: 2, fontSize: 11 }}
            className="pt-0.5"
          >
            ⏵⏵ bypass permissions on (shift+tab to cycle)
          </div>
        </div>

        {responseIdx > 0 && (
          <div className="space-y-1 pt-1">
            {RESPONSE_SCRIPT.slice(0, responseIdx).map((r, i) => (
              <div key={i} className="claudecode-line">
                {r.jsx}
              </div>
            ))}
          </div>
        )}

        {/* Spinner — visible while the response is still drafting.
            Matches Claude Code's quirky "Sautéing… / Crafting… /
            Refining…" verb spinner. */}
        {responseIdx > 0 && responseIdx < RESPONSE_SCRIPT.length && (
          <div style={{ color: DIM, paddingTop: 8, paddingLeft: 2 }}>
            <span style={{ color: ORANGE_BRIGHT, fontWeight: 600 }}>✶</span>{" "}
            Sautéing… <span style={{ color: DIM }}>(esc to interrupt)</span>
          </div>
        )}

        {/* Input box — empty single-line prompt the user could type a
            follow-up into. Faint orange border + blue caret matches
            real Claude Code. */}
        {responseIdx >= RESPONSE_SCRIPT.length && (
          <div
            style={{
              marginTop: 14,
              border: `1px solid ${ORANGE}`,
              borderRadius: 6,
              padding: "8px 12px",
              display: "flex",
              alignItems: "center",
              gap: 8,
              background: "rgba(217,119,87,0.04)",
            }}
          >
            <span style={{ color: ORANGE_BRIGHT }}>❯</span>
            <span
              aria-hidden
              style={{
                display: "inline-block",
                width: 7,
                height: 13,
                background: "#3d7bff",
                animation: "claudecode-blink 1s steps(2) infinite",
              }}
            />
          </div>
        )}
      </div>

      <style>{`
        @keyframes claudecode-blink {
          0%, 50% { opacity: 1; }
          50.01%, 100% { opacity: 0; }
        }
        .claudecode-line {
          animation: claudecode-fade 240ms cubic-bezier(0.23, 1, 0.32, 1);
        }
        @keyframes claudecode-fade {
          from { opacity: 0; transform: translateY(2px); }
          to { opacity: 1; transform: translateY(0); }
        }
      `}</style>
    </div>
  );
}
