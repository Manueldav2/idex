import { useEffect, useRef } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { SessionData } from "@/store/agent";
import { useAgent } from "@/store/agent";
import { useFeed } from "@/store/feed";
import { useSettings } from "@/store/settings";
import { ipc } from "@/lib/ipc";

interface Props {
  data: SessionData;
  active: boolean;
}

/** Minimum cols we'll accept before reporting size to the PTY. Below this,
 * the container almost certainly hasn't laid out yet (display:none → block
 * transitions, font-loading, feed-state animations) OR is reporting a
 * stale measurement from a wake-from-sleep / external monitor swap.
 *
 * 30 was too generous — Claude Code's welcome banner is ~84 cols wide
 * with the right-side Tips/Recent-activity panel. Anything below ~70
 * makes Claude rewrap the right panel into a squashed column and the
 * pig mascot renders at the wrong cell size. 72 is a safe floor that
 * still allows narrow window configurations to function. */
const SANE_COLS_FLOOR = 72;

/**
 * One xterm terminal bound to one session. Mounted once per session, kept
 * mounted (via display:none when inactive) so scrollback persists when the
 * user switches tabs.
 */
export function SessionView({ data, active }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  // The single lockstep resize function — defined in the mount effect,
  // exposed via this ref so every other effect (tab switch, cockpit mode,
  // wake-from-sleep, feed collapse) resizes through the SAME path. There
  // is no other way to change the terminal size, which is what guarantees
  // xterm's display and the PTY can never drift apart.
  const applyFitRef = useRef<
    (opts?: { force?: boolean; deferDuringGen?: boolean }) => boolean
  >(() => false);
  // Streaming guard. Resizing the terminal WHILE Claude is mid-response
  // reflows the buffer under its cursor-up redraws, which doubles/ghosts
  // its output (tables drawn twice, etc.). The core IDEX loop triggers
  // this on every turn: submitting expands the feed, which shrinks the
  // terminal, exactly as Claude starts streaming. So we DEFER layout-
  // driven resizes while generating and flush them once the turn ends.
  const isGeneratingRef = useRef(false);
  const pendingFitRef = useRef(false);
  const lineBufferRef = useRef("");
  // Subscribe to feed state so we can refit the xterm when the feed
  // collapses — coming back from a full-screen feed leaves the cockpit
  // freshly sized and xterm needs to re-measure or the output wraps at
  // the old width.
  const feedState = useFeed((s) => s.state);
  // First-run trust-prompt auto-accept: we scan the cleaned output buffer
  // for "trust this folder" and send Enter once, but only if the user hasn't
  // typed yet. Refs keep this scoped per-session with no re-render churn.
  const cleanTextBufferRef = useRef("");
  const userHasTypedRef = useRef(false);
  const autoAcceptedRef = useRef(false);
  // Active-state ref so the stable xterm.onData callback (set once in the
  // [sessionId] effect below) can early-return when this session is in the
  // background tab — otherwise stray keystrokes / shell output can push
  // bogus user_input events for an inactive session.
  const activeRef = useRef(active);
  const sessionId = data.session.id;

  useEffect(() => {
    if (!containerRef.current) return;

    /*
     * Verbatim VS Code terminal config — pulled from
     * microsoft/vscode/src/vs/workbench/contrib/terminal/browser/xterm/xtermTerminal.ts
     * and microsoft/vscode/src/vs/workbench/contrib/terminal/common/terminalConfiguration.ts.
     * Cursor inherits this. Claude Code renders perfectly under it
     * because every value here is what xterm.js's authors actually
     * test against — and lineHeight: 1 makes cell math trivially
     * exact (no fractional rounding artifacts).
     */
    const term = new XTerm({
      fontFamily: "'IdexMono', Menlo, Monaco, 'Courier New', monospace",
      fontSize: 12,
      lineHeight: 1,
      letterSpacing: 0,
      fontWeight: "normal",
      fontWeightBold: "bold",
      minimumContrastRatio: 4.5,
      drawBoldTextInBrightColors: false,
      allowTransparency: false,
      convertEol: false,
      cursorBlink: true,
      cursorStyle: "block",
      cursorInactiveStyle: "outline",
      scrollback: 10000,
      smoothScrollDuration: 0,
      // Box-drawing / Powerline glyphs rasterised by xterm itself, cell-
      // aligned, instead of relying on the font — keeps Claude Code's
      // tables and borders crisp under the DOM renderer.
      customGlyphs: true,
      theme: {
        // Match --color-ink-0 so the terminal canvas merges seamlessly
        // with the surrounding cockpit chrome — no visible bezel between
        // app background and terminal cells.
        background: "#1e1e1e",
        foreground: "#EEF0F3",
        cursor: "#3D7BFF",
        cursorAccent: "#1e1e1e",
        selectionBackground: "rgba(61,123,255,0.22)",
        black: "#1e1e1e",
        red: "#FF6B6B",
        green: "#5EEAD4",
        yellow: "#FBBF24",
        blue: "#3D7BFF",
        magenta: "#A78BFA",
        cyan: "#22D3EE",
        white: "#EEF0F3",
        brightBlack: "#8A91A2",
        brightWhite: "#FFFFFF",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(containerRef.current);

    // DOM renderer (no WebGL/canvas addon). The WebGL renderer is faster
    // but rasterizes glyphs into a texture atlas, and on Claude Code's
    // rapid cursor-up REDRAWS (it's an Ink TUI that overwrites regions in
    // place) the atlas/framebuffer wasn't always cleared, leaving doubled
    // / ghosted text. The DOM renderer updates one element per cell, so an
    // overwritten cell is genuinely replaced — no ghost. For an agent
    // terminal the throughput is well within DOM-renderer territory.

    xtermRef.current = term;
    fitRef.current = fit;

    /*
     * THE lockstep resize. This is the single most important invariant in
     * the whole terminal: xterm's rendered column/row count and the PTY's
     * column/row count must ALWAYS be equal. When they drift, Claude Code
     * (a full-screen TUI) keeps issuing absolute cursor-addressing redraws
     * sized for the PTY's idea of the width while xterm paints them at a
     * different width — so its live-updating tables stack on top of each
     * other (the overlapping, ghosted output users kept reporting).
     *
     * The previous code broke the invariant: it called fit.fit() (which
     * mutates xterm immediately) and only THEN decided whether to tell the
     * PTY, gated on a sanity floor. Any transient narrow measurement
     * (layout not settled, font not loaded, wake-from-sleep, feed
     * animation) resized xterm but withheld the PTY update — a permanent
     * desync until the next clean resize.
     *
     * The fix: PROPOSE dimensions without touching xterm, validate them,
     * and only when sane resize xterm AND the PTY together. A bogus
     * measurement is a no-op, so the two never diverge. Returns true when
     * a resize was actually applied.
     */
    const applyFit = (opts?: { force?: boolean; deferDuringGen?: boolean }): boolean => {
      // Layout-driven fits (feed expand/collapse, ResizeObserver) pass
      // deferDuringGen. If Claude is streaming, stash the request and
      // re-run it the instant the turn finishes — never reflow mid-stream.
      if (opts?.deferDuringGen && isGeneratingRef.current) {
        pendingFitRef.current = true;
        return false;
      }
      let dims: { cols: number; rows: number } | undefined;
      try {
        dims = fit.proposeDimensions();
      } catch {
        return false;
      }
      if (
        !dims ||
        !Number.isFinite(dims.cols) ||
        !Number.isFinite(dims.rows) ||
        dims.cols < SANE_COLS_FLOOR ||
        dims.rows < 1
      ) {
        // Container not laid out / measured against the wrong font / stale
        // post-sleep size. Leave xterm and the PTY exactly as they are —
        // still in agreement — and wait for a real measurement.
        return false;
      }
      if (!opts?.force && dims.cols === term.cols && dims.rows === term.rows) {
        return false; // already correct — don't churn the PTY (no spurious SIGWINCH)
      }
      try {
        term.resize(dims.cols, dims.rows);
        // Same step, every time: the PTY now matches what's on screen, so
        // Claude's SIGWINCH redraw lands on the exact cell grid xterm is
        // painting.
        void ipc().agent.resize({ sessionId, cols: dims.cols, rows: dims.rows });
        return true;
      } catch {
        return false;
      }
    };
    applyFitRef.current = applyFit;

    // Initial fit: retry until the container has really laid out (font
    // load, absolute-inset parent settling, WKWebView pre-attach inset can
    // all delay a sane measurement). force=true so the very first sane
    // measurement is pushed even if it happens to equal the spawn size.
    let fitAttempts = 0;
    const tryInitialFit = () => {
      fitAttempts += 1;
      if (applyFit({ force: true })) {
        term.refresh(0, term.rows - 1);
        return;
      }
      if (fitAttempts < 24) window.setTimeout(tryInitialFit, 75);
    };
    requestAnimationFrame(tryInitialFit);

    // Refit once webfonts finish loading — cellWidth measured against the
    // fallback font yields a different col count than the final IdexMono.
    void (async () => {
      try {
        await document.fonts?.ready;
      } catch { /* ignore */ }
      requestAnimationFrame(() => {
        // Non-force: only resize (and emit a SIGWINCH) if the final font
        // actually changed the column count. A redundant resize makes
        // Claude redraw its input box and can briefly leave a stray line.
        if (applyFit()) term.refresh(0, term.rows - 1);
      });
    })();

    // Coalesced full repaint. After a burst of writes we re-render every
    // visible cell from the buffer once per frame — cheap with the DOM
    // renderer and a final safety net against any half-cleared cell from
    // Claude's in-place redraws.
    let repaintScheduled = false;
    const scheduleRepaint = () => {
      if (repaintScheduled) return;
      repaintScheduled = true;
      requestAnimationFrame(() => {
        repaintScheduled = false;
        try {
          term.refresh(0, term.rows - 1);
        } catch { /* ignore */ }
      });
    };

    // Listen for output targeted to this session
    const offOutput = ipc().agent.onOutput((chunk) => {
      if (chunk.sessionId !== sessionId) return;
      term.write(chunk.raw);
      scheduleRepaint();

      // Accumulate cleaned stdout to detect Claude Code's trust-folder prompt.
      // Cap the buffer so we don't grow unbounded over a long session.
      if (!autoAcceptedRef.current) {
        cleanTextBufferRef.current += chunk.clean;
        if (cleanTextBufferRef.current.length > 16000) {
          cleanTextBufferRef.current = cleanTextBufferRef.current.slice(-8000);
        }
        const match = /trust this folder/i.test(cleanTextBufferRef.current);
        if (match && !userHasTypedRef.current) {
          autoAcceptedRef.current = true;
          setTimeout(() => {
            // Recheck right before sending — user may have started typing
            // during the 400ms delay.
            if (userHasTypedRef.current) return;
            void ipc().agent.input({ sessionId, text: "\r" });
          }, 400);
        }
      }
    });

    // Send xterm keystrokes → PTY (raw). Detect Enter-with-typed-content
    // as a user submission → expand feed + push user_input event.
    //
    // `data` can be a single keystroke OR a pasted blob containing many
    // characters and embedded newlines. We iterate character-by-character
    // so pastes don't slip past the line buffer.
    const commitSubmission = () => {
      const submitted = lineBufferRef.current.trim();
      lineBufferRef.current = "";
      if (submitted.length === 0) return;
      // Core product loop: type prompt → feed expands and curates →
      // scroll while Claude works → feed collapses back when Claude's
      // done (handled by feed.bindToAgent's dwell-guarded collapse).
      // The user wanted this back after I'd briefly removed it; the
      // feed-pull is the whole point of IDEX.
      try {
        useAgent.getState().pushUserEvent(sessionId, submitted);
        useFeed.getState().setState("expanded");
        useFeed.getState().refresh(sessionId);
      } catch (e) {
        console.error("[idex] feed expand failed", e);
      }
    };

    const onTermData = term.onData((data) => {
      if (!activeRef.current) return;
      // Any keystroke from the user cancels the pending auto-accept and
      // marks the session as "user has interacted" forever.
      userHasTypedRef.current = true;
      // Always forward raw bytes to the PTY first — this is what Claude
      // Code actually reads.
      void ipc().agent.input({ sessionId, text: data });

      // Now update our local line buffer, one character at a time, so
      // we handle both single keystrokes AND pasted blobs uniformly.
      // An ANSI escape sequence starts with ESC (\x1b); we don't try to
      // parse it as text but we also don't want its bytes poisoning the
      // buffer — arrow keys shouldn't show up as typed characters.
      let inEscape = false;
      for (let i = 0; i < data.length; i++) {
        const ch = data[i]!;
        if (inEscape) {
          // Very loose: skip until the next letter (CSI sequences end in
          // an alphabetic final byte). Good enough to not pollute the
          // line buffer with random bytes.
          if (/[a-zA-Z~]/.test(ch)) inEscape = false;
          continue;
        }
        if (ch === "\x1b") {
          inEscape = true;
          continue;
        }
        if (ch === "\r" || ch === "\n") {
          commitSubmission();
          continue;
        }
        if (ch === "\u007f" || ch === "\b") {
          lineBufferRef.current = lineBufferRef.current.slice(0, -1);
          continue;
        }
        // Accept any printable character (including tabs and unicode).
        if (ch >= " " || ch === "\t") {
          lineBufferRef.current += ch;
        }
      }
    });

    // Debounced so the burst of resize events from feed slide-in/out and
    // cockpit-mode transitions coalesces into one fit AFTER the layout
    // settles — never a fit per intermediate animation frame (which is
    // how resizes used to land mid-stream and tear Claude's output).
    let resizeDebounce = 0;
    const ro = new ResizeObserver(() => {
      window.clearTimeout(resizeDebounce);
      // deferDuringGen: a resize that lands while Claude is streaming is
      // exactly what doubled its output. Stash it, apply when the turn ends.
      resizeDebounce = window.setTimeout(() => applyFit({ deferDuringGen: true }), 90);
    });
    ro.observe(containerRef.current);

    if (active) {
      setTimeout(() => term.focus(), 80);
    }

    return () => {
      offOutput();
      onTermData.dispose();
      ro.disconnect();
      window.clearTimeout(resizeDebounce);
      term.dispose();
      xtermRef.current = null;
      applyFitRef.current = () => false;
    };
  }, [sessionId]); // only re-mount if session id changes (shouldn't happen)

  // Keep activeRef in sync for the onData closure. Also clear the line
  // buffer on tab-switch so stale characters don't get coalesced into the
  // next Enter submission.
  //
  // Reliable tab-switch redraw: a single setTimeout was racing the
  // display:block → layout settle window. Switching tabs quickly left
  // the prompt half-rendered (torn underscores, ghost cursor) because
  // fit/refresh ran before the container had real width. Now we wait
  // through TWO requestAnimationFrames so we're guaranteed past one
  // full paint cycle, fit + resize the PTY, then on the *next* paint
  // refresh + focus. Cancellable on rapid switches.
  useEffect(() => {
    activeRef.current = active;
    if (!active) {
      lineBufferRef.current = "";
      return;
    }
    let cancelled = false;
    let raf1 = 0;
    let raf2 = 0;
    let raf3 = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        if (cancelled) return;
        const term = xtermRef.current;
        if (!term) return;
        // Lockstep refit (xterm + PTY together) once the display:block tab
        // has had a full paint to settle its width.
        applyFitRef.current({ force: true });
        raf3 = requestAnimationFrame(() => {
          if (cancelled) return;
          try {
            term.refresh(0, term.rows - 1);
            term.focus();
          } catch { /* ignore */ }
        });
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      cancelAnimationFrame(raf3);
    };
  }, [active, sessionId]);

  // Refit + force a full canvas redraw whenever the cockpit mode changes
  // back to "agent". Without this, xterm keeps whatever dimensions it had
  // when it went display:none (editor/autopilot modes) and Claude Code's
  // ASCII box characters render mis-aligned — the canvas was cached
  // while the container had a stale size. refresh(0, rows-1) rewrites
  // every cell from the buffer so box drawing lands back on the cell
  // grid.
  const cockpitMode = useSettings((s) => s.config.mode);
  useEffect(() => {
    if (cockpitMode !== "agent") return;
    if (!active) return;
    const term = xtermRef.current;
    const fit = fitRef.current;
    if (!term || !fit) return;
    // Two-phase refit: wait a tick for the display:block transition to
    // settle (so clientWidth/Height are real), then lockstep-fit + refresh.
    const id = window.setTimeout(() => {
      applyFitRef.current({ force: true });
      try {
        term.refresh(0, term.rows - 1);
      } catch { /* ignore */ }
    }, 60);
    return () => window.clearTimeout(id);
  }, [cockpitMode, active, sessionId]);

  // Refit when the feed surface collapses back to peek. Coming back from a
  // full-screen feed leaves the cockpit freshly sized; route it through
  // the same lockstep path so the terminal re-measures without ever
  // diverging from the PTY. Debounced via rAF so it lands after layout.
  useEffect(() => {
    if (!active) return;
    const id = requestAnimationFrame(() => {
      const term = xtermRef.current;
      // deferDuringGen: the feed expands the instant you submit a prompt —
      // i.e. right as Claude starts streaming. Deferring the refit here is
      // the single biggest win against doubled output.
      if (applyFitRef.current({ deferDuringGen: true }) && term) {
        try {
          term.refresh(0, term.rows - 1);
        } catch { /* ignore */ }
      }
    });
    return () => cancelAnimationFrame(id);
  }, [feedState, active]);

  // Track generation state and flush any resize we deferred during the
  // stream. The moment Claude's turn ends, the terminal catches up to the
  // real (post-feed-animation) size — cleanly, with nothing redrawing.
  const sessionGenState = data.session.state;
  useEffect(() => {
    const gen = sessionGenState === "generating";
    const was = isGeneratingRef.current;
    isGeneratingRef.current = gen;
    if (was && !gen && pendingFitRef.current) {
      pendingFitRef.current = false;
      const term = xtermRef.current;
      if (applyFitRef.current({ force: true }) && term) {
        try {
          term.refresh(0, term.rows - 1);
        } catch { /* ignore */ }
      }
    }
  }, [sessionGenState]);

  // Wake-from-sleep / window-foreground refit. When macOS sleeps the
  // display, Tauri pauses our render loop but ResizeObserver can still
  // fire on resume with stale dimensions. The result: Claude Code's
  // welcome banner re-renders at a bogus narrow width (the squashed
  // pig + collapsed Tips panel users sometimes see after leaving the
  // app and coming back). On visibilitychange → visible we refit
  // *before* allowing any size to be pushed to the PTY, and refresh
  // the canvas to clear any half-drawn buffer state.
  useEffect(() => {
    if (!active) return;
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      const term = xtermRef.current;
      if (!term) return;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          // force=true: a stale post-sleep measurement is rejected inside
          // applyFit, so this only ever re-syncs to a real size.
          applyFitRef.current({ force: true });
          try {
            term.refresh(0, term.rows - 1);
          } catch { /* ignore */ }
        });
      });
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onVisibility);
    };
  }, [active, sessionId]);

  // Show a clear overlay only when the PTY actually exited or the
  // adapter reported an error. NOT on "done" — that's just "agent
  // finished a turn, awaiting your next input" and Claude Code emits
  // it constantly. Using "exited" here matches pty.onExit in the main
  // process so the overlay is legible without spuriously appearing
  // every turn.
  const sessionState = data.session.state;
  const isDead = sessionState === "exited" || sessionState === "error";

  return (
    <div className="relative h-full w-full" style={{ display: active ? "block" : "none" }}>
      {/*
        Centered max-width column. Claude Code v2.1+ caps its welcome
        banner and most TUI output at ~110 cols, so a 350-col-wide xterm
        on a 27" display leaves a vast dead canvas to the right. Capping
        the terminal at 1100px keeps the agent surface feeling like a
        focused IDE pane instead of a half-blank shell. xterm fits to
        the constrained width, so the PTY only ever sees a reasonable
        cols count and content centers cleanly on wide monitors.
      */}
      <div className="mx-auto h-full w-full max-w-[1100px]">
        <div
          ref={containerRef}
          onClick={() => xtermRef.current?.focus()}
          className={`h-full w-full px-3 pt-2 pb-1 overflow-hidden cursor-text ${isDead ? "opacity-30 pointer-events-none" : ""}`}
        />
      </div>
      {isDead && active && (
        <SessionEndedOverlay
          sessionId={sessionId}
          agentId={data.session.agentId}
          state={sessionState}
        />
      )}
    </div>
  );
}

