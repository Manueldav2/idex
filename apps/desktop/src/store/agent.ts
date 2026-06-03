import { create } from "zustand";
import type { AgentId, AgentState, ContextEvent, Session, SessionMode } from "@idex/types";
import { ipc } from "@/lib/ipc";
import { useFeed } from "./feed";
import { useSettings } from "./settings";

function agentDisplayName(agentId: AgentId): string {
  switch (agentId) {
    case "claude-code": return "Claude Code";
    case "codex": return "Codex";
    case "freebuff": return "Freebuff";
    case "codebuff": return "Codebuff";
    default: return "Agent";
  }
}

function sessionLabel(agentId: AgentId, cwd: string): string {
  const seg = cwd ? cwd.split("/").filter(Boolean).slice(-1)[0] ?? "" : "";
  const name = agentDisplayName(agentId);
  return seg ? `${name} · ${seg}` : name;
}

export interface SessionData {
  session: Session;
  events: ContextEvent[];
  lastError: string | null;
}

interface AgentStore {
  sessions: Record<string, SessionData>;
  order: string[];
  activeId: string | null;
  /** Last spawn/creation error, surfaced in the cockpit as a banner. Cleared
   *  when the user creates a session successfully or dismisses it. */
  globalError: string | null;

  bindStreams: () => () => void;

  /** Create a new session + return its id. Also becomes the active session. */
  createSession: (opts?: { agentId?: AgentId; cwd?: string; mode?: SessionMode }) => Promise<{ ok: boolean; error?: string; id?: string }>;
  /** Switch active session. */
  setActive: (id: string) => void;
  /** Kill and remove a session. */
  closeSession: (id: string) => Promise<void>;

  /** Send a user prompt to the active session. */
  sendToActive: (text: string) => Promise<void>;
  /** Record a user_input event against a session. */
  pushUserEvent: (sessionId: string, text: string) => void;
  /** Append any ContextEvent (used by the chat parser to feed the curator
   *  agent text + the tools the agent actually invoked). */
  pushEvent: (sessionId: string, evt: ContextEvent) => void;

  /** Clear the current globalError (user dismissed the banner). */
  clearGlobalError: () => void;

  /** Derived helpers */
  getActive: () => SessionData | null;
  getActiveState: () => AgentState;
}

