/**
 * @idex/types — shared type definitions across the IDEX monorepo.
 *
 * This package is the contract between:
 *   - apps/desktop/electron (Electron main process)
 *   - apps/desktop/src (React renderer)
 *   - packages/adapters (per-CLI agent adapters)
 *   - packages/curator (Curator pipeline)
 */

export type AgentId = "claude-code" | "codex" | "freebuff" | "codebuff" | "shell";

export type AgentState = "idle" | "spawning" | "generating" | "done" | "error" | "exited";

export interface AgentSpawnOptions {
  /** If provided, spawn with this session id. Otherwise main generates one. */
  sessionId?: string;
  agentId: AgentId;
  cwd: string;
  /** Environment variables to forward to the agent process. */
  env?: Record<string, string>;
  /** Optional display label for the session tab. */
  label?: string;
}

/**
 * How a session is surfaced. "terminal" = the legacy embedded xterm (PTY).
 * "chat" = the headless stream-json renderer (messages + tool-call cards),
 * which has no terminal emulator and therefore no rendering fragility.
 */
export type SessionMode = "terminal" | "chat";

export interface Session {
  id: string;
  agentId: AgentId;
  cwd: string;
  label: string;
  state: AgentState;
  createdAt: number;
  /** Defaults to "terminal" for back-compat; chat sessions set "chat". */
  mode?: SessionMode;
}

export interface AgentInput {
  sessionId: string;
  text: string;
}

export interface AgentResize {
  sessionId: string;
  cols: number;
  rows: number;
}

export interface AgentOutputChunk {
  sessionId: string;
  /** Raw output chunk including ANSI escapes. */
  raw: string;
  /** Cleaned text — ANSI stripped, normalized line endings. */
  clean: string;
  ts: number;
}

export interface AgentStateEvent {
  sessionId: string;
  state: AgentState;
}

/* ─────────────────────────────────────────── *
 * External (Terminal.app) agent launching     *
 * ─────────────────────────────────────────── */

export interface ExternalAgentLaunchOptions {
  agentId: AgentId;
  cwd: string;
  /** Optional pre-typed prompt to send into the agent immediately. */
  initialPrompt?: string;
}

export interface ExternalAgentLaunchResult {
  ok: boolean;
  /** macOS Terminal.app window id; we use it to bring the window forward. */
  windowId?: number;
  /** Friendly label shown on the IDEX session card. */
  label?: string;
  error?: string;
}

export type ContextEvent =
  | { kind: "user_input"; text: string; ts: number }
  | { kind: "agent_chunk"; text: string; ts: number }
  | { kind: "agent_done"; text: string; ts: number }
  | { kind: "agent_error"; error: string; ts: number }
  /**
   * A tool the agent actually invoked — the strongest possible signal of
   * what it's *doing* (files read, web searches, commands). `tool` is the
   * tool name (Read/Bash/WebSearch/Grep/Edit…); `detail` summarises the
   * input (path, query, command). The curator weights these heavily.
   */
  | { kind: "agent_tool"; tool: string; detail: string; ts: number };

/* ────────────────────────────────────────────────────────────── *
 * Headless chat streaming (stream-json) — raw line transport.     *
 * The Rust side emits one event per NDJSON stdout line; the        *
 * renderer parses Claude Code's stream-json into messages + tools. *
 * ────────────────────────────────────────────────────────────── */

export interface AgentChatSendArgs {
  /** Logical (idex) session id — stable across turns. */
  sessionId: string;
  agentId: AgentId;
  cwd?: string;
  /** The agent's own session id from a prior turn, for --resume. */
  resumeId?: string;
  text: string;
}

export interface AgentChatLine {
  sessionId: string;
  /** One raw NDJSON line from the agent CLI's stdout (or stderr). */
  line: string;
  stderr: boolean;
}

export interface AgentChatDone {
  sessionId: string;
  code: number | null;
}

