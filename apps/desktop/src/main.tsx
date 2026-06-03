import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles/index.css";
import { installTauriBridge, isTauri } from "./lib/ipc-tauri";
import { RootErrorBoundary } from "./components/RootErrorBoundary";

/**
 * Pick the right IPC backend before React mounts. Under Electron the
 * preload script has already installed `window.idex` synchronously. Under
 * Tauri we install our parallel bridge (Tauri's invoke + listen wrapped to
 * match the same shape).
 *
 * CRITICAL: rendering must NOT be gated on the bridge succeeding. The old
 * code did `await installTauriBridge()` with no guard, so if that dynamic
 * import (`@tauri-apps/api/*`) ever stalled or rejected, `render()` never
 * ran and the window stayed BLACK — the exact recurring failure. Now the
 * bridge install is best-effort with a timeout, and render() always runs.
 * The RootErrorBoundary catches any render-time throw so the worst case is
 * a readable error, never a silent blank.
 */
function renderApp() {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <RootErrorBoundary>
        <App />
      </RootErrorBoundary>
    </React.StrictMode>,
  );
}

async function bootstrap() {
  if (isTauri()) {
    try {
      await Promise.race([
        installTauriBridge(),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error("Tauri bridge install timed out")),
            5000,
          ),
        ),
      ]);
    } catch (e) {
      // Degraded mode beats a black screen: render anyway. IPC-backed
      // features will surface their own errors, which is debuggable.
      console.error("[idex] Tauri bridge failed to install; rendering anyway", e);
    }
  }
  renderApp();
}

void bootstrap().catch((e) => {
  console.error("[idex] bootstrap crashed; rendering bare app", e);
  try {
    renderApp();
  } catch (err) {
    // Absolute last resort — write the error straight into the DOM.
    const root = document.getElementById("root");
    if (root) {
      root.textContent = `IDEX failed to start: ${String(err)}`;
      root.style.cssText = "color:#fff;background:#1e1e1e;padding:32px;font:13px monospace";
    }
  }
});
