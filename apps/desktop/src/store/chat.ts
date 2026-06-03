import { create } from "zustand";
import type { AgentId, ContextEvent } from "@idex/types";
import { ipc } from "@/lib/ipc";
import { useAgent } from "./agent";
import { useFeed } from "./feed";

/**
 * Headless chat store. Consumes the raw Claude Code stream-json lines
 * (emitted line-by-line from the Rust `agent_chat_send` command) and turns
 * them into a renderable transcript: user messages, streaming assistant
 * messages, and tool-call cards (Perplexity-style "reading / searching /
 * running" with a result). No terminal emulator is involved.
 *
 * It also forwards the assistant text AND the tools Claude actually invoked
 * into the agent store's ContextEvent stream, so the curator's feed is
 * grounded in what the agent is genuinely doing — not just keywords.
 */

/** An image the user is attaching to a turn (paste / drop / file pick). */
export interface Attachment {
  id: string;
  /** Original filename, used for the on-disk temp file. */
  name: string;
  /** MIME type, e.g. "image/png". */
  mime: string;
  /** `data:<mime>;base64,…` — used for the in-chat thumbnail preview. */
  dataUrl: string;
}

export type ChatItem =
  | {
      kind: "user";
      id: string;
      text: string;
      ts: number;
      /** Thumbnails to render with the message (data URLs). */
      images?: { src: string; name: string }[];
    }
  | { kind: "assistant"; id: string; text: string; ts: number; streaming: boolean; srcId?: string }
  | {
      kind: "tool";
      id: string;
      toolId: string;
      name: string;
      detail: string;
      input: Record<string, unknown>;
      status: "running" | "done" | "error";
      result?: string;
      ts: number;
    }
  | { kind: "error"; id: string; text: string; ts: number };

interface SessionChat {
  items: ChatItem[];
  /** The agent's own session/thread id (Claude session_id or Codex
   *  thread_id), passed back for --resume / `exec resume` next turn. */
  claudeSessionId: string | null;
  /** The assistant item currently receiving streamed text deltas. */
  liveAssistantId: string | null;
  /** Codex turn counter — item ids ("item_0") repeat per turn, so we
   *  namespace them by turn to avoid cross-turn collisions. */
  codexTurn: number;
}

interface ChatStore {
  bySession: Record<string, SessionChat>;
  /** Slash commands the agent exposes (from the init event) — used for
   *  composer autocomplete so all your commands/skills are discoverable. */
  commands: string[];
  bind: () => () => void;
  send: (sessionId: string, text: string, attachments?: Attachment[]) => Promise<void>;
  cancel: (sessionId: string) => void;
  ingestLine: (sessionId: string, line: string, isStderr: boolean) => void;
  ingestDone: (sessionId: string) => void;
  chatOf: (sessionId: string) => SessionChat;
}

const EMPTY: SessionChat = {
  items: [],
  claudeSessionId: null,
  liveAssistantId: null,
  codexTurn: 0,
};

let _idc = 0;
const nid = (p: string): string => `${p}-${_idc++}`;

/** Drop the `data:<mime>;base64,` prefix, leaving the raw base64 payload. */
function stripDataUrl(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

/** Human-readable one-liner for a tool's input — also the curator signal. */
function toolDetail(name: string, input: Record<string, unknown>): string {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  switch (name) {
    case "Read":
    case "Edit":
    case "Write":
    case "NotebookEdit":
      return str(input.file_path) || str(input.path) || str(input.notebook_path);
    case "Bash":
      return str(input.command);
    case "Grep":
    case "Glob":
      return str(input.pattern);
    case "WebSearch":
      return str(input.query);
    case "WebFetch":
      return str(input.url);
    case "Task":
      return str(input.description) || str(input.prompt).slice(0, 80);
    case "TodoWrite":
      return "updating the plan";
    default: {
      try {
        const j = JSON.stringify(input);
        return j.length > 90 ? `${j.slice(0, 90)}…` : j;
      } catch {
        return "";
      }
    }
  }
}

/** Map a Codex item to a tool-card {name, detail, result}. */
function codexTool(
  item: Record<string, unknown>,
  itype: string,
): { name: string; detail: string; result: string } {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  switch (itype) {
    case "command_execution":
      return { name: "Bash", detail: str(item.command), result: str(item.aggregated_output) };
    case "file_change": {
      const changes = Array.isArray(item.changes) ? (item.changes as Array<Record<string, unknown>>) : [];
      const paths = changes.map((c) => str(c.path)).filter(Boolean).join(", ");
      return { name: "Edit", detail: paths || "file changes", result: "" };
    }
    case "mcp_tool_call":
      return {
        name: str(item.tool) || str(item.server) || "MCP",
        detail: safeJson(item.arguments ?? item.args ?? {}),
        result: str(item.result),
      };
    case "web_search":
      return { name: "WebSearch", detail: str(item.query), result: "" };
    case "todo_list":
      return { name: "TodoWrite", detail: "updating the plan", result: "" };
    default:
      return { name: itype || "tool", detail: safeJson(item).slice(0, 90), result: "" };
  }
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v);
  } catch {
    return "";
  }
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c) =>
        c && typeof c === "object" && "text" in c
          ? String((c as { text?: unknown }).text ?? "")
          : "",
      )
      .join("");
  }
  return "";
}

