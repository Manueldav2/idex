import React from "react";

/**
 * Last line of defence against a black screen. If anything in the React
 * tree throws during render or a lifecycle, this catches it and paints a
 * readable error instead of a silent blank window — which is impossible to
 * debug from a screenshot. The message + stack are shown verbatim so the
 * actual failure is visible on-screen.
 */
interface State {
  error: Error | null;
}

export class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // Also log so it shows in the webview devtools console.
    console.error("[idex] render crash:", error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div
        style={{
          position: "fixed",
          inset: 0,
          background: "#1e1e1e",
          color: "#EEF0F3",
          font: "13px/1.5 ui-monospace, Menlo, monospace",
          padding: "32px",
          overflow: "auto",
          whiteSpace: "pre-wrap",
        }}
      >
        <div style={{ color: "#FF6B6B", fontWeight: 700, marginBottom: 12 }}>
          IDEX hit a render error
        </div>
        <div style={{ marginBottom: 16, color: "#8A91A2" }}>
          The window would otherwise be black. Details below:
        </div>
        <div style={{ color: "#FBBF24", marginBottom: 8 }}>
          {this.state.error.message}
        </div>
        <div style={{ color: "#8A91A2", fontSize: 12 }}>
          {this.state.error.stack}
        </div>
        <button
          onClick={() => location.reload()}
          style={{
            marginTop: 20,
            background: "#3D7BFF",
            color: "#fff",
            border: 0,
            borderRadius: 8,
            padding: "8px 16px",
            cursor: "pointer",
            font: "inherit",
          }}
        >
          Reload
        </button>
      </div>
    );
  }
}