/**
 * IPC channel names. Keep these as a single source of truth
 * for both main and renderer.
 */
export const IPC = {
  AGENT_SPAWN: "agent:spawn",
  AGENT_INPUT: "agent:input",
  AGENT_OUTPUT_STREAM: "agent:output:stream",
  AGENT_STATE: "agent:state",
  AGENT_KILL: "agent:kill",
  AGENT_RESIZE: "agent:resize",
  AGENT_INSTALL_CLI: "agent:install-cli",
  /**
   * Launch the agent CLI in the user's native Terminal.app instead of
   * embedding a PTY. The native terminal renders Claude Code with
   * Apple's text engine — perfect glyphs, no xterm font fights — at
   * the cost of being a separate window. IDEX itself stays a feed +
   * chrome shell.
   */
  AGENT_LAUNCH_EXTERNAL: "agent:launch-external",
  SESSION_LIST: "session:list",
  /** Run ripgrep across the active workspace and stream matches back. */
  WORKSPACE_SEARCH: "workspace:search",
  /** Cancel an in-flight workspace search by id. */
  WORKSPACE_SEARCH_CANCEL: "workspace:search-cancel",
  /** Read git status for the active workspace. */
  SCM_STATUS: "scm:status",
  /** Read the unified diff for one file. */
  SCM_DIFF: "scm:diff",
  /** Stage / unstage files. */
  SCM_STAGE: "scm:stage",
  /** Create a commit on the current branch. */
  SCM_COMMIT: "scm:commit",
  /** Run a generic git command (pull, push) — limited allowlist. */
  SCM_RUN: "scm:run",
  CONFIG_GET: "config:get",
  CONFIG_SET: "config:set",
  KEYCHAIN_GET: "keychain:get",
  KEYCHAIN_SET: "keychain:set",
  OPEN_EXTERNAL: "open:external",
  WORKSPACE_OPEN: "workspace:open",
  WORKSPACE_TREE: "workspace:tree",
  WORKSPACE_READ_FILE: "workspace:read-file",
  WORKSPACE_WRITE_FILE: "workspace:write-file",
  PROJECTS_CREATE_FOLDER: "projects:create-folder",
  COMPOSIO_CONNECT_X: "composio:connect-x",
  COMPOSIO_STATUS: "composio:status",
  /**
   * Headless chat (stream-json). Send/cancel a turn + persist attachments
   * (invoke), and the two streaming events the main process pushes back.
   * Implemented by electron/agent-chat.ts. The event channel names match
   * the Tauri bridge so store/chat.ts is backend-agnostic.
   */
  AGENT_CHAT_SEND: "agent:chat:send",
  AGENT_CHAT_CANCEL: "agent:chat:cancel",
  AGENT_SAVE_ATTACHMENTS: "agent:save-attachments",
  AGENT_CHAT_LINE: "agent:chat",
  AGENT_CHAT_DONE: "agent:chat:done",
} as const;

export type IpcChannel = (typeof IPC)[keyof typeof IPC];

/* ────────────────────────────────────────────────────────────── *
 * Card data model (Phase 2 lights up; defined here for sharing). *
 * ────────────────────────────────────────────────────────────── */

export interface CardMedia {
  kind: "image" | "video" | "gif";
  /**
   * For images: the image URL. For video/gif: the playable source
   * (mp4 or HLS .m3u8 — WebKit plays both natively in <video>). May be
   * empty for a video we only have a poster for, in which case the card
   * renders the poster with a play affordance.
   */
  url: string;
  /** Poster/thumbnail frame for video/gif (and optional preview for images). */
  poster?: string;
  alt?: string;
  width?: number;
  height?: number;
}

export interface CardAuthor {
  name: string;
  handle: string;
  avatarUrl?: string;
}

export interface OEmbedPayload {
  html: string;
  width?: number;
  height?: number;
}

