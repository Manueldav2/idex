import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Bot,
  Check,
  ChevronRight,
  FileText,
  Globe,
  ListTodo,
  Loader2,
  Search,
  Square,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import type { SessionData } from "@/store/agent";
import { useAgent } from "@/store/agent";
import { useChat, type ChatItem } from "@/store/chat";
import { Markdown } from "./Markdown";

interface Props {
  data: SessionData;
  active: boolean;
}

/**
 * The headless chat surface. Renders the stream-json transcript — user
 * turns, streaming assistant messages, and live tool-call cards — with a
 * composer at the bottom. No xterm, no PTY: just structured messages.
 */
export function ChatView({ data, active }: Props) {
  const sessionId = data.session.id;
  const items = useChat((s) => s.bySession[sessionId]?.items ?? EMPTY_ITEMS);
  const commands = useChat((s) => s.commands);
  const generating = data.session.state === "generating";
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const atBottomRef = useRef(true);

  // Stick to bottom while new content streams, unless the user scrolled up.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [items]);

  useEffect(() => {
    if (active) taRef.current?.focus();
  }, [active]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const send = () => {
    const t = draft.trim();
    if (!t || generating) return;
    setDraft("");
    atBottomRef.current = true;
    void useChat.getState().send(sessionId, t);
  };

  return (
    <div className="absolute inset-0 flex flex-col" style={{ background: "var(--color-ink-0, #1e1e1e)" }}>
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="flex-1 overflow-y-auto"
      >
        <div className="mx-auto w-full max-w-[760px] px-5 py-6 space-y-4">
          {items.length === 0 && <EmptyState agent={data.session.agentId} />}
          {items.map((it) => (
            <Item key={it.id} item={it} />
          ))}
          {generating && <ThinkingDots />}
        </div>
      </div>

      <Composer
        value={draft}
        onChange={setDraft}
        onSend={send}
        onStop={() => useChat.getState().cancel(sessionId)}
        generating={generating}
        commands={data.session.agentId === "codex" ? CODEX_COMMANDS : commands}
        taRef={taRef}
      />
    </div>
  );
}

const EMPTY_ITEMS: ChatItem[] = [];

// Codex's slash commands (it doesn't expose them over the JSON stream the
// way Claude Code does, so we list the known set for the menu).
const CODEX_COMMANDS = [
  "init", "review", "diff", "status", "model", "approvals",
  "compact", "new", "mcp", "mention", "undo",
];

function Item({ item }: { item: ChatItem }) {
  if (item.kind === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm px-4 py-2.5 text-[14px] leading-relaxed text-white"
          style={{ background: "var(--color-accent, #3D7BFF)" }}>
          {item.text}
        </div>
      </div>
    );
  }
  if (item.kind === "assistant") {
    return (
      <div className="text-[14px] leading-relaxed text-text-primary">
        <Markdown text={item.text} />
        {item.streaming && <span className="ml-0.5 inline-block h-[1.05em] w-[2px] translate-y-[2px] animate-pulse bg-text-secondary align-middle" />}
      </div>
    );
  }
  if (item.kind === "tool") return <ToolCard item={item} />;
  return (
    <div className="flex items-start gap-2 rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-[13px] text-error">
      <X className="mt-0.5 size-4 shrink-0" />
      <span className="whitespace-pre-wrap break-words">{item.text}</span>
    </div>
  );
}

function ToolCard({ item }: { item: Extract<ChatItem, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);
  const Icon = toolIcon(item.name);
  const hasResult = Boolean(item.result && item.result.trim());
  return (
    <div className="rounded-xl border border-line bg-ink-1/60">
      <button
        onClick={() => hasResult && setOpen((v) => !v)}
        className="flex w-full items-center gap-2.5 px-3 py-2 text-left"
        style={{ cursor: hasResult ? "pointer" : "default" }}
      >
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-ink-2 text-text-secondary">
          <Icon className="size-3.5" strokeWidth={1.75} />
        </span>
        <span className="text-[13px] font-medium text-text-secondary">{toolVerb(item.name)}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-text-tertiary">
          {item.detail}
        </span>
        <StatusDot status={item.status} />
        {hasResult && (
          <ChevronRight
            className={`size-3.5 shrink-0 text-text-tertiary transition-transform ${open ? "rotate-90" : ""}`}
          />
        )}
      </button>
      {open && hasResult && (
        <pre className="max-h-64 overflow-auto border-t border-line px-3 py-2 font-mono text-[12px] leading-snug text-text-tertiary whitespace-pre-wrap break-words">
          {item.result!.slice(0, 4000)}
          {item.result!.length > 4000 ? "\n…(truncated)" : ""}
        </pre>
      )}
    </div>
  );
}

function StatusDot({ status }: { status: "running" | "done" | "error" }) {
  if (status === "running")
    return <Loader2 className="size-3.5 shrink-0 animate-spin text-accent" />;
  if (status === "error") return <X className="size-3.5 shrink-0 text-error" />;
  return <Check className="size-3.5 shrink-0 text-[#5EEAD4]" />;
}

function ThinkingDots() {
  return (
    <div className="flex items-center gap-1.5 text-text-tertiary">
      <Loader2 className="size-3.5 animate-spin" />
      <span className="text-[13px]">working…</span>
    </div>
  );
}