function SessionEndedOverlay({
  sessionId,
  agentId,
  state,
}: {
  sessionId: string;
  agentId: import("@idex/types").AgentId;
  state: "exited" | "error";
}) {
  const closeSession = useAgent((s) => s.closeSession);
  const createSession = useAgent((s) => s.createSession);
  const lastError = useAgent((s) => s.sessions[sessionId]?.lastError);

  const restart = async () => {
    await closeSession(sessionId);
    await createSession({ agentId });
  };

  const dismiss = () => {
    void closeSession(sessionId);
  };

  return (
    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
      <div className="pointer-events-auto rounded-xl border border-line bg-ink-1/95 backdrop-blur-md px-6 py-5 max-w-sm text-center space-y-3 shadow-[0_8px_32px_rgba(0,0,0,0.4)]">
        <div className="flex items-center justify-center gap-2 text-[12px] font-mono uppercase tracking-[0.18em] text-text-tertiary">
          <span className={`size-1.5 rounded-full ${state === "error" ? "bg-error" : "bg-text-secondary"}`} />
          Session ended
        </div>
        <p className="text-[13px] text-text-secondary leading-relaxed">
          {state === "error"
            ? lastError ?? "The agent exited with an error."
            : "The agent finished or exited."}
        </p>
        <div className="flex items-center justify-center gap-2 pt-1">
          <button
            onClick={() => void restart()}
            className="press-feedback inline-flex items-center gap-1.5 rounded-full border border-line bg-ink-2 hover:bg-ink-2/70 px-3 py-1.5 text-[12px] text-text-primary transition-colors"
          >
            Restart
          </button>
          <button
            onClick={dismiss}
            className="press-feedback inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] text-text-tertiary hover:text-text-secondary transition-colors"
          >
            Close tab
          </button>
        </div>
      </div>
    </div>
  );
}
