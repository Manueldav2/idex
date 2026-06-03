import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useAgent } from "@/store/agent";
import { useSettings } from "@/store/settings";
import { useFeed } from "@/store/feed";
import { useAutopilot } from "@/store/autopilot";
import { useWorkspace } from "@/store/workspace";
import { useEditorUI } from "@/store/editor-ui";
import { wireProjectsToSettings } from "@/store/projects";
import { SessionTabs } from "./SessionTabs";
import { SessionView } from "./SessionView";
import { ChatView } from "./ChatView";
import { FeedPane } from "./FeedPane";
import { IdexLogo } from "./IdexLogo";
import { EditorMode } from "./editor/EditorMode";
import { AutopilotMode } from "./autopilot/AutopilotMode";
import { AutopilotLauncher } from "./autopilot/AutopilotLauncher";
import { CommandPalette } from "./CommandPalette";
import { ProjectsLauncher } from "./projects/ProjectsLauncher";
import { Settings as SettingsDrawer } from "./Settings";
import {
  Folder,
  FolderOpen,
  Command,
  PanelRightClose,
  PanelRightOpen,
  Settings as SettingsIcon,
  X,
} from "lucide-react";
import type { CockpitMode } from "@idex/types";
import { cn } from "@/lib/cn";

// One-shot: wire the projects store to settings so recents hydrate on load
// and stay in sync when config is patched elsewhere. Safe to call repeatedly.
wireProjectsToSettings();