export interface CardFallback {
  text: string;
  media?: CardMedia[];
  author: CardAuthor;
  /** ISO 8601 */
  createdAt: string;
}

/**
 * Real engagement numbers when the source returns them. Card.tsx uses
 * these to render the action bar — replies / retweets / likes / views —
 * with the actual values rather than derived guesses. Sources that don't
 * expose all of them (HN gives points; Reddit gives score + comments;
 * Bluesky gives like/repost/reply but no view) leave the unknown fields
 * undefined, and the renderer hides the number while keeping the icon.
 */
export interface CardMetrics {
  likes?: number;
  retweets?: number;
  replies?: number;
  views?: number;
}

export interface Card {
  id: string;
  source: "twitter" | "starter" | "ad" | "hackernews" | "reddit" | "bluesky" | "x";
  url: string;
  oembed: OEmbedPayload | null;
  fallback?: CardFallback;
  /** 1-line "Why you're seeing this" string from curator. */
  relevanceReason: string;
  /** 0..1 ranking signal. */
  score: number;
  /** ms epoch */
  fetchedAt: number;
  isAd?: boolean;
  /** Real engagement counts from the source. Optional per-field. */
  metrics?: CardMetrics;
  /** Verified badge — populated from Twitter user.verified when present. */
  verified?: boolean;
}

/* ────────────────────────────────────────── *
 * Feed pane state                            *
 * ────────────────────────────────────────── */

export type FeedState = "peek" | "expanded" | "transitioning";

export interface FeedCardsPayload {
  cards: Card[];
  /** Increment this each time the curator pushes a fresh batch. */
  generation: number;
}

/* ────────────────────────────────────────── *
 * Persistent app config (~/.idex/config.json) *
 * ────────────────────────────────────────── */

export type CockpitMode = "agent" | "autopilot" | "editor";

/**
 * A workspace folder the user has opened before. Stored in AppConfig so the
 * launcher can offer quick re-entry. Capped at 10 entries (LRU).
 */
export interface RecentProject {
  /** Absolute filesystem path. */
  path: string;
  /** Epoch ms when the folder was last opened. */
  lastOpened: number;
  /** Optional user-provided label. Falls back to basename(path). */
  label?: string;
}

/** Maximum recentProjects entries we keep. Older entries are dropped (LRU). */
export const RECENT_PROJECTS_MAX = 10;

export interface AppConfig {
  schemaVersion: 1;
  selectedAgent: AgentId;
  /** If null, auto-detect on PATH. */
  agentBinaryPath: string | null;
  feedEnabled: boolean;
  /** Interval in seconds for auto-scroll while feed is expanded. */
  autoscrollSeconds: number;
  /** Composio account id (non-secret reference) — null until connected. */
  composioConnectedAccountId: string | null;
  /** Has the user agreed to send prompts to OpenRouter + Composio? */
  privacyDisclosureAccepted: boolean;
  /** Master kill-switch for curator (privacy panic mode). */
  curatorEnabled: boolean;
  /** Show ads (v1.0 default OFF, v1.1 default ON). */
  adsEnabled: boolean;
  /** Which top-level mode the cockpit is in. */
  mode: CockpitMode;
  /** Most-recently opened workspace folder (absolute path). Null until first open. */
  workspacePath: string | null;
  /** Has the user seen the first-launch keyboard shortcut hint? */
  hasSeenShortcutHint: boolean;
  /** LRU-ordered list of recently opened workspace folders (most recent first). */
  recentProjects: RecentProject[];
  /**
   * X (Twitter) API v2 Bearer Token. When present, the curator queries
   * real X posts in addition to HN / Reddit / Bluesky. Stored on disk
   * because the user will want it to survive app restarts; if this ever
   * moves to the keychain, change to an id reference instead of the raw
   * token.
   */
  xBearerToken: string | null;
  /** Opt-in anonymised telemetry for card impressions / thumbs. */
  curatorTelemetryEnabled: boolean;
  /**
   * Which surface new agent sessions open in. "terminal" = the embedded
   * xterm that renders the agent's full TUI (the default); "chat" = the
   * headless stream-json renderer (messages + tool-call cards).
   */
  agentSurface: SessionMode;
  /**
   * Use the GPU (WebGL) terminal renderer instead of the default DOM
   * renderer. DOM is the proven-correct default (no ghosting, never a black
   * canvas); enable this only for extra throughput on very heavy output.
   */
  terminalGpuAcceleration: boolean;
}

