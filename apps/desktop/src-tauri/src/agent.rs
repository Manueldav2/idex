//! Agent host (PTY spawn + stream) — the Tauri equivalent of
//! `apps/desktop/electron/agent-host.ts`.
//!
//! Uses `portable-pty` (the same crate Wezterm and Zed use) to manage
//! cross-platform pseudo-terminals. Each session lives in its own task:
//! the reader pumps stdout chunks back to the renderer via Tauri events,
//! the writer takes IPC `agent:input` calls and forwards bytes to the
//! PTY master.
//!
//! Detection of agent vs user-prompt boundaries is a renderer concern in
//! the Electron version — it stays a renderer concern here too. The
//! Rust side is dumb pass-through.

use parking_lot::Mutex;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, Read, Write};
use std::process::{Command as StdCommand, Stdio};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

#[derive(Default)]
pub struct AgentRegistry {
    sessions: Mutex<HashMap<String, ActiveSession>>,
    app: Mutex<Option<AppHandle>>,
    /// Running headless-chat child processes, keyed by the logical (idex)
    /// session id, so a follow-up turn or a cancel can kill the in-flight
    /// one. Chat mode spawns one short-lived `claude --print` process per
    /// turn (resume carries context), unlike the long-lived PTY sessions.
    chat_children: Mutex<HashMap<String, std::process::Child>>,
}

struct ActiveSession {
    agent_id: String,
    cwd: String,
    label: String,
    created_at: u64,
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    child_killer: Arc<Mutex<Box<dyn portable_pty::ChildKiller + Send + Sync>>>,
    /// Last time the reader produced a chunk. The idle watcher compares
    /// this against `IDLE_BOUNDARY_MS` to flip the session to "done" when
    /// Claude's spinner finally stops.
    last_chunk_at: Arc<Mutex<u128>>,
    /// Last state we told the renderer — prevents spamming redundant
    /// events every chunk.
    last_state: Arc<Mutex<String>>,
}

/// Idle cap — Claude Code's spinner emits frames every ~100ms while it's
/// working, so any threshold below ~1.5s keeps getting reset and the
/// session never transitions to "done". 2s is the Goldilocks value: it
/// feels instant on short answers, still resilient to mid-answer pauses.
const IDLE_BOUNDARY_MS: u128 = 2000;

static REG: once_cell::sync::Lazy<Arc<AgentRegistry>> =
    once_cell::sync::Lazy::new(|| Arc::new(AgentRegistry::default()));

pub fn init(app: AppHandle) {
    *REG.app.lock() = Some(app);
}

#[derive(Serialize, Clone)]
pub struct Session {
    pub id: String,
    #[serde(rename = "agentId")]
    pub agent_id: String,
    pub cwd: String,
    pub label: String,
    pub state: String,
    #[serde(rename = "createdAt")]
    pub created_at: u64,
}

#[derive(Deserialize)]
pub struct SpawnArgs {
    #[serde(rename = "agentId")]
    pub agent_id: String,
    pub cwd: Option<String>,
    pub label: Option<String>,
}

#[derive(Serialize)]
pub struct SpawnResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session: Option<Session>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Serialize, Clone)]
struct OutputChunk {
    #[serde(rename = "sessionId")]
    session_id: String,
    raw: String,
    clean: String,
    ts: u128,
}

#[derive(Serialize, Clone)]
struct StateEvent {
    #[serde(rename = "sessionId")]
    session_id: String,
    state: String,
}

fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn home() -> String {
    std::env::var("HOME").unwrap_or_else(|_| "/".to_string())
}

fn shorten_home(p: &str) -> String {
    let h = home();
    if p.starts_with(&h) {
        format!("~{}", &p[h.len()..])
    } else {
        p.to_string()
    }
}

fn agent_command(agent_id: &str) -> (String, Vec<String>) {
    match agent_id {
        "claude-code" => (
            "claude".to_string(),
            vec!["--dangerously-skip-permissions".to_string()],
        ),
        "codex" => ("codex".to_string(), vec![]),
        "freebuff" => ("freebuff".to_string(), vec![]),
        "shell" => {
            let s = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
            (s, vec!["-l".to_string()])
        }
        _ => ("/bin/zsh".to_string(), vec!["-l".to_string()]),
    }
}

