import { useEffect } from "react";
import { useSettings } from "./store/settings";
import { useAgent } from "./store/agent";
import { useChat } from "./store/chat";
import { useFeed } from "./store/feed";
import { useAutopilot } from "./store/autopilot";
import { Setup } from "./components/Setup";
import { Cockpit } from "./components/Cockpit";

export default function App() {
  const { config, loaded, load } = useSettings();

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const offAgent = useAgent.getState().bindStreams();
    const offChat = useChat.getState().bind();
    const offFeed = useFeed.getState().bindToAgent();
    const offAutopilot = useAutopilot.getState().bindToAgent();
    return () => {
      offAgent();
      offChat();
      offFeed();
      offAutopilot();
    };
  }, []);

  // With Tauri's native drag-drop disabled (so the composer can receive
  // HTML5 file drops), a file dropped ANYWHERE else would make the webview
  // navigate to the file:// URL and blank the app. Swallow the default for
  // every drag/drop at the window level; the composer's own drop zone still
  // gets its React onDrop and handles the attachment.
  useEffect(() => {
    const prevent = (e: DragEvent) => e.preventDefault();
    window.addEventListener("dragover", prevent);
    window.addEventListener("drop", prevent);
    return () => {
      window.removeEventListener("dragover", prevent);
      window.removeEventListener("drop", prevent);
    };
  }, []);

  if (!loaded) {
    return <BootSplash />;
  }

  if (!config.privacyDisclosureAccepted) {
    return <Setup />;
  }

  return <Cockpit />;
}

function BootSplash() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-ink-0">
      <pre className="text-text-secondary text-xs leading-tight font-mono opacity-60 select-none">
{`  ┌──────────────┐
  │   I D E X    │
  └──────────────┘`}
      </pre>
    </div>
  );
}