export const DEFAULT_APP_CONFIG: AppConfig = {
  schemaVersion: 1,
  selectedAgent: "claude-code",
  agentBinaryPath: null,
  feedEnabled: true,
  autoscrollSeconds: 4,
  composioConnectedAccountId: null,
  privacyDisclosureAccepted: false,
  curatorEnabled: true,
  adsEnabled: false,
  mode: "agent",
  workspacePath: null,
  hasSeenShortcutHint: false,
  recentProjects: [],
  xBearerToken: null,
  curatorTelemetryEnabled: false,
  agentSurface: "terminal",
  terminalGpuAcceleration: false,
};

/* ────────────────────────────────────────── *
 * Editor mode — workspace file tree          *
 * ────────────────────────────────────────── */

export interface FileNode {
  name: string;
  /** Absolute filesystem path. Treat as opaque in the renderer. */
  path: string;
  kind: "file" | "dir";
  /** Children are pre-loaded up to a fixed depth; `undefined` on files. */
  children?: FileNode[];
}

export interface WorkspaceOpenResult {
  path: string;
}

export interface WorkspaceReadFileResult {
  ok: boolean;
  content?: string;
  error?: string;
}

export interface WorkspaceWriteFileResult {
  ok: boolean;
  error?: string;
}

/* ────────────────────────────────────────── *
 * Projects — new-folder IPC                  *
 * ────────────────────────────────────────── */

export interface ProjectCreateFolderArgs {
  /** Absolute path to the parent directory the new folder is created inside. */
  parentDir: string;
  /** Folder name. Validated in main — no separators, no leading dots-only. */
  name: string;
}

export interface ProjectCreateFolderResult {
  ok: boolean;
  /** Absolute path to the new folder on success. */
  path?: string;
  error?: string;
}

/** Directory names that never appear in the tree. */
export const WORKSPACE_IGNORE = new Set<string>([
  "node_modules",
  ".git",
  "dist",
  "build",
  "release",
  ".turbo",
  "coverage",
]);

/* ────────────────────────────────────────── *
 * Keychain key namespacing                   *
 * ────────────────────────────────────────── */

export const KEYCHAIN_SERVICE = "com.devvcore.idex" as const;

export const KEYCHAIN_KEY = {
  COMPOSIO_API_KEY: "composio-api-key",
  COMPOSIO_AUTH_CONFIG_ID: "composio-auth-config-id",
  OPENROUTER_API_KEY: "openrouter-api-key",
} as const;

/* ────────────────────────────────────────── *
 * Composio IPC payloads                      *
 * ────────────────────────────────────────── */

export interface ComposioConnectXRequest {
  /** Optional override — normally read from keychain. */
  apiKey?: string;
  /** Composio auth-config id — if absent, main reads from keychain. */
  authConfigId?: string;
}

export interface ComposioConnectXResult {
  ok: boolean;
  /** Active connected account id on success. */
  connectedAccountId?: string;
  /** Error label ("missing_api_key" | "timeout" | "failed" | "cancelled" | string). */
  error?: string;
}

/* ────────────────────────────────────────── *
 * Workspace search                            *
 * ────────────────────────────────────────── */

