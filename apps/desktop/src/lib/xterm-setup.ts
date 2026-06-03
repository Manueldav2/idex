import { Terminal as XTerm, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { ClipboardAddon } from "@xterm/addon-clipboard";

/**
 * The one canonical, "render-it-perfectly" xterm.js setup shared by every
 * terminal surface in IDEX — the embedded agent terminal (SessionView) and
 * the editor's integrated shell (TerminalPanel). Centralising it means the
 * two can never drift, and it's the single place the hard-won rendering
 * fidelity lives.
 *
 * The base config mirrors what VS Code / Cursor ship (xterm.js's authors
 * test against exactly these values) with four deliberate choices that make
 * full-screen agent TUIs — Claude Code's Ink UI, Codex, opentui — render
 * pixel-correct instead of ghosting:
 *
 *   1. Unicode 11 width tables (addon-unicode11). THE fix for the
 *      ghosted/doubled output the embedded terminal used to show. Modern
 *      emoji and symbols (✻ ⏺ ✶, CJK, the Claude mascot) are 2 cells wide,
 *      but xterm's built-in table is Unicode 6 and counts many of them as 1.
 *      A single miscounted glyph shifts every later cell on the row, and the
 *      agent's absolute-cursor redraws then overwrite the wrong cells — so
 *      its live tables stack on top of each other. With the v11 table the
 *      cell math is exact and the redraws land where the agent intends.
 *   2. DOM renderer by default — proven in headless verification to render
 *      Claude Code's welcome box, pig mascot, and in-place spinner/table
 *      redraws with zero ghosting once (1) fixed the width drift. Its text
 *      is crisp (real sub-pixel AA) and it can never show the black canvas
 *      a lost WebGL context can. GPU/WebGL is available opt-in (see
 *      attachRenderer) for very heavy throughput, with a DOM fallback on
 *      context loss.
 *   3. minimumContrastRatio: 1 — never rewrite the agent's chosen colors to
 *      hit a contrast target (the old 4.5 visibly shifted Claude's palette).
 *   4. customGlyphs — xterm rasterises box-drawing / block glyphs itself,
 *      cell-aligned, so tables and the mascot stay crisp regardless of font.
 */

/** IDEX's terminal palette. Callers may override individual entries (e.g. the
 *  background to match their surrounding chrome). */
export const IDEX_TERMINAL_THEME: ITheme = {
  background: "#0B0C10",
  foreground: "#EEF0F3",
  cursor: "#3D7BFF",
  cursorAccent: "#0B0C10",
  selectionBackground: "rgba(61,123,255,0.22)",
  black: "#0B0C10",
  red: "#FF6B6B",
  green: "#5EEAD4",
  yellow: "#FBBF24",
  blue: "#3D7BFF",
  magenta: "#A78BFA",
  cyan: "#22D3EE",
  white: "#EEF0F3",
  brightBlack: "#8A91A2",
  brightWhite: "#FFFFFF",
};

/** Handle returned by {@link attachRenderer}. */
export interface RendererHandle {
  /** Force a GPU texture-atlas clear. Call after a resize and whenever the
   *  terminal becomes visible again after being `display:none` — guards
   *  against half-cleared cells / a stale (black) atlas. No-op on DOM. */
  clearAtlas: () => void;
  /** Dispose the renderer addon. Call before `term.dispose()`. */
  dispose: () => void;
}

/**
 * Build a terminal + fit addon with the perfect base config and the
 * non-renderer addons (unicode11, web-links, clipboard) loaded. The WebGL
 * renderer is NOT loaded here — it must attach after `term.open()`; call
 * {@link attachRenderer} for that.
 */
export function createXterm(opts?: {
  theme?: Partial<ITheme>;
  scrollback?: number;
}): { term: XTerm; fit: FitAddon } {
  const term = new XTerm({
    fontFamily: "'IdexMono', Menlo, Monaco, 'Courier New', monospace",
    fontSize: 12,
    lineHeight: 1,
    letterSpacing: 0,
    fontWeight: "normal",
    fontWeightBold: "bold",
    // Perfect colour fidelity: never alter the agent's chosen colours to hit
    // a contrast target.
    minimumContrastRatio: 1,
    drawBoldTextInBrightColors: false,
    allowTransparency: false,
    convertEol: false,
    cursorBlink: true,
    cursorStyle: "block",
    cursorInactiveStyle: "outline",
    scrollback: opts?.scrollback ?? 10000,
    smoothScrollDuration: 0,
    customGlyphs: true,
    // Horizontally rescale single-cell glyphs whose rasterisation spills into
    // the neighbouring cell (ambiguous-width symbols) — matches VS Code and
    // keeps box-drawing / symbol rows from bleeding. Emoji are never rescaled.
    rescaleOverlappingGlyphs: true,
    // Option+key sends Meta on macOS so agent-TUI keybindings behave as
    // expected (matches the leading Claude Code web UIs).
    macOptionIsMeta: true,
    // Required so the Unicode 11 addon can install its width provider.
    allowProposedApi: true,
    theme: { ...IDEX_TERMINAL_THEME, ...(opts?.theme ?? {}) },
  });

  const fit = new FitAddon();
  term.loadAddon(fit);

  // Correct character widths for modern emoji + symbols. See file header —
  // this is the single most important addon for agent-TUI fidelity.
  const unicode11 = new Unicode11Addon();
  term.loadAddon(unicode11);
  term.unicode.activeVersion = "11";

  // Clickable URLs in agent output → open in the user's browser (not a
  // renderer popup that Electron would block).
  term.loadAddon(
    new WebLinksAddon((_event, uri) => {
      try {
        void window.idex.openExternal(uri);
      } catch {
        /* ignore */
      }
    }),
  );

  // OSC-52 + selection clipboard so ⌘C and agent-driven copy behave.
  term.loadAddon(new ClipboardAddon());

  return { term, fit };
}

/**
 * Attach the GPU (WebGL) renderer to an already-opened terminal, with an
 * automatic, silent fallback to xterm's built-in DOM renderer if the GPU
 * context is lost. This is what keeps a lost/again-available GPU context
 * from ever showing a black canvas: disposing the WebGL addon reverts xterm
 * to the DOM renderer instantly, so the worst case is "rendering on the CPU,"
 * never "rendering nothing."
 *
 * Must be called AFTER `term.open(element)`.
 */
export function attachRenderer(term: XTerm, useWebgl = false): RendererHandle {
  // DOM renderer (xterm's built-in default) unless GPU acceleration is
  // explicitly opted into. DOM is the proven-correct path for agent TUIs and
  // can never show the black canvas a lost WebGL context can, so it's the
  // safe default; WebGL stays one flag away for heavy-throughput use.
  if (!useWebgl) {
    return { clearAtlas: () => {}, dispose: () => {} };
  }
  let webgl: WebglAddon | null = null;
  let reattachTried = false;

  const attach = () => {
    try {
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        try {
          addon.dispose(); // reverts to the DOM renderer immediately
        } catch {
          /* ignore */
        }
        webgl = null;
        // One attempt to recover the GPU (e.g. after a transient driver
        // reset). If it fails we simply stay on the DOM renderer.
        if (!reattachTried) {
          reattachTried = true;
          setTimeout(() => {
            attach();
            try {
              term.refresh(0, term.rows - 1);
            } catch {
              /* ignore */
            }
          }, 250);
        }
      });
      term.loadAddon(addon);
      webgl = addon;
    } catch {
      // WebGL unavailable (rare under Electron/Chromium) → DOM renderer.
      // Slower, but correct and never blank.
      webgl = null;
    }
  };
  attach();

  return {
    clearAtlas: () => {
      try {
        term.clearTextureAtlas();
      } catch {
        /* ignore */
      }
    },
    dispose: () => {
      try {
        webgl?.dispose();
      } catch {
        /* ignore */
      }
      webgl = null;
    },
  };
}