export const useAgent = create<AgentStore>((set, get) => ({
  sessions: {},
  order: [],
  activeId: null,
  globalError: null,

  bindStreams() {
    const offState = ipc().agent.onState((event) => {
      set((s) => {
        const existing = s.sessions[event.sessionId];
        if (!existing) return s;
        const updated: SessionData = {
          ...existing,
          session: { ...existing.session, state: event.state },
        };
        if (event.state === "done") {
          const lastChunk = [...existing.events].reverse().find((e) => e.kind === "agent_chunk");
          if (lastChunk && "text" in lastChunk) {
            updated.events = [
              ...existing.events,
              { kind: "agent_done" as const, text: lastChunk.text, ts: Date.now() },
            ];
          }
          // Clear any stale error from a previous turn once the agent
          // completes cleanly — don't leave a red banner hanging around
          // after the next prompt succeeds.
          updated.lastError = null;
        } else if (event.state === "error") {
          // Surface session-level failures in the UI. Without this the
          // cockpit banner only reacts to spawn-time errors (globalError)
          // and a mid-session PTY death disappears silently.
          updated.lastError =
            existing.lastError ??
            `${existing.session.agentId} session stopped unexpectedly.`;
        }
        return { sessions: { ...s.sessions, [event.sessionId]: updated } };
      });
    });
    const offOutput = ipc().agent.onOutput((chunk) => {
      if (!chunk.clean.trim()) return;
      set((s) => {
        const existing = s.sessions[chunk.sessionId];
        if (!existing) return s;
        const evt: ContextEvent = {
          kind: "agent_chunk",
          text: chunk.clean,
          ts: chunk.ts,
        };
        const updated: SessionData = {
          ...existing,
          events: [...existing.events, evt].slice(-200),
        };
        return { sessions: { ...s.sessions, [chunk.sessionId]: updated } };
      });
    });
    return () => {
      offState();
      offOutput();
    };
  },

  async createSession(opts = {}) {
    // Honour the Settings → Primary coding agent selection by default.
    // Without this, switching the agent in Settings only affected
    // external-agent launches; new tabs in the cockpit kept spawning
    // Claude Code regardless of the user's choice.
    const agentId: AgentId =
      opts.agentId ?? useSettings.getState().config.selectedAgent ?? "claude-code";
    // Default the spawn directory to whatever workspace the user has
    // currently open. Without this, every new session was rooting Claude
    // in $HOME — so "⌘T to start working on this project" opened the
    // agent nowhere near the files. Falling back to empty string lets
    // the main process decide (its default is $HOME, reasonable for
    // "I have no workspace open" first-launch).
    const cwd = opts.cwd ?? useSettings.getState().config.workspacePath ?? "";

    // Chat (headless) sessions are purely logical — no PTY is spawned here.
    // The `claude --print stream-json` process is started per turn by the
    // chat store when the user sends a message. So we just register the
    // session locally and make it active.
    //
    // The surface defaults to the user's `agentSurface` preference
    // ("terminal" — the embedded xterm — out of the box), so ⌘T / new tabs
    // bring the agent's real TUI back inline. An explicit opts.mode (e.g.
    // the tab-strip toggle) always wins.
    const mode: SessionMode =
      opts.mode ?? useSettings.getState().config.agentSurface ?? "terminal";
    if (mode === "chat") {
      const id = crypto.randomUUID();
      const session: Session = {
        id,
        agentId,
        cwd,
        label: sessionLabel(agentId, cwd),
        state: "idle",
        createdAt: Date.now(),
        mode: "chat",
      };
      set((s) => ({
        sessions: { ...s.sessions, [id]: { session, events: [], lastError: null } },
        order: [...s.order, id],
        activeId: id,
        globalError: null,
      }));
      return { ok: true, id };
    }

    const r = await ipc().agent.spawn({ agentId, cwd });
    if (!r.ok || !r.session) {
      // Surface the failure so Cockpit can render a proper banner instead
      // of silently dropping (which left users without the CLI installed
      // staring at an empty screen).
      set({ globalError: r.error ?? `Could not start ${agentId}. Is it on your PATH?` });
      return { ok: false, error: r.error };
    }
    const session = r.session;
    set((s) => ({
      sessions: {
        ...s.sessions,
        [session.id]: { session, events: [], lastError: null },
      },
      order: [...s.order, session.id],
      activeId: session.id,
      globalError: null,
    }));
    return { ok: true, id: session.id };
  },

  clearGlobalError() {
    set({ globalError: null });
  },

  setActive(id) {
    if (!get().sessions[id]) return;
    set({ activeId: id });
  },

  async closeSession(id) {
    // Cancel an in-flight chat turn (no-op for terminal sessions) and kill
    // any PTY (no-op for chat sessions). Both are safe to call either way.
    try { await ipc().agent.chatCancel(id); } catch { /* ignore */ }
    await ipc().agent.kill(id);
    set((s) => {
      const { [id]: _removed, ...rest } = s.sessions;
      const newOrder = s.order.filter((x) => x !== id);
      const newActive =
        s.activeId === id ? newOrder[newOrder.length - 1] ?? null : s.activeId;
      return { sessions: rest, order: newOrder, activeId: newActive };
    });
  },

  async sendToActive(text) {
    const t = text.trim();
    if (!t) return;
    const active = get().activeId;
    if (!active) return;
    get().pushUserEvent(active, t);
    set((s) => {
      const existing = s.sessions[active];
      if (!existing) return s;
      return {
        sessions: {
          ...s.sessions,
          [active]: { ...existing, session: { ...existing.session, state: "generating" } },
        },
      };
    });
    // Core IDEX loop: every send hands the screen to the curated feed.
    // Agent finishing flips it back via the dwell-guarded collapse in
    // feed.bindToAgent.
    useFeed.getState().setState("expanded");
    useFeed.getState().refresh(active);
    await ipc().agent.input({ sessionId: active, text: `${t}\r` });
  },

  pushUserEvent(sessionId, text) {
    get().pushEvent(sessionId, { kind: "user_input", text, ts: Date.now() });
  },

  pushEvent(sessionId, evt) {
    set((s) => {
      const existing = s.sessions[sessionId];
      if (!existing) return s;
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...existing,
            events: [...existing.events, evt].slice(-200),
          },
        },
      };
    });
  },

  getActive() {
    const { activeId, sessions } = get();
    return activeId ? sessions[activeId] ?? null : null;
  },

  getActiveState() {
    return get().getActive()?.session.state ?? "idle";
  },
}));