function EmptyState({ agent }: { agent: string }) {
  return (
    <div className="flex h-full min-h-[40vh] flex-col items-center justify-center text-center text-text-tertiary">
      <Bot className="size-8 opacity-40" />
      <p className="mt-3 text-[15px] text-text-secondary">
        {agent === "claude-code" ? "Claude Code" : agent} is ready.
      </p>
      <p className="mt-1 text-[13px]">Ask it anything — tool calls show up live as it works.</p>
    </div>
  );
}

function Composer({
  value,
  onChange,
  onSend,
  onStop,
  generating,
  commands,
  taRef,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onStop: () => void;
  generating: boolean;
  commands: string[];
  taRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  // Auto-grow the textarea up to a cap.
  useLayoutEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [value, taRef]);

  // Slash-command autocomplete — a prefilled, keyboard-navigable menu like
  // the native CLIs. Typing "/" alone lists everything; "/rev" filters
  // (prefix matches first, then substring). ↑/↓ to move, ↵/Tab to insert.
  const slashMatch = /^\/(\S*)$/.exec(value);
  const query = slashMatch?.[1]?.toLowerCase() ?? null;
  const [dismissed, setDismissed] = useState(false);
  const [sel, setSel] = useState(0);
  useEffect(() => {
    setSel(0);
    if (query === null) setDismissed(false);
  }, [query]);
  const matches =
    query !== null && !dismissed
      ? [
          ...commands.filter((c) => c.toLowerCase().startsWith(query)),
          ...commands.filter(
            (c) => !c.toLowerCase().startsWith(query) && c.toLowerCase().includes(query),
          ),
        ].slice(0, 8)
      : [];
  const menuOpen = matches.length > 0;
  const complete = (cmd: string) => {
    onChange(`/${cmd} `);
    setDismissed(true);
    taRef.current?.focus();
  };

  return (
    <div className="border-t border-line px-5 py-3" style={{ background: "var(--color-ink-0, #1e1e1e)" }}>
      <div className="relative mx-auto w-full max-w-[760px]">
        {menuOpen && (
          <div className="absolute bottom-full left-0 mb-2 max-h-72 w-full overflow-auto rounded-xl border border-line bg-ink-1 py-1 shadow-[0_8px_32px_rgba(0,0,0,0.4)]">
            <div className="px-3 py-1 text-[11px] uppercase tracking-wider text-text-tertiary">
              Commands
            </div>
            {matches.map((cmd, idx) => (
              <button
                key={cmd}
                onMouseDown={(e) => {
                  e.preventDefault();
                  complete(cmd);
                }}
                onMouseEnter={() => setSel(idx)}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] ${
                  idx === sel ? "bg-white/[0.07]" : "hover:bg-white/[0.05]"
                }`}
              >
                <span className="font-mono text-accent">/{cmd}</span>
              </button>
            ))}
          </div>
        )}
        <div className="flex w-full items-end gap-2 rounded-2xl border border-line bg-ink-1 px-3 py-2 focus-within:border-accent/50">
        <textarea
          ref={taRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            // When the command menu is open, the arrows/Enter/Tab drive it.
            if (menuOpen) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSel((i) => Math.min(i + 1, matches.length - 1));
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setSel((i) => Math.max(i - 1, 0));
                return;
              }
              if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                e.preventDefault();
                complete(matches[sel] ?? matches[0]!);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setDismissed(true);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              onSend();
            }
          }}
          rows={1}
          placeholder="Message the agent…  (/ for commands)"
          className="max-h-[200px] flex-1 resize-none bg-transparent py-1 text-[14px] leading-relaxed text-text-primary outline-none placeholder:text-text-tertiary"
        />
        {generating ? (
          <button
            onClick={onStop}
            title="Stop"
            className="press-feedback flex size-8 shrink-0 items-center justify-center rounded-full bg-ink-2 text-text-secondary hover:text-text-primary"
          >
            <Square className="size-3.5" fill="currentColor" strokeWidth={0} />
          </button>
        ) : (
          <button
            onClick={onSend}
            disabled={!value.trim()}
            title="Send"
            className="press-feedback flex size-8 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-40"
            style={{ background: "var(--color-accent, #3D7BFF)" }}
          >
            <ArrowUp className="size-4" strokeWidth={2.25} />
          </button>
        )}
        </div>
      </div>
    </div>
  );
}

function toolIcon(name: string) {
  switch (name) {
    case "Read":
    case "Edit":
    case "Write":
    case "NotebookEdit":
      return FileText;
    case "Bash":
      return Terminal;
    case "Grep":
    case "Glob":
      return Search;
    case "WebSearch":
    case "WebFetch":
      return Globe;
    case "Task":
      return Bot;
    case "TodoWrite":
      return ListTodo;
    default:
      return Wrench;
  }
}

function toolVerb(name: string): string {
  switch (name) {
    case "Read": return "Read";
    case "Edit": return "Edited";
    case "Write": return "Wrote";
    case "NotebookEdit": return "Edited notebook";
    case "Bash": return "Ran";
    case "Grep":
    case "Glob": return "Searched";
    case "WebSearch": return "Searched the web";
    case "WebFetch": return "Fetched";
    case "Task": return "Delegated";
    case "TodoWrite": return "Updated plan";
    default: return name;
  }
}