export function Cockpit() {
  const config = useSettings((s) => s.config);
  const patchConfig = useSettings((s) => s.patch);
  const sessions = useAgent((s) => s.sessions);
  const order = useAgent((s) => s.order);
  const activeId = useAgent((s) => s.activeId);
  const createSession = useAgent((s) => s.createSession);
  const closeSession = useAgent((s) => s.closeSession);
  const setActive = useAgent((s) => s.setActive);
  const feedState = useFeed((s) => s.state);
  const setFeedState = useFeed((s) => s.setState);
  const autopilotGoal = useAutopilot((s) => s.goal);
  const autopilotCancel = useAutopilot((s) => s.cancel);
  const workspacePath = useWorkspace((s) => s.workspacePath);
  const persistedWorkspacePath = config.workspacePath;

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [projectsModalOpen, setProjectsModalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const mode: CockpitMode = config.mode ?? "agent";
  const setMode = (next: CockpitMode) => {
    if (next === mode) return;
    void patchConfig({ mode: next });
  };

  // Spawn a first session on mount if none exists. IDEX hosts the
  // agent terminal inline — same model as Cursor's integrated terminal.
  //
  // The guard MUST be synchronous: createSession is async (it spawns a
  // PTY over IPC), so `order.length` doesn't update until it resolves. In
  // React StrictMode (dev) the mount effect runs twice, and a second
  // popular trigger (selectedAgent settling) can re-fire it — both
  // invocations would see order.length === 0 and each spawn a session,
  // which is why the app opened with TWO tabs. A ref flips synchronously
  // on the first call so the duplicate can never get through.
  const didSpawnInitialRef = useRef(false);
  useEffect(() => {
    if (didSpawnInitialRef.current) return;
    if (order.length === 0) {
      didSpawnInitialRef.current = true;
      void createSession({ agentId: config.selectedAgent });
    }
  }, [config.selectedAgent, createSession, order.length]);

  // Keyboard shortcuts. Session-nav shortcuts are agent-mode only; ⌘E and
  // ⌘P toggle modes globally; ⌘. cancels an autopilot run; ⌘K opens the
  // command palette; ⌘⇧O opens a folder; ⌘, opens the settings/setup
  // screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      if (!meta) return;

      if (e.key === "k" || e.key === "K") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }

      if (e.key === "e" || e.key === "E") {
        e.preventDefault();
        setMode(mode === "agent" ? "editor" : "agent");
        return;
      }

      if (e.key === "p" || e.key === "P") {
        e.preventDefault();
        setMode(mode === "autopilot" ? "agent" : "autopilot");
        return;
      }

      if (e.key === ".") {
        if (mode === "autopilot" && autopilotGoal) {
          e.preventDefault();
          void autopilotCancel();
        }
        return;
      }

      // ⌘, → settings (re-run setup). Cursor/VSCode convention.
      if (e.key === ",") {
        e.preventDefault();
        void patchConfig({ privacyDisclosureAccepted: false });
        return;
      }

      // ⌘⇧O → open folder. (⌘O in Cursor opens file; we don't have a
      // raw-file-open IPC yet so folder-open is the useful analog.)
      if (e.shiftKey && (e.key === "o" || e.key === "O")) {
        e.preventDefault();
        void useWorkspace.getState().openWorkspace();
        return;
      }

      // VS Code activity-bar shortcuts. Each one snaps the user into
      // editor mode (so the sidebar exists) and switches the sidebar
      // view to the requested pane. These are the same chords Cursor /
      // VS Code ships, and the keys most users have in muscle memory.
      if (e.shiftKey && (e.key === "F" || e.code === "KeyF")) {
        e.preventDefault();
        if (mode !== "editor") setMode("editor");
        useEditorUI.getState().setSidebarView("search");
        return;
      }
      if (e.shiftKey && (e.key === "G" || e.code === "KeyG")) {
        e.preventDefault();
        if (mode !== "editor") setMode("editor");
        useEditorUI.getState().setSidebarView("scm");
        return;
      }
      if (e.shiftKey && (e.key === "E" || e.code === "KeyE")) {
        // Note: ⌘E (no shift) toggles modes above. ⌘⇧E specifically
        // focuses the file tree like VS Code's "Show Explorer".
        e.preventDefault();
        if (mode !== "editor") setMode("editor");
        useEditorUI.getState().setSidebarView("files");
        return;
      }
      // ⌘B → toggle sidebar collapse (VS Code "View: Toggle Side Bar").
      if (e.key === "b" || e.key === "B") {
        e.preventDefault();
        if (mode !== "editor") setMode("editor");
        useEditorUI.getState().toggleSidebar();
        return;
      }
      // ⌘⇧P → command palette. Cursor maps both ⌘K and ⌘⇧P to the
      // same surface; we already handle ⌘K above.
      if (e.shiftKey && (e.key === "P" || e.code === "KeyP")) {
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }

      // ⌘` → toggle the integrated terminal. Matches Cursor / VSCode.
      // Also snaps into editor mode so the terminal has somewhere to
      // appear (otherwise it'd open "in agent mode" which is confusing).
      if (e.key === "`" || e.code === "Backquote") {
        e.preventDefault();
        useEditorUI.getState().toggleTerminal();
        // Re-read state AFTER the toggle — getState() returns a fresh
        // snapshot each call. If the terminal just became open and we
        // aren't in editor mode, snap there.
        if (useEditorUI.getState().terminalOpen && mode !== "editor") {
          setMode("editor");
        }
        return;
      }

      if (mode !== "agent") return;

      if (e.key === "t") {
        e.preventDefault();
        void createSession({ agentId: config.selectedAgent });
      } else if (e.key === "w") {
        e.preventDefault();
        if (activeId) void closeSession(activeId);
      } else if (/^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        const id = order[idx];
        if (id) {
          e.preventDefault();
          setActive(id);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeId, autopilotCancel, autopilotGoal, config.selectedAgent, createSession, closeSession, mode, order, patchConfig, setActive]);

  const active = activeId ? sessions[activeId] : null;
  const lastError = active?.lastError ?? null;
  const globalError = useAgent((s) => s.globalError);
  const clearGlobalError = useAgent((s) => s.clearGlobalError);

  // Show the fullscreen ProjectsLauncher only on a truly fresh launch
  // (no active workspace and no history). Once the user has at least one
  // recent, we default to the normal cockpit and expose the launcher via
  // the Projects button and ⌘K instead — avoids forcing existing users
  // through a landing page every boot.
  const showFullscreenLauncher =
    !persistedWorkspacePath && (config.recentProjects?.length ?? 0) === 0;

  // Display path for the header indicator. Prefer the loaded workspace
  // (reflects any in-session switch) but fall back to what's persisted.
  const activeWorkspace = workspacePath ?? persistedWorkspacePath ?? null;
  const displayWorkspace = useMemo(
    () => (activeWorkspace ? shortenHome(activeWorkspace) : null),
    [activeWorkspace],
  );

  return (
    <div className="flex h-full w-full bg-ink-0">
      <main className="relative flex h-full flex-1 flex-col bg-ink-0 border-r border-line min-w-0">
        <header className="draggable relative flex items-center justify-between border-b border-line bg-ink-1 pl-20 pr-3 h-9 shrink-0">
          <div className="flex items-center gap-2.5 no-drag min-w-0">
            <IdexLogo />
            <span className="h-4 w-px bg-line shrink-0" />
            <div className="text-[12px] text-text-secondary flex items-center gap-1.5 min-w-0">
              {mode === "agent" && displayWorkspace ? (
                <button
                  onClick={() => setMode("editor")}
                  title={`workspace: ${activeWorkspace}\nClick to open editor`}
                  className="press-feedback group inline-flex items-center gap-1.5 rounded px-1 py-0.5 hover:bg-ink-2 transition-colors min-w-0"
                >
                  <Folder className="size-3 text-text-tertiary group-hover:text-text-secondary shrink-0 transition-colors" />
                  <span className="truncate max-w-[260px] text-[12px] text-text-primary">
                    {displayWorkspace}
                  </span>
                </button>
              ) : (
                <span className="text-text-primary truncate">
                  {mode === "editor" ? "Editor" : mode === "autopilot" ? "Autopilot" : "Agent"}
                </span>
              )}
            </div>
          </div>
          <button
            onClick={() => setPaletteOpen(true)}
            className="no-drag press-feedback absolute left-1/2 top-1/2 hidden h-6 w-[360px] max-w-[34vw] -translate-x-1/2 -translate-y-1/2 items-center justify-center gap-1.5 rounded border border-line bg-ink-2/75 px-3 text-[12px] text-text-secondary shadow-[inset_0_1px_0_rgba(255,255,255,0.03)] transition-colors hover:border-line-soft hover:text-text-primary lg:flex"
            title="Command Palette (⌘K)"
          >
            <Command className="size-3.5 text-text-tertiary" />
            <span className="truncate">Search workspace or ask IDEX</span>
          </button>
          <div className="no-drag flex items-center gap-1">
            <button
              onClick={() => setProjectsModalOpen(true)}
              title="Projects"
              className="press-feedback inline-flex items-center gap-1.5 px-2 py-1 rounded text-[12px] text-text-secondary hover:text-text-primary hover:bg-ink-2 transition-colors"
            >
              <FolderOpen className="size-3.5" />
              Projects
            </button>
            <ModeToggle mode={mode} onChange={setMode} />
            <div className="w-px h-4 bg-line mx-0.5" />
            <button
              onClick={() => setFeedState(feedState === "peek" ? "expanded" : "peek")}
              title={feedState === "peek" ? "Expand feed" : "Collapse feed"}
              className="press-feedback p-1.5 rounded text-text-secondary hover:text-text-primary hover:bg-ink-2 transition-colors"
            >
              {feedState === "peek" ? <PanelRightOpen className="size-4" /> : <PanelRightClose className="size-4" />}
            </button>
            <button
              onClick={() => setSettingsOpen(true)}
              title="Settings"
              className="press-feedback p-1.5 rounded text-text-secondary hover:text-text-primary hover:bg-ink-2 transition-colors"
            >
              <SettingsIcon className="size-4" />
            </button>
          </div>
        </header>

        {mode === "agent" && !showFullscreenLauncher && <SessionTabs />}

        {mode === "agent" && (lastError || globalError) && (
          <AgentLaunchError
            message={lastError ?? globalError ?? ""}
            agentId={config.selectedAgent}
            onClear={() => clearGlobalError()}
            onRetry={() => {
              clearGlobalError();
              void createSession({ agentId: config.selectedAgent });
            }}
          />
        )}

        {/*
          Main workspace: Sidebar on the left (always), content on the right.
          The Sidebar renders the shared FileTree so users can see their
          project in any mode. Agent-mode file clicks auto-switch to editor.
          Editor mode also renders its own internal sidebar via EditorMode;
          to avoid a visual double-pane in that mode we hide the global
          Sidebar when mode === "editor".
        */}
        <div className="relative flex-1 min-h-0 flex">
          {/*
            Sidebar (file tree + Open editors) only shows in editor mode
            now. Agent and autopilot modes don't benefit from it — the
            user's there to talk to Claude, not browse files — and
            having it around was crowding the terminal column. To reach
            files, press ⌘E.
          */}
          {/*
            min-w-0 here is load-bearing. Without it, this flex child
            gets the default min-width:auto, which makes it grow to its
            content's natural width (xterm reports its preferred cols
            as content) and the FeedPane next door gets squeezed —
            *or* this surface gets squeezed and xterm reads a 0px
            container, fitting to ~10 cols. min-w-0 lets the row
            distribute width purely by flex-1 / explicit feed width.
          */}
          <div className="relative flex-1 min-w-0 min-h-0">
            {showFullscreenLauncher ? (
              <ProjectsLauncher onProjectOpened={() => { /* tree loads automatically */ }} />
            ) : (
              <>
                {/*
                  Keep SessionView mounted in both modes so terminal scrollback and
                  PTY-backed xterm instances persist when toggling into the editor
                  and back. We hide (not unmount) the agent surface in non-agent modes.
                */}
                <div
                  style={{ display: mode === "agent" ? "block" : "none" }}
                  className="absolute inset-0"
                >
                  {/*
                    Embedded xterm — same model as Cursor's integrated
                    terminal. All agent rendering happens inline; the
                    feed lives next to it. Shell sessions are filtered
                    out (they live in editor mode's TerminalPanel).
                  */}
                  {(() => {
                    const agentSessions = order.filter(
                      (id) => sessions[id]?.session.agentId !== "shell",
                    );
                    if (agentSessions.length === 0) {
                      return (
                        <EmptyState
                          onNew={() =>
                            void createSession({ agentId: config.selectedAgent })
                          }
                        />
                      );
                    }
                    return agentSessions.map((id) => {
                      const sd = sessions[id];
                      if (!sd) return null;
                      // Chat (headless) sessions render the message UI;
                      // legacy terminal sessions keep the xterm host.
                      return sd.session.mode === "chat" ? (
                        <ChatView key={id} data={sd} active={id === activeId} />
                      ) : (
                        <SessionView
                          key={id}
                          data={sd}
                          active={id === activeId}
                        />
                      );
                    });
                  })()}
                </div>
                {mode === "editor" && (
                  <div className="absolute inset-0">
                    <EditorMode />
                  </div>
                )}
                {mode === "autopilot" && (
                  <div className="absolute inset-0">
                    {autopilotGoal === null ? <AutopilotLauncher /> : <AutopilotMode />}
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <footer className="border-t border-line bg-ink-1 px-3 py-1.5 flex items-center justify-between text-[11px] text-text-tertiary shrink-0">
          <div className="flex items-center gap-3.5">
            {mode === "agent" && (
              <>
                <AgentStatusPill />
                <span className="text-text-tertiary/60">·</span>
                <FooterKey hint="New" chord="⌘T" />
                <FooterKey hint="Close" chord="⌘W" />
                <FooterKey hint="Switch" chord="⌘1-9" />
                <FooterKey hint="Palette" chord="⌘K" />
                <FooterKey hint="Autopilot" chord="⌘P" />
                <span className="text-text-tertiary/60 ml-1">·</span>
                <span>{order.length} session{order.length === 1 ? "" : "s"}</span>
              </>
            )}
            {mode === "autopilot" && (
              <>
                <FooterKey hint="Agent" chord="⌘P" />
                <FooterKey hint="Palette" chord="⌘K" />
                {autopilotGoal && <FooterKey hint="Cancel" chord="⌘." />}
              </>
            )}
            {mode === "editor" && (
              <>
                <FooterKey hint="Save" chord="⌘S" />
                <FooterKey hint="Agent" chord="⌘E" />
                <FooterKey hint="Terminal" chord="⌘`" />
                <FooterKey hint="Palette" chord="⌘K" />
              </>
            )}
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => void patchConfig({ feedEnabled: !config.feedEnabled })}
              className="press-feedback hover:text-accent transition-colors"
            >
              Feed {config.feedEnabled ? "on" : "off"}
            </button>
          </div>
        </footer>
      </main>

      <FeedPane />

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />

      <SettingsDrawer open={settingsOpen} onClose={() => setSettingsOpen(false)} />

      <AnimatePresence>
        {projectsModalOpen && (
          <motion.div
            key="projects-modal"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.24, ease: [0.23, 1, 0.32, 1] }}
            className="fixed inset-0 z-[55] flex items-start justify-center pt-[10vh] px-6 bg-black/55 backdrop-blur-sm"
            onClick={() => setProjectsModalOpen(false)}
          >
            <motion.div
              initial={{ opacity: 0, y: 10, scale: 0.985 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.985 }}
              transition={{ duration: 0.24, ease: [0.23, 1, 0.32, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-2xl rounded-2xl border border-line bg-ink-1 p-6 shadow-[0_24px_80px_rgba(0,0,0,0.55)]"
            >
              <div className="flex items-start justify-between gap-3 mb-4">
                <div />
                <button
                  onClick={() => setProjectsModalOpen(false)}
                  aria-label="Close"
                  className="press-feedback p-1.5 rounded-md text-text-secondary hover:text-text-primary hover:bg-ink-2 transition-colors"
                >
                  <X className="size-4" />
                </button>
              </div>
              <ProjectsLauncher
                variant="modal"
                onDismiss={() => setProjectsModalOpen(false)}
                onProjectOpened={() => setProjectsModalOpen(false)}
              />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function ModeToggle({ mode, onChange }: { mode: CockpitMode; onChange: (m: CockpitMode) => void }) {
  const titleForMode: Record<CockpitMode, string> = {
    agent: "Agent mode (⌘E)",
    autopilot: "Autopilot mode (⌘P)",
    editor: "Editor mode (⌘E)",
  };
  const labelForMode: Record<CockpitMode, string> = {
    agent: "Agent",
    autopilot: "Autopilot",
    editor: "Editor",
  };
  return (
    <div
      role="tablist"
      aria-label="Cockpit mode"
      className="inline-flex items-center rounded border border-line bg-ink-2 p-[2px]"
    >
      {(["agent", "autopilot", "editor"] as const).map((m) => {
        const active = mode === m;
        return (
          <button
            key={m}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(m)}
            className={cn(
              "press-feedback text-[11.5px] px-2 py-0.5 rounded-[3px] transition-colors",
              active
                ? "bg-line-soft text-text-primary"
                : "text-text-secondary hover:text-text-primary",
            )}
            title={titleForMode[m]}
          >
            {labelForMode[m]}
          </button>
        );
      })}
    </div>
  );
}

function FooterKey({ hint, chord }: { hint: string; chord: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <kbd className="px-1.5 py-[1px] rounded-[3px] border border-line bg-ink-2 font-mono text-[10px] text-text-secondary">
        {chord}
      </kbd>
      <span className="text-text-tertiary">{hint}</span>
    </span>
  );
}

function EmptyState({ onNew }: { onNew: () => void }) {
  const selected = useSettings((s) => s.config.selectedAgent);
  const agentName = AGENT_DISPLAY[selected] ?? "your agent";
  return (
    <div className="h-full flex items-center justify-center">
      <div className="text-center space-y-5 max-w-[360px] px-6">
        <div className="size-14 mx-auto rounded-full bg-ink-1 border border-line flex items-center justify-center">
          <span className="display-serif text-[28px] text-accent leading-none">›</span>
        </div>
        <div className="space-y-2">
          <h2 className="display font-normal text-text-primary text-[22px]">
            Ready when you are.
          </h2>
          <p className="text-text-secondary text-[13px] leading-relaxed">
            Start a session with {agentName} or pick a different agent from the
            menu next to the new-tab button.
          </p>
        </div>
        <button
          onClick={onNew}
          className="press-feedback inline-flex items-center gap-2 rounded-full border border-line bg-ink-1 hover:bg-ink-2 px-4 py-2 text-[13px] text-text-primary transition-colors"
        >
          New session
          <kbd className="px-1.5 py-0.5 rounded-[3px] border border-line/70 font-mono text-[10.5px] text-text-secondary">⌘T</kbd>
        </button>
      </div>
    </div>
  );
}

/**
 * Shorten an absolute path by replacing $HOME with "~". Keeps the header
 * chip readable without losing the "which folder" context. The preload
 * doesn't expose HOME directly and Node env isn't available in the
 * renderer, so we heuristic-match /Users/<name>/… (macOS) and
 * C:\Users\<name>\… (Windows) and collapse to ~.
 */
function shortenHome(p: string): string {
  const macMatch = p.match(/^\/Users\/[^/]+(\/.*)?$/);
  if (macMatch) return `~${macMatch[1] ?? ""}`;
  const winMatch = p.match(/^([A-Z]:\\Users\\[^\\]+)(\\.*)?$/);
  if (winMatch) return `~${(winMatch[2] ?? "").replace(/\\/g, "/")}`;
  return p;
}

const AGENT_DISPLAY: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  freebuff: "Freebuff",
  codebuff: "Codebuff",
  shell: "Shell",
};

function AgentStatusPill() {
  const sessions = useAgent((s) => s.sessions);
  const activeId = useAgent((s) => s.activeId);
  const active = activeId ? sessions[activeId] : null;
  if (!active) return null;
  const state = active.session.state ?? "idle";
  const agentName = AGENT_DISPLAY[active.session.agentId] ?? active.session.agentId;
  const color =
    state === "generating" || state === "spawning" ? "bg-accent" :
    state === "done" ? "bg-emerald-400" :
    state === "error" ? "bg-error" :
    "bg-text-tertiary";
  const isBusy = state === "generating" || state === "spawning";
  return (
    <span className="inline-flex items-center gap-1.5 text-text-secondary">
      <span className={`size-1.5 rounded-full ${color} ${isBusy ? "animate-pulse" : ""}`} />
      <span className="font-medium text-text-primary">{agentName}</span>
      <span className="text-text-tertiary/80">{state}</span>
    </span>
  );
}

const AGENT_INSTALL: Record<string, { pkg: string; cmd: string }> = {
  "claude-code": { pkg: "@anthropic-ai/claude-code", cmd: "npm i -g @anthropic-ai/claude-code" },
  codex: { pkg: "@openai/codex", cmd: "npm i -g @openai/codex" },
  freebuff: { pkg: "freebuff", cmd: "npm i -g freebuff" },
  codebuff: { pkg: "codebuff", cmd: "npm i -g codebuff" },
};

function AgentLaunchError({
  message,
  agentId,
  onClear,
  onRetry,
}: {
  message: string;
  agentId: string;
  onClear: () => void;
  onRetry: () => void;
}) {
  const [installing, setInstalling] = useState(false);
  const [installResult, setInstallResult] = useState<string | null>(null);
  const info = AGENT_INSTALL[agentId];
  const isMissing = /not found on PATH|posix_spawnp/i.test(message);

  async function installAndRetry() {
    if (!info) return;
    setInstalling(true);
    setInstallResult(null);
    try {
      const r = await window.idex.agent.installCli(agentId);
      if (r.ok) {
        setInstallResult(`Installed ${r.pkg}. Retrying…`);
        onRetry();
      } else {
        setInstallResult(`Install failed: ${r.error || "unknown"}.\nRun manually: ${info.cmd}`);
      }
    } finally {
      setInstalling(false);
    }
  }

  return (
    <div className="border-b border-error/25 bg-error/10 px-6 py-3 text-[12px] text-error flex items-start justify-between gap-4">
      <div className="flex-1 leading-relaxed min-w-0">
        <span className="font-semibold">Couldn&apos;t launch your agent.</span>{" "}
        <span className="opacity-80">{message}</span>
        {info && (
          <div className="mt-1.5 text-[11px] font-mono text-text-secondary truncate">
            install:{" "}
            <code className="bg-ink-0 px-1.5 py-0.5 rounded border border-line">
              {info.cmd}
            </code>
          </div>
        )}
        {installResult && (
          <div className="mt-1.5 text-[11px] text-text-secondary whitespace-pre-wrap">{installResult}</div>
        )}
      </div>
      <div className="flex items-center gap-3 shrink-0">
        {info && isMissing && (
          <button
            onClick={installAndRetry}
            disabled={installing}
            className="press-feedback text-[11px] font-mono text-text-primary bg-accent/20 hover:bg-accent/30 px-2.5 py-1 rounded border border-accent/40 disabled:opacity-50"
          >
            {installing ? "Installing…" : `Install ${info.pkg}`}
          </button>
        )}
        <button
          onClick={onRetry}
          className="press-feedback text-[11px] font-mono text-error hover:brightness-125 underline-offset-2 hover:underline"
        >
          retry
        </button>
        <button
          onClick={onClear}
          className="press-feedback text-[11px] font-mono text-text-tertiary hover:text-text-secondary"
          aria-label="Dismiss"
        >
          ×
        </button>
      </div>
    </div>
  );
}
