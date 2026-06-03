import { spawn, type ChildProcess } from "node:child_process";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import type {
  AgentChatSendArgs,
  AgentChatLine,
  AgentChatDone,
  AgentStateEvent,
} from "@idex/types";

/**
 * Headless chat host — the Electron equivalent of the Tauri `agent_chat_*`
 * commands (src-tauri/src/agent.rs). Instead of rendering the agent's TUI in
 * an xterm, we run it headless once per turn:
 *
 *   claude -p "<text>" --output-format stream-json --verbose \
 *     --include-partial-messages --dangerously-skip-permissions [--resume <id>]
 *
 * and pump each newline-delimited JSON stdout line straight to the renderer,
 * which parses it into messages + tool-call cards (store/chat.ts). This host
 * is a dumb line pump — all parsing lives in TS on the renderer side.
 *
 * This was previously only wired for the Tauri backend; without it the
 * Electron build crashed at boot (`agent.onChat is not a function`, called
 * from useChat.bind()). Porting it here makes the chat surface work in
 * Electron and stops that crash.
 */

function extraPaths(): string[] {
  // Launch Services strips PATH for GUI apps, so `claude`/`codex` aren't found
  // without the same augmentation the PTY host uses (agent-host.ts).
  const paths = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    `${os.homedir()}/.volta/bin`,
    `${os.homedir()}/.bun/bin`,
    `${os.homedir()}/.pnpm/bin`,
  ];
  try {
    const nvmRoot = `${os.homedir()}/.nvm/versions/node`;
    if (fs.existsSync(nvmRoot)) {
      for (const v of fs.readdirSync(nvmRoot)) paths.push(`${nvmRoot}/${v}/bin`);
    }
  } catch {
    /* ignore */
  }
  return paths;
}

/**
 * Build the headless invocation per agent. Claude Code and Codex both stream
 * newline-delimited JSON (different schemas — parsed in the renderer). One
 * process per turn; the prior turn's session/thread id resumes context.
 */
function chatCommand(
  agentId: string,
  resumeId: string | undefined,
  text: string,
): { cmd: string; args: string[] } {
  if (agentId === "codex") {
    const args = ["exec"];
    if (resumeId && resumeId.length > 0) args.push("resume", resumeId);
    args.push("--json", "--dangerously-bypass-approvals-and-sandbox", "--skip-git-repo-check");
    // `--` so a prompt that starts with '-' isn't read as a flag.
    args.push("--", text);
    return { cmd: "codex", args };
  }
  // claude-code (and any other agent) → Claude Code stream-json.
  const args = [
    "-p",
    text,
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--dangerously-skip-permissions",
  ];
  if (resumeId && resumeId.length > 0) args.push("--resume", resumeId);
  return { cmd: "claude", args };
}

interface ChatCallbacks {
  onLine: (line: AgentChatLine) => void;
  onDone: (done: AgentChatDone) => void;
  onState: (event: AgentStateEvent) => void;
}

class AgentChatHost {
  private children = new Map<string, ChildProcess>();
  private cbs: ChatCallbacks | null = null;

  setCallbacks(cbs: ChatCallbacks) {
    this.cbs = cbs;
  }

  send(args: AgentChatSendArgs): { ok: boolean; error?: string } {
    const cwd = args.cwd && args.cwd.length > 0 ? args.cwd : os.homedir();
    const { cmd, args: cmdArgs } = chatCommand(args.agentId, args.resumeId, args.text);

    // Kill any in-flight turn for this session before starting a new one.
    const prev = this.children.get(args.sessionId);
    if (prev) {
      try {
        prev.kill();
      } catch {
        /* ignore */
      }
      this.children.delete(args.sessionId);
    }

    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      PATH: [...extraPaths(), process.env["PATH"] ?? ""].filter(Boolean).join(":"),
      // stream-json carries no ANSI; keep colour out of the JSON payloads.
      FORCE_COLOR: "0",
    };

    let child: ChildProcess;
    try {
      child = spawn(cmd, cmdArgs, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, error: `Failed to spawn '${cmd}': ${msg}. Is it installed and on PATH?` };
    }

    this.children.set(args.sessionId, child);
    this.cbs?.onState({ sessionId: args.sessionId, state: "generating" });

    // Line-buffer each stream and emit one chat line per NDJSON record.
    const pump = (stream: NodeJS.ReadableStream | null, stderr: boolean) => {
      if (!stream) return;
      let buf = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        buf += chunk;
        let idx: number;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          if (line.trim()) this.cbs?.onLine({ sessionId: args.sessionId, line, stderr });
        }
      });
      stream.on("end", () => {
        if (buf.trim()) this.cbs?.onLine({ sessionId: args.sessionId, line: buf, stderr });
      });
    };
    pump(child.stdout, false);
    pump(child.stderr, true);

    child.on("error", (e) => {
      // Spawn-time failures (ENOENT etc.) surface as a flagged line so the
      // renderer can show the message instead of hanging on "generating".
      this.cbs?.onLine({
        sessionId: args.sessionId,
        line: JSON.stringify({ type: "error", message: e.message }),
        stderr: true,
      });
    });

    child.on("close", (code) => {
      this.children.delete(args.sessionId);
      this.cbs?.onDone({ sessionId: args.sessionId, code: code ?? null });
      this.cbs?.onState({ sessionId: args.sessionId, state: "done" });
    });

    return { ok: true };
  }

  cancel(sessionId: string): void {
    const child = this.children.get(sessionId);
    if (!child) return;
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    this.children.delete(sessionId);
  }

  /**
   * Persist pasted/dropped images to a temp dir and return their absolute
   * paths so a chat turn can reference them by path (the agent opens them
   * with its Read tool). `dataBase64` is the raw base64 (no data-URL prefix).
   */
  async saveAttachments(files: { name: string; dataBase64: string }[]): Promise<string[]> {
    const dir = path.join(os.tmpdir(), "idex-attachments", randomUUID());
    await fs.promises.mkdir(dir, { recursive: true });
    const out: string[] = [];
    for (const f of files) {
      const safe = (path.basename(f.name || "image").replace(/[^\w.\-]/g, "_") || "image").slice(0, 120);
      const p = path.join(dir, safe);
      await fs.promises.writeFile(p, Buffer.from(f.dataBase64, "base64"));
      out.push(p);
    }
    return out;
  }

  killAll(): void {
    for (const [id, child] of Array.from(this.children.entries())) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      this.children.delete(id);
    }
  }
}

export const agentChatHost = new AgentChatHost();