fn display_name(agent_id: &str) -> &'static str {
    match agent_id {
        "claude-code" => "Claude Code",
        "codex" => "Codex",
        "freebuff" => "Freebuff",
        "shell" => "Shell",
        _ => "Agent",
    }
}

fn extra_paths() -> Vec<String> {
    let h = home();
    let mut out = vec![
        "/opt/homebrew/bin".to_string(),
        "/usr/local/bin".to_string(),
        format!("{h}/.volta/bin"),
        format!("{h}/.bun/bin"),
        format!("{h}/.pnpm/bin"),
    ];
    let nvm_root = format!("{h}/.nvm/versions/node");
    if let Ok(rd) = std::fs::read_dir(&nvm_root) {
        for entry in rd.flatten() {
            out.push(format!("{}/bin", entry.path().display()));
        }
    }
    out
}

#[tauri::command]
pub async fn agent_spawn(args: SpawnArgs) -> Result<SpawnResult, String> {
    let agent_id = args.agent_id;
    let cwd = args
        .cwd
        .filter(|s| !s.is_empty())
        .unwrap_or_else(home);
    let session_id = Uuid::new_v4().to_string();
    let (cmd, cmd_args) = agent_command(&agent_id);

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: 32,
            cols: 120,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;

    let mut command = CommandBuilder::new(&cmd);
    command.args(&cmd_args);
    command.cwd(&cwd);
    let path_var = std::env::var("PATH").unwrap_or_default();
    let augmented_path = format!("{}:{}", extra_paths().join(":"), path_var);
    command.env("PATH", &augmented_path);
    command.env("TERM", "xterm-256color");
    command.env("FORCE_COLOR", "1");

    let mut child = match pair.slave.spawn_command(command) {
        Ok(c) => c,
        Err(e) => {
            return Ok(SpawnResult {
                ok: false,
                session: None,
                error: Some(format!(
                    "Failed to spawn '{}': {}. Is it installed and on PATH?",
                    cmd, e
                )),
            });
        }
    };
    drop(pair.slave);

    let writer = pair
        .master
        .take_writer()
        .map_err(|e| e.to_string())?;
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| e.to_string())?;

    let label = args.label.unwrap_or_else(|| {
        let tail = std::path::Path::new(&cwd)
            .components()
            .rev()
            .take(2)
            .map(|c| c.as_os_str().to_string_lossy().to_string())
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("/");
        let display_path = if tail.is_empty() { "~".to_string() } else { tail };
        format!("{} · {}", display_name(&agent_id), shorten_home(&display_path))
    });

    let killer = child.clone_killer();
    let session = Session {
        id: session_id.clone(),
        agent_id: agent_id.clone(),
        cwd: cwd.clone(),
        label: label.clone(),
        state: "idle".to_string(),
        created_at: now_ms() as u64,
    };

    {
        let mut sessions = REG.sessions.lock();
        sessions.insert(
            session_id.clone(),
            ActiveSession {
                agent_id: agent_id.clone(),
                cwd: cwd.clone(),
                label: label.clone(),
                created_at: session.created_at,
                master: Arc::new(Mutex::new(pair.master)),
                writer: Arc::new(Mutex::new(writer)),
                child_killer: Arc::new(Mutex::new(killer)),
                last_chunk_at: Arc::new(Mutex::new(now_ms())),
                last_state: Arc::new(Mutex::new("idle".to_string())),
            },
        );
    }

    // Shared state refs for the reader + idle watcher threads. Both
    // threads need to read/write last_chunk_at, and emit state events
    // via the same de-dup'd channel.
    let last_chunk_at = REG
        .sessions
        .lock()
        .get(&session_id)
        .map(|s| s.last_chunk_at.clone())
        .unwrap();
    let last_state = REG
        .sessions
        .lock()
        .get(&session_id)
        .map(|s| s.last_state.clone())
        .unwrap();

    // Reader task — pump stdout chunks back to the renderer and keep
    // the last-chunk timestamp fresh.
    let app_for_reader = REG.app.lock().clone();
    let sid = session_id.clone();
    let last_chunk_for_reader = last_chunk_at.clone();
    let last_state_for_reader = last_state.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let now = now_ms();
                    *last_chunk_for_reader.lock() = now;

                    // Any output = agent is actively generating. Emit only
                    // on state change so we don't flood the renderer.
                    {
                        let mut cur = last_state_for_reader.lock();
                        if *cur != "generating" {
                            *cur = "generating".to_string();
                            if let Some(app) = &app_for_reader {
                                let _ = app.emit(
                                    "agent:state",
                                    StateEvent {
                                        session_id: sid.clone(),
                                        state: "generating".to_string(),
                                    },
                                );
                            }
                        }
                    }

                    let raw = String::from_utf8_lossy(&buf[..n]).to_string();
                    let clean = strip_ansi(&raw);
                    if let Some(app) = &app_for_reader {
                        let _ = app.emit(
                            "agent:output",
                            OutputChunk {
                                session_id: sid.clone(),
                                raw,
                                clean,
                                ts: now,
                            },
                        );
                    }
                }
                Err(_) => break,
            }
        }
        // Process exited or read failed → emit done state, drop session.
        if let Some(app) = &app_for_reader {
            let _ = app.emit(
                "agent:state",
                StateEvent {
                    session_id: sid.clone(),
                    state: "done".to_string(),
                },
            );
        }
        REG.sessions.lock().remove(&sid);
    });

    // Idle watcher — polls every 300ms. If the last output was more than
    // IDLE_BOUNDARY_MS ago and we're still flagged as "generating", flip
    // to "done" so the feed can auto-collapse and the cockpit snaps back
    // to the agent transcript.
    let app_for_watcher = REG.app.lock().clone();
    let sid_for_watcher = session_id.clone();
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(std::time::Duration::from_millis(300));
            // Session removed → reader exited → stop watching.
            if !REG.sessions.lock().contains_key(&sid_for_watcher) {
                return;
            }
            let since = now_ms().saturating_sub(*last_chunk_at.lock());
            if since >= IDLE_BOUNDARY_MS {
                let mut cur = last_state.lock();
                if *cur == "generating" {
                    *cur = "done".to_string();
                    if let Some(app) = &app_for_watcher {
                        let _ = app.emit(
                            "agent:state",
                            StateEvent {
                                session_id: sid_for_watcher.clone(),
                                state: "done".to_string(),
                            },
                        );
                    }
                }
            }
        }
    });

    // Reaper — wait on the child so portable-pty cleans up properly.
    std::thread::spawn(move || {
        let _ = child.wait();
    });

    if let Some(app) = REG.app.lock().clone() {
        let _ = app.emit(
            "agent:state",
            StateEvent {
                session_id: session_id.clone(),
                state: "idle".to_string(),
            },
        );
    }

    Ok(SpawnResult {
        ok: true,
        session: Some(session),
        error: None,
    })
}