export interface SearchOptions {
  query: string;
  /** Match as a regex if true; literal substring otherwise. */
  isRegex?: boolean;
  /** Case-sensitive when true; case-insensitive otherwise. */
  caseSensitive?: boolean;
  /** Match whole words only. */
  wholeWord?: boolean;
  /** Globs to include, e.g. ["**\/*.ts"]. */
  include?: string[];
  /** Globs to exclude, e.g. ["**\/node_modules/**"]. */
  exclude?: string[];
  /** Cap total matches across all files. */
  maxMatches?: number;
}

export interface SearchMatch {
  path: string;
  /** 1-based line number. */
  line: number;
  /** 0-based column where the match starts. */
  column: number;
  /** Full text of the matching line, trimmed if very long. */
  text: string;
  /** Length of the matched substring within `text`, for highlighting. */
  matchLength: number;
}

export interface SearchFileGroup {
  path: string;
  matches: SearchMatch[];
}

export interface SearchResult {
  ok: boolean;
  /** Match groups by file path. */
  files: SearchFileGroup[];
  /** Total match count (sum of all groups). */
  totalMatches: number;
  /** True if the result was truncated by maxMatches. */
  truncated: boolean;
  /** Wall-clock ms ripgrep ran for. */
  elapsedMs: number;
  error?: string;
}

/* ────────────────────────────────────────── *
 * Source control (git)                       *
 * ────────────────────────────────────────── */

export interface GitFileStatus {
  /** Workspace-relative path. */
  path: string;
  /** Index status code (M, A, D, R, ?, etc.). */
  index: string;
  /** Working tree status code. */
  workingTree: string;
  /** True when the change is staged. */
  staged: boolean;
}

export interface GitStatusResult {
  ok: boolean;
  /** Branch name, or null if detached. */
  branch: string | null;
  /** Commits ahead of upstream. */
  ahead: number;
  /** Commits behind upstream. */
  behind: number;
  /** All changed files (staged + unstaged + untracked). */
  files: GitFileStatus[];
  error?: string;
}

export interface GitDiffResult {
  ok: boolean;
  /** Unified diff body (-U3). Empty when nothing to diff. */
  diff: string;
  error?: string;
}

export interface GitStageArgs {
  /** File paths to stage / unstage. Workspace-relative. */
  paths: string[];
  /** True to stage; false to unstage. */
  stage: boolean;
}

export interface GitCommitArgs {
  message: string;
  /** When true, stage all changes before committing (`git add -A`). */
  stageAll?: boolean;
}

export interface GitCommitResult {
  ok: boolean;
  /** Resulting commit sha on success. */
  sha?: string;
  error?: string;
}

export type GitRunCommand = "pull" | "push" | "fetch";

export interface GitRunResult {
  ok: boolean;
  stdout?: string;
  stderr?: string;
  error?: string;
}

export interface ComposioStatusResult {
  ok: boolean;
  status?: "INITIATED" | "ACTIVE" | "FAILED" | "EXPIRED" | "UNKNOWN";
  connectedAccountId?: string | null;
  error?: string;
}

export type KeychainKey = (typeof KEYCHAIN_KEY)[keyof typeof KEYCHAIN_KEY];

/* ────────────────────────────────────────── *
 * Agent adapter contract                     *
 * ────────────────────────────────────────── */

export interface AdapterDetectionResult {
  /** True if a user-prompt boundary just occurred in the buffered stream. */
  userPromptBoundary: boolean;
  /** True if the agent appears done generating. */
  agentDoneBoundary: boolean;
  /** Cleaned text emitted in this chunk (ANSI-stripped). */
  cleanText: string;
}

export interface AgentAdapter {
  readonly id: AgentId;
  /**
   * Detect prompt/done boundaries from a buffered raw stream chunk.
   * Implementations should be stateless across calls — the host owns the buffer.
   */
  detect(input: { rawChunk: string; bufferedSinceLastBoundary: string; ts: number }): AdapterDetectionResult;
  /** Default invocation command if no override is set in config. */
  getCommand(): { cmd: string; args: string[] };
  /** Friendly display name for UI. */
  readonly displayName: string;
}
