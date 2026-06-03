import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Bot,
  Check,
  ChevronRight,
  FileText,
  Globe,
  ImagePlus,
  ListTodo,
  Loader2,
  Search,
  Slash,
  Square,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import type { SessionData } from "@/store/agent";
import { useAgent } from "@/store/agent";
import { useChat, type Attachment, type ChatItem } from "@/store/chat";
import { Markdown } from "./Markdown";

let _attId = 0;

/** Read image Files into Attachments (data URLs for preview + base64 send). */
function filesToAttachments(files: Iterable<File>): Promise<Attachment[]> {
  const imgs = Array.from(files).filter((f) => f.type.startsWith("image/"));
  return Promise.all(
    imgs.map(
      (file) =>
        new Promise<Attachment>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () =>
            resolve({
              id: `att-${_attId++}`,
              name: file.name || `pasted-${Date.now()}.png`,
              mime: file.type || "image/png",
              dataUrl: String(reader.result),
            });
          reader.onerror = () => reject(reader.error ?? new Error("read failed"));
          reader.readAsDataURL(file);
        }),
    ),
  );
}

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
  const [attachments, setAttachments] = useState<Attachment[]>([]);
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
    if ((!t && attachments.length === 0) || generating) return;
    const atts = attachments;
    setDraft("");
    setAttachments([]);
    atBottomRef.current = true;
    void useChat.getState().send(sessionId, t, atts);
  };

  const addFiles = (files: Iterable<File>) => {
    void filesToAttachments(files).then((next) => {
      if (next.length) setAttachments((prev) => [...prev, ...next]);
    });
  };

  const removeAttachment = (id: string) =>
    setAttachments((prev) => prev.filter((a) => a.id !== id));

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
        attachments={attachments}
        onAddFiles={addFiles}
        onRemoveAttachment={removeAttachment}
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
    const hasImages = Boolean(item.images?.length);
    return (
      <div className="flex justify-end">
        <div className="flex max-w-[85%] flex-col items-end gap-1.5">
          {hasImages && (
            <div className="flex flex-wrap justify-end gap-1.5">
              {item.images!.map((img, i) => (
                <img
                  key={i}
                  src={img.src}
                  alt={img.name}
                  className="max-h-44 max-w-[220px] rounded-xl border border-white/10 object-cover"
                />
              ))}
            </div>
          )}
          {item.text && (
            <div
              className="whitespace-pre-wrap break-words rounded-2xl rounded-br-sm px-4 py-2.5 text-[14px] leading-relaxed text-white"
              style={{ background: "var(--color-accent, #3D7BFF)" }}
            >
              {item.text}
            </div>
          )}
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
  attachments,
  onAddFiles,
  onRemoveAttachment,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onStop: () => void;
  generating: boolean;
  commands: string[];
  taRef: React.RefObject<HTMLTextAreaElement | null>;
  attachments: Attachment[];
  onAddFiles: (files: Iterable<File>) => void;
  onRemoveAttachment: (id: string) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  // Caret position — the slash menu keys off the text *before* the caret,
  // so a command is recognized while you edit it even with args trailing.
  const [caret, setCaret] = useState(0);

  // Auto-grow the textarea up to a cap.
  useLayoutEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [value, taRef]);

  // Slash-command autocomplete — a prefilled, keyboard-navigable menu like
  // the native CLIs. The menu keys off the slice *before* the caret: it's
  // open whenever that slice is a single "/word" (no spaces yet), so it
  // works on a bare "/rev" AND on "/rev│ look at auth" with arguments after
  // the caret. ↑/↓ to move, ↵/Tab to insert (preserving the arguments).
  const before = value.slice(0, caret);
  const slashMatch = /^\/(\S*)$/.exec(before);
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

  // Insert the chosen command for the first token, keeping anything the
  // user already typed after it (the arguments) intact.
  const complete = (cmd: string) => {
    // Swap the whole leading "/token" for the chosen command, keeping any
    // arguments the user already typed after it.
    const rest = value.replace(/^\/\S*/, "").replace(/^\s+/, "");
    onChange(`/${cmd} ${rest}`);
    setDismissed(true);
    const pos = cmd.length + 2; // caret right after "/cmd "
    requestAnimationFrame(() => {
      const el = taRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(pos, pos);
        setCaret(pos);
      }
    });
  };

  // The whole message runs as a command when its first token is a known
  // "/command" — surface that so it's clear it fires even with text after.
  const firstWord = /^\/(\S+)/.exec(value)?.[1];
  const activeCommand =
    firstWord && commands.some((c) => c.toLowerCase() === firstWord.toLowerCase())
      ? firstWord
      : null;

  const syncCaret = (el: HTMLTextAreaElement) => setCaret(el.selectionStart ?? 0);

  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const it of Array.from(items)) {
      if (it.kind === "file" && it.type.startsWith("image/")) {
        const f = it.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) {
      e.preventDefault();
      onAddFiles(files);
    }
  };

  const canSend = Boolean(value.trim()) || attachments.length > 0;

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

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) onAddFiles(e.target.files);
            e.target.value = "";
          }}
        />

        <div
          onDragOver={(e) => {
            if (Array.from(e.dataTransfer.types).includes("Files")) {
              e.preventDefault();
              setDragOver(true);
            }
          }}
          onDragLeave={(e) => {
            // Ignore leave events bubbling from children.
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setDragOver(false);
          }}
          onDrop={(e) => {
            if (e.dataTransfer.files?.length) {
              e.preventDefault();
              setDragOver(false);
              onAddFiles(e.dataTransfer.files);
            }
          }}
          className={`flex w-full flex-col gap-2 rounded-2xl border bg-ink-1 px-3 py-2 transition-colors ${
            dragOver ? "border-accent ring-1 ring-accent/40" : "border-line focus-within:border-accent/50"
          }`}
        >
          {activeCommand && !menuOpen && (
            <div className="flex items-center gap-1.5 px-1 text-[11.5px] text-text-tertiary">
              <Slash className="size-3 text-accent" strokeWidth={2.25} />
              <span>
                Runs the <span className="font-mono text-accent">/{activeCommand}</span> command
                {value.trim().length > activeCommand.length + 1 ? " with your text" : ""}
              </span>
            </div>
          )}

          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 px-0.5 pt-0.5">
              {attachments.map((a) => (
                <div
                  key={a.id}
                  className="group relative size-16 overflow-hidden rounded-lg border border-line bg-ink-2"
                  title={a.name}
                >
                  <img src={a.dataUrl} alt={a.name} className="size-full object-cover" />
                  <button
                    onClick={() => onRemoveAttachment(a.id)}
                    title="Remove"
                    className="absolute right-0.5 top-0.5 flex size-4 items-center justify-center rounded-full bg-black/70 text-white opacity-0 transition-opacity group-hover:opacity-100"
                  >
                    <X className="size-3" strokeWidth={2.5} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex w-full items-end gap-2">
            <button
              onClick={() => fileInputRef.current?.click()}
              title="Attach image"
              className="press-feedback mb-0.5 flex size-8 shrink-0 items-center justify-center rounded-full text-text-tertiary hover:bg-white/[0.06] hover:text-text-secondary"
            >
              <ImagePlus className="size-[18px]" strokeWidth={1.9} />
            </button>
            <textarea
              ref={taRef}
              value={value}
              onChange={(e) => {
                onChange(e.target.value);
                setCaret(e.target.selectionStart ?? e.target.value.length);
              }}
              onSelect={(e) => syncCaret(e.currentTarget)}
              onClick={(e) => syncCaret(e.currentTarget)}
              onKeyUp={(e) => syncCaret(e.currentTarget)}
              onPaste={onPaste}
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
              placeholder="Message the agent…  (/ for commands, paste or drop an image)"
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
                disabled={!canSend}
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