export const useChat = create<ChatStore>((set, get) => ({
  bySession: {},
  commands: [],

  bind() {
    // Defensive: App.tsx calls this unconditionally on mount, so a backend
    // that hasn't wired the chat IPC must never crash the whole app at boot
    // (this is exactly what `agent.onChat is not a function` did on Electron
    // before the chat host was ported). Degrade to a no-op instead.
    const a = ipc().agent;
    if (typeof a.onChat !== "function" || typeof a.onChatDone !== "function") {
      console.warn("[idex] chat IPC unavailable on this backend; chat surface disabled");
      return () => {};
    }
    const offChat = a.onChat((evt) => {
      get().ingestLine(evt.sessionId, evt.line, evt.stderr);
    });
    const offDone = a.onChatDone((evt) => {
      get().ingestDone(evt.sessionId);
    });
    return () => {
      offChat();
      offDone();
    };
  },

  chatOf(sessionId) {
    return get().bySession[sessionId] ?? EMPTY;
  },

  async send(sessionId, text, attachments) {
    const t = text.trim();
    const atts = attachments ?? [];
    if (!t && atts.length === 0) return;
    const sd = useAgent.getState().sessions[sessionId];
    if (!sd) return;
    const cur = get().bySession[sessionId] ?? { ...EMPTY };

    const images = atts.map((a) => ({ src: a.dataUrl, name: a.name }));
    set((s) => ({
      bySession: {
        ...s.bySession,
        [sessionId]: {
          ...cur,
          items: [
            ...cur.items,
            {
              kind: "user",
              id: nid("u"),
              text: t,
              ts: Date.now(),
              images: images.length ? images : undefined,
            },
          ],
          liveAssistantId: null,
        },
      },
    }));

    // Persist any attached images to disk and reference them by path in
    // the prompt, so the agent opens them with its Read tool. We keep the
    // visible message clean (just the user's words + thumbnails) and only
    // append the paths to the text the CLI actually receives. A save
    // failure is non-fatal: we degrade to a text-only turn and say so.
    let promptText = t;
    if (atts.length > 0) {
      try {
        const files = atts.map((a) => ({ name: a.name, dataBase64: stripDataUrl(a.dataUrl) }));
        const paths = (await ipc().agent.saveAttachments(files)) ?? [];
        if (paths.length > 0) {
          const noun = paths.length > 1 ? "images" : "image";
          const them = paths.length > 1 ? "them" : "it";
          const list = paths.map((p) => `- ${p}`).join("\n");
          promptText = `${t}${t ? "\n\n" : ""}[The user attached ${paths.length} ${noun}. View ${them} with the Read tool:]\n${list}`;
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        set((s) => {
          const c = s.bySession[sessionId] ?? { ...EMPTY };
          return {
            bySession: {
              ...s.bySession,
              [sessionId]: {
                ...c,
                items: [...c.items, { kind: "error", id: nid("e"), text: `Couldn't attach image: ${msg}`, ts: Date.now() }],
              },
            },
          };
        });
      }
    }

    // Feed the curator + run the core IDEX loop (expand feed, curate).
    useAgent.getState().pushUserEvent(sessionId, t || "(shared an image)");
    useAgent.getState().setActive(sessionId);
    useAgent.setState((s) => {
      const ex = s.sessions[sessionId];
      if (!ex) return s;
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: { ...ex, session: { ...ex.session, state: "generating" }, lastError: null },
        },
      };
    });
    useFeed.getState().setState("expanded");
    useFeed.getState().refresh(sessionId);

    try {
      await ipc().agent.chatSend({
        sessionId,
        agentId: sd.session.agentId as AgentId,
        cwd: sd.session.cwd || undefined,
        resumeId: cur.claudeSessionId || undefined,
        text: promptText,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      set((s) => {
        const c = s.bySession[sessionId] ?? { ...EMPTY };
        return {
          bySession: {
            ...s.bySession,
            [sessionId]: {
              ...c,
              items: [...c.items, { kind: "error", id: nid("e"), text: msg, ts: Date.now() }],
            },
          },
        };
      });
    }
  },

  cancel(sessionId) {
    void ipc().agent.chatCancel(sessionId).catch(() => {});
    const cur = get().bySession[sessionId];
    if (cur?.liveAssistantId) {
      set((s) => ({
        bySession: {
          ...s.bySession,
          [sessionId]: {
            ...cur,
            items: cur.items.map((it) =>
              it.id === cur.liveAssistantId && it.kind === "assistant"
                ? { ...it, streaming: false }
                : it,
            ),
            liveAssistantId: null,
          },
        },
      }));
    }
  },

  ingestLine(sessionId, line, isStderr) {
    if (isStderr) return; // stderr is mostly progress/warnings; ignore
    let evt: Record<string, unknown>;
    try {
      evt = JSON.parse(line);
    } catch {
      return;
    }

    const cur = get().bySession[sessionId] ?? { ...EMPTY };
    let items = [...cur.items];
    let claudeSessionId = cur.claudeSessionId;
    let liveAssistantId = cur.liveAssistantId;
    let codexTurn = cur.codexTurn;
    const ctx: ContextEvent[] = [];

    const patch = (id: string, p: Partial<ChatItem>) => {
      items = items.map((it) => (it.id === id ? ({ ...it, ...p } as ChatItem) : it));
    };

    const type = evt.type as string;

    // ── Codex JSONL (codex exec --json): thread.* / turn.* / item.* ──
    if (
      type.startsWith("thread.") ||
      type.startsWith("turn.") ||
      type.startsWith("item.")
    ) {
      if (type === "thread.started") {
        const tid = (evt as { thread_id?: string }).thread_id;
        if (typeof tid === "string") claudeSessionId = tid;
      } else if (type === "turn.started") {
        codexTurn += 1;
        liveAssistantId = null;
      } else if (type === "turn.completed") {
        if (liveAssistantId) patch(liveAssistantId, { streaming: false });
        liveAssistantId = null;
      } else {
        // item.started | item.updated | item.completed
        const item = (evt as { item?: Record<string, unknown> }).item ?? {};
        const completed = type === "item.completed";
        // item ids ("item_0") repeat per turn, so namespace by turn.
        const key = `cx${codexTurn}_${String(item.id ?? nid("ci"))}`;
        const itype = String(item.type ?? "");
        if (itype === "agent_message") {
          const text = String(item.text ?? "");
          const existing = items.find((x) => x.kind === "assistant" && x.srcId === key);
          if (existing) {
            patch(existing.id, { text, streaming: !completed });
          } else {
            items = [
              ...items,
              { kind: "assistant", id: nid("a"), srcId: key, text, ts: Date.now(), streaming: !completed },
            ];
          }
          if (completed && text) ctx.push({ kind: "agent_chunk", text, ts: Date.now() });
        } else if (itype !== "reasoning" && itype !== "") {
          // command_execution / file_change / mcp_tool_call / web_search …
          const t = codexTool(item, itype);
          const status: "running" | "done" | "error" =
            item.status === "failed" || item.exit_code === 1
              ? "error"
              : completed
                ? "done"
                : "running";
          const existing = items.find((x) => x.kind === "tool" && x.toolId === key) as
            | Extract<ChatItem, { kind: "tool" }>
            | undefined;
          if (existing) {
            patch(existing.id, {
              status,
              result: t.result || existing.result,
              detail: t.detail || existing.detail,
            });
          } else {
            items = [
              ...items,
              { kind: "tool", id: nid("t"), toolId: key, name: t.name, detail: t.detail, input: item, status, result: t.result, ts: Date.now() },
            ];
          }
          if (t.detail) {
            ctx.push({ kind: "agent_chunk", text: t.detail, ts: Date.now() });
            ctx.push({ kind: "agent_tool", tool: t.name, detail: t.detail, ts: Date.now() });
          }
        }
      }
    } else if (type === "system" && (evt as { subtype?: string }).subtype === "init") {
      const sid = (evt as { session_id?: string }).session_id;
      if (typeof sid === "string") claudeSessionId = sid;
      const sc = (evt as { slash_commands?: unknown }).slash_commands;
      if (Array.isArray(sc) && sc.length > 0 && get().commands.length === 0) {
        set({ commands: sc.filter((x): x is string => typeof x === "string") });
      }
    } else if (type === "stream_event") {
      const e = (evt as { event?: Record<string, unknown> }).event;
      const et = e?.type as string | undefined;
      if (et === "message_start") {
        const id = nid("a");
        items = [...items, { kind: "assistant", id, text: "", ts: Date.now(), streaming: true }];
        liveAssistantId = id;
      } else if (et === "content_block_delta") {
        const delta = (e as { delta?: { type?: string; text?: string } }).delta;
        if (delta?.type === "text_delta" && typeof delta.text === "string") {
          if (liveAssistantId) {
            const it = items.find((x) => x.id === liveAssistantId);
            if (it && it.kind === "assistant") patch(liveAssistantId, { text: it.text + delta.text });
          } else {
            const id = nid("a");
            items = [...items, { kind: "assistant", id, text: delta.text, ts: Date.now(), streaming: true }];
            liveAssistantId = id;
          }
        }
      } else if (et === "message_stop") {
        if (liveAssistantId) patch(liveAssistantId, { streaming: false });
      }
    } else if (type === "assistant") {
      const blocks = ((evt as { message?: { content?: unknown } }).message?.content ?? []) as Array<
        Record<string, unknown>
      >;
      const textParts = blocks
        .filter((b) => b.type === "text")
        .map((b) => String(b.text ?? ""))
        .join("");
      if (textParts) {
        if (liveAssistantId) {
          patch(liveAssistantId, { text: textParts, streaming: false });
        } else {
          items = [...items, { kind: "assistant", id: nid("a"), text: textParts, ts: Date.now(), streaming: false }];
        }
        ctx.push({ kind: "agent_chunk", text: textParts, ts: Date.now() });
      }
      liveAssistantId = null;
      for (const b of blocks) {
        if (b.type === "tool_use") {
          const name = String(b.name ?? "tool");
          const input = (b.input ?? {}) as Record<string, unknown>;
          const detail = toolDetail(name, input);
          const toolId = String(b.id ?? nid("tid"));
          if (!items.some((x) => x.kind === "tool" && x.toolId === toolId)) {
            items = [
              ...items,
              { kind: "tool", id: nid("t"), toolId, name, detail, input, status: "running", ts: Date.now() },
            ];
          }
          // Feed the curator what the agent is actually DOING. The tool
          // detail (search query, fetched URL, file/component name, command)
          // is high-signal context. Sent as agent_chunk so the existing
          // curator consumes it with no changes; also recorded structurally
          // as agent_tool for future weighting.
          if (detail) {
            ctx.push({ kind: "agent_chunk", text: detail, ts: Date.now() });
            ctx.push({ kind: "agent_tool", tool: name, detail, ts: Date.now() });
          }
        }
      }
    } else if (type === "user") {
      const blocks = ((evt as { message?: { content?: unknown } }).message?.content ?? []) as Array<
        Record<string, unknown>
      >;
      for (const b of blocks) {
        if (b.type === "tool_result") {
          const tid = String(b.tool_use_id ?? "");
          const it = items.find((x) => x.kind === "tool" && x.toolId === tid);
          if (it) {
            patch(it.id, {
              status: b.is_error ? "error" : "done",
              result: resultText(b.content),
            });
          }
        }
      }
    } else if (type === "result") {
      if (liveAssistantId) patch(liveAssistantId, { streaming: false });
      liveAssistantId = null;
    }

    set((s) => ({
      bySession: { ...s.bySession, [sessionId]: { items, claudeSessionId, liveAssistantId, codexTurn } },
    }));
    for (const ev of ctx) useAgent.getState().pushEvent(sessionId, ev);
  },

  ingestDone(sessionId) {
    const cur = get().bySession[sessionId];
    if (!cur) return;
    set((s) => ({
      bySession: {
        ...s.bySession,
        [sessionId]: {
          ...cur,
          liveAssistantId: null,
          items: cur.items.map((it) =>
            it.kind === "assistant" && it.streaming ? { ...it, streaming: false } : it,
          ),
        },
      },
    }));
  },
}));