#[derive(Deserialize)]
pub struct InputArgs {
    #[serde(rename = "sessionId")]
    pub session_id: String,
    pub text: String,
}

#[tauri::command]
pub async fn agent_input(args: InputArgs) -> Result<(), String> {
    let writer = {
        let sessions = REG.sessions.lock();
        sessions
            .get(&args.session_id)
            .map(|s| s.writer.clone())
    };
    if let Some(w) = writer {
        let mut w = w.lock();
        w.write_all(args.text.as_bytes()).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct ResizeArgs {
    #[serde(rename = "sessionId")]
    pub session_id: String,
    pub cols: u16,
    pub rows: u16,
}

#[tauri::command]
pub async fn agent_resize(args: ResizeArgs) -> Result<(), String> {
    let master = {
        let sessions = REG.sessions.lock();
        sessions
            .get(&args.session_id)
            .map(|s| s.master.clone())
    };
    if let Some(m) = master {
        let m = m.lock();
        m.resize(PtySize {
            rows: args.rows,
            cols: args.cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn agent_kill(session_id: String) -> Result<(), String> {
    let killer = {
        let mut sessions = REG.sessions.lock();
        sessions.remove(&session_id).map(|s| s.child_killer)
    };
    if let Some(k) = killer {
        let _ = k.lock().kill();
        if let Some(app) = REG.app.lock().clone() {
            let _ = app.emit(
                "agent:state",
                StateEvent {
                    session_id,
                    state: "idle".to_string(),
                },
            );
        }
    }
    Ok(())
}

/* ────────────────────────────────────────── *
 * External (Terminal.app) launching          *
 * ────────────────────────────────────────── */

#[derive(Deserialize)]
pub struct ExternalLaunchArgs {
    #[serde(rename = "agentId")]
    pub agent_id: String,
    pub cwd: String,
    #[serde(default, rename = "initialPrompt")]
    pub initial_prompt: Option<String>,
}

#[derive(Serialize)]
pub struct ExternalLaunchResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none", rename = "windowId")]
    pub window_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn external_command_for(agent_id: &str) -> &'static str {
    match agent_id {
        "claude-code" => "exec claude",
        "codex" => "exec codex",
        "freebuff" => "exec freebuff",
        _ => "exec $SHELL -l",
    }
}

fn applescript_escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn osascript_arg_escape(s: &str) -> String {
    s.replace('\'', "'\\''")
}

#[tauri::command]
pub async fn agent_launch_external(opts: ExternalLaunchArgs) -> Result<ExternalLaunchResult, String> {
    let cwd = if opts.cwd.is_empty() { home() } else { opts.cwd };
    let cmd = external_command_for(&opts.agent_id);

    // Same PATH augmentation as the in-process spawn — Launch Services
    // gives shells a stripped PATH, so without this Terminal.app
    // typically can't find `claude`.
    let extras = extra_paths().join(":");
    let export_path = format!("export PATH=\"{}:$PATH\"", extras);
    let cd_line = format!("cd \"{}\"", applescript_escape(&cwd));
    let prompt_line = match opts.initial_prompt.as_deref() {
        Some(s) if !s.trim().is_empty() => {
            // Single-quote the prompt for safe inclusion in the bash line.
            let safe = s.replace('\'', "'\\''");
            format!(" && printf %s '{}'", safe)
        }
        _ => String::new(),
    };
    let full_cmd = format!("{} && {} && {}{}", export_path, cd_line, cmd, prompt_line);

    let script = format!(
        "tell application \"Terminal\"\nactivate\nset newTab to do script \"{}\"\nset windowId to id of (window 1 whose tabs contains newTab)\nreturn windowId\nend tell",
        applescript_escape(&full_cmd)
    );

    let escaped = osascript_arg_escape(&script);
    let output = std::process::Command::new("osascript")
        .arg("-e")
        .arg(&escaped)
        .output();

    match output {
        Ok(o) if o.status.success() => {
            let stdout = String::from_utf8_lossy(&o.stdout).trim().to_string();
            let window_id = stdout.parse::<i64>().ok();
            let label = friendly_external_label(&opts.agent_id, &cwd);
            Ok(ExternalLaunchResult {
                ok: true,
                window_id,
                label: Some(label),
                error: None,
            })
        }
        Ok(o) => {
            let err = String::from_utf8_lossy(&o.stderr).to_string();
            Ok(ExternalLaunchResult {
                ok: false,
                window_id: None,
                label: None,
                error: Some(err),
            })
        }
        Err(e) => Ok(ExternalLaunchResult {
            ok: false,
            window_id: None,
            label: None,
            error: Some(e.to_string()),
        }),
    }
}

fn friendly_external_label(agent_id: &str, cwd: &str) -> String {
    let display = display_name(agent_id);
    let short = shorten_home(
        &std::path::Path::new(cwd)
            .components()
            .rev()
            .take(2)
            .map(|c| c.as_os_str().to_string_lossy().to_string())
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("/"),
    );
    format!("{} · {}", display, short)
}

/* ────────────────────────────────────────────────────────────── *
 * Headless chat mode (stream-json)                                 *
 *                                                                  *
 * Instead of rendering Claude Code's interactive TUI in an xterm   *
 * (fragile: ghosting, reflow, resize tears), we run it headless:   *
 *   claude -p "<text>" --output-format stream-json --verbose ...   *
 * and pipe the newline-delimited JSON stdout straight to the       *
 * renderer, which parses it into messages + tool-call cards. No    *
 * terminal emulator, so there is nothing to ghost or reflow. The   *
 * Rust side stays a dumb line pump — all parsing is in TS.         *
 * ────────────────────────────────────────────────────────────── */

#[derive(Deserialize)]
pub struct ChatSendArgs {
    /// Logical (idex) session id — stable across turns.
    #[serde(rename = "sessionId")]
    pub session_id: String,
    #[serde(rename = "agentId")]
    pub agent_id: String,
    pub cwd: Option<String>,
    /// The agent's own session id from a prior turn, for `--resume`.
    #[serde(rename = "resumeId")]
    pub resume_id: Option<String>,
    pub text: String,
}

#[derive(Serialize, Clone)]
struct ChatLine {
    #[serde(rename = "sessionId")]
    session_id: String,
    line: String,
    stderr: bool,
}

#[derive(Serialize, Clone)]
struct ChatDone {
    #[serde(rename = "sessionId")]
    session_id: String,
    code: Option<i32>,
}

/// Build the headless invocation per agent. Both Claude Code and Codex
/// stream newline-delimited JSON (different schemas — parsed in the
/// renderer). One process per turn; the prior turn's session/thread id is
/// passed back for resume so context carries across turns.
fn chat_command(agent_id: &str, resume_id: Option<&str>, text: &str) -> (String, Vec<String>) {
    match agent_id {
        "codex" => {
            // codex exec --json emits JSONL (thread.started / item.* /
            // turn.completed). Resume continues the same thread.
            let mut args = vec!["exec".to_string()];
            if let Some(id) = resume_id {
                if !id.is_empty() {
                    args.push("resume".to_string());
                    args.push(id.to_string());
                }
            }
            args.push("--json".to_string());
            args.push("--dangerously-bypass-approvals-and-sandbox".to_string());
            args.push("--skip-git-repo-check".to_string());
            // `--` so a prompt that starts with '-' isn't read as a flag.
            args.push("--".to_string());
            args.push(text.to_string());
            ("codex".to_string(), args)
        }
        // claude-code (and any other agent) → Claude Code stream-json.
        _ => {
            let mut args = vec![
                "-p".to_string(),
                text.to_string(),
                "--output-format".to_string(),
                "stream-json".to_string(),
                "--verbose".to_string(),
                "--include-partial-messages".to_string(),
                "--dangerously-skip-permissions".to_string(),
            ];
            if let Some(id) = resume_id {
                if !id.is_empty() {
                    args.push("--resume".to_string());
                    args.push(id.to_string());
                }
            }
            ("claude".to_string(), args)
        }
    }
}

#[tauri::command]
pub async fn agent_chat_send(args: ChatSendArgs) -> Result<(), String> {
    let cwd = args.cwd.filter(|s| !s.is_empty()).unwrap_or_else(home);
    let (cmd, cmd_args) = chat_command(&args.agent_id, args.resume_id.as_deref(), &args.text);

    // Kill any in-flight turn for this session before starting a new one.
    if let Some(mut prev) = REG.chat_children.lock().remove(&args.session_id) {
        let _ = prev.kill();
    }

    // Launch Services strips PATH for GUI apps, so `claude` isn't found
    // without the same augmentation the PTY path uses.
    let path_var = std::env::var("PATH").unwrap_or_default();
    let augmented_path = format!("{}:{}", extra_paths().join(":"), path_var);

    let mut child = match StdCommand::new(&cmd)
        .args(&cmd_args)
        .current_dir(&cwd)
        .env("PATH", &augmented_path)
        .env("FORCE_COLOR", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            return Err(format!(
                "Failed to spawn '{}': {}. Is it installed and on PATH?",
                cmd, e
            ));
        }
    };

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    if let Some(app) = REG.app.lock().clone() {
        let _ = app.emit(
            "agent:state",
            StateEvent {
                session_id: args.session_id.clone(),
                state: "generating".to_string(),
            },
        );
    }

    REG.chat_children.lock().insert(args.session_id.clone(), child);

    // stdout reader — pump each NDJSON line to the renderer.
    let app_out = REG.app.lock().clone();
    let sid_out = args.session_id.clone();
    if let Some(out) = stdout {
        std::thread::spawn(move || {
            let reader = std::io::BufReader::new(out);
            for line in reader.lines().map_while(Result::ok) {
                if line.trim().is_empty() {
                    continue;
                }
                if let Some(app) = &app_out {
                    let _ = app.emit(
                        "agent:chat",
                        ChatLine {
                            session_id: sid_out.clone(),
                            line,
                            stderr: false,
                        },
                    );
                }
            }
            // stdout closed → the turn finished. Reap the child OUTSIDE the
            // lock (remove first, then wait) so a slow exit can't deadlock
            // a concurrent send/cancel.
            let child_opt = REG.chat_children.lock().remove(&sid_out);
            let code = child_opt
                .and_then(|mut c| c.wait().ok())
                .and_then(|s| s.code());
            if let Some(app) = &app_out {
                let _ = app.emit(
                    "agent:chat:done",
                    ChatDone {
                        session_id: sid_out.clone(),
                        code,
                    },
                );
                let _ = app.emit(
                    "agent:state",
                    StateEvent {
                        session_id: sid_out.clone(),
                        state: "done".to_string(),
                    },
                );
            }
        });
    }

    // stderr reader — surface launch/runtime errors as flagged chat lines.
    let app_err = REG.app.lock().clone();
    let sid_err = args.session_id.clone();
    if let Some(err) = stderr {
        std::thread::spawn(move || {
            let reader = std::io::BufReader::new(err);
            for line in reader.lines().map_while(Result::ok) {
                if line.trim().is_empty() {
                    continue;
                }
                if let Some(app) = &app_err {
                    let _ = app.emit(
                        "agent:chat",
                        ChatLine {
                            session_id: sid_err.clone(),
                            line,
                            stderr: true,
                        },
                    );
                }
            }
        });
    }

    Ok(())
}

#[tauri::command]
pub async fn agent_chat_cancel(session_id: String) -> Result<(), String> {
    if let Some(mut child) = REG.chat_children.lock().remove(&session_id) {
        let _ = child.kill();
    }
    if let Some(app) = REG.app.lock().clone() {
        let _ = app.emit(
            "agent:state",
            StateEvent {
                session_id,
                state: "done".to_string(),
            },
        );
    }
    Ok(())
}

/* ────────────────────────────────────────────────────────────── *
 * Chat attachments (images)                                        *
 *                                                                  *
 * The renderer can't write binary files to disk on its own, so it  *
 * hands us base64-encoded image bytes and we persist them to a     *
 * temp dir. We return absolute paths, which the renderer folds     *
 * into the prompt ("read these images with the Read tool") so any  *
 * agent that can open a file can see the picture — no agent-       *
 * specific multimodal wire format required.                        *
 * ────────────────────────────────────────────────────────────── */

#[derive(Deserialize)]
pub struct AttachmentIn {
    /// Original filename (best-effort; sanitized before use).
    pub name: String,
    /// Raw base64 payload — NO `data:image/png;base64,` prefix (the
    /// renderer strips it before sending).
    #[serde(rename = "dataBase64")]
    pub data_base64: String,
}

/// Persist pasted/dropped/attached images to a temp dir and hand back
/// their absolute paths. One file per attachment; collisions avoided
/// with a per-file UUID prefix.
#[tauri::command]
pub async fn agent_save_attachments(files: Vec<AttachmentIn>) -> Result<Vec<String>, String> {
    let dir = std::env::temp_dir().join("idex-attachments");
    std::fs::create_dir_all(&dir).map_err(|e| format!("create attachment dir: {e}"))?;

    let mut paths = Vec::with_capacity(files.len());
    for f in files {
        let bytes = base64_decode(f.data_base64.trim())
            .ok_or_else(|| "attachment is not valid base64".to_string())?;
        let safe = sanitize_filename(&f.name);
        let fname = format!("{}-{}", Uuid::new_v4(), safe);
        let path = dir.join(&fname);
        std::fs::write(&path, &bytes).map_err(|e| format!("write attachment: {e}"))?;
        paths.push(path.to_string_lossy().to_string());
    }
    Ok(paths)
}

/// Keep filenames boring and filesystem-safe: alnum, dot, dash, and
/// underscore survive; everything else becomes `_`. Falls back to a
/// generic name so we never write a zero-length filename.
fn sanitize_filename(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let cleaned: String = base
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '_' })
        .collect();
    let trimmed = cleaned.trim_matches('.').to_string();
    if trimmed.is_empty() { "image.png".to_string() } else { trimmed }
}

/// Minimal, dependency-free standard-base64 decoder (RFC 4648).
/// Ignores ASCII whitespace; tolerates missing/partial `=` padding.
/// Returns `None` on any invalid (non-alphabet, non-`=`) byte.
fn base64_decode(input: &str) -> Option<Vec<u8>> {
    fn val(c: u8) -> Option<u8> {
        match c {
            b'A'..=b'Z' => Some(c - b'A'),
            b'a'..=b'z' => Some(c - b'a' + 26),
            b'0'..=b'9' => Some(c - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }

    let mut out = Vec::with_capacity(input.len() / 4 * 3);
    let mut quad = [0u8; 4];
    let mut n = 0usize;
    for &c in input.as_bytes() {
        if c == b'=' || c.is_ascii_whitespace() {
            continue;
        }
        quad[n] = val(c)?;
        n += 1;
        if n == 4 {
            out.push((quad[0] << 2) | (quad[1] >> 4));
            out.push((quad[1] << 4) | (quad[2] >> 2));
            out.push((quad[2] << 6) | quad[3]);
            n = 0;
        }
    }
    match n {
        0 => {}
        2 => out.push((quad[0] << 2) | (quad[1] >> 4)),
        3 => {
            out.push((quad[0] << 2) | (quad[1] >> 4));
            out.push((quad[1] << 4) | (quad[2] >> 2));
        }
        _ => return None, // a lone leftover sextet can't form a byte
    }
    Some(out)
}

#[tauri::command]
pub async fn agent_list() -> Result<Vec<Session>, String> {
    let sessions = REG.sessions.lock();
    Ok(sessions
        .iter()
        .map(|(id, s)| Session {
            id: id.clone(),
            agent_id: s.agent_id.clone(),
            cwd: s.cwd.clone(),
            label: s.label.clone(),
            state: "idle".to_string(),
            created_at: s.created_at,
        })
        .collect())
}

/// Minimal ANSI stripper — port of the renderer-side helper. We strip CSI
/// (ESC [ ...) and OSC (ESC ] ... BEL/ST) escapes so the `clean` chunk we
/// emit to the renderer is plain text the curator can tokenize.
///
/// Operates on the &str chars rather than raw bytes so multi-byte UTF-8
/// characters (Claude Code uses plenty of box-drawing and emoji) survive
/// intact instead of being broken into garbage replacement chars.
fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            // ESC sequence
            match chars.next() {
                Some('[') => {
                    // CSI: skip until ASCII alphabetic terminator
                    while let Some(&next) = chars.peek() {
                        chars.next();
                        if next.is_ascii_alphabetic() || next == '~' {
                            break;
                        }
                    }
                }
                Some(']') => {
                    // OSC: skip until BEL or ST (ESC \)
                    while let Some(c2) = chars.next() {
                        if c2 == '\u{7}' {
                            break;
                        }
                        if c2 == '\u{1b}' {
                            if matches!(chars.peek(), Some('\\')) {
                                chars.next();
                            }
                            break;
                        }
                    }
                }
                Some(_) => {
                    // 2-char escape (eg. ESC = ESC > etc.) — drop both
                }
                None => break,
            }
            continue;
        }
        out.push(c);
    }
    out
}
