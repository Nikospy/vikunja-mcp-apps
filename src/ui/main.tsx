import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { AnyView } from "../shared/views";
import { type Bridge, connect, type HostInfo } from "./bridge";
import { Detail } from "./components/Detail";
import { ToastView } from "./components/bits";
import { setLocale, setTimeZone } from "./lib/format";
import { type Store, StoreProvider, useStore } from "./store";
import "./styles/tokens.css";
import "./styles/app.css";
import { Board } from "./views/Board";
import { Dashboard } from "./views/Dashboard";
import { List } from "./views/List";
import { Sprint } from "./views/Sprint";
import { Timeline } from "./views/Timeline";
import { registerViewTools } from "./webmcp";

const LOADING_TEXT: Record<string, string> = {
  vikunja_show_dashboard: "Loading your overview…",
  vikunja_show_board: "Loading the board…",
  vikunja_show_timeline: "Loading the timeline…",
  vikunja_show_sprint: "Loading the sprint…",
  vikunja_show_tasks: "Loading tasks…",
};

type Phase = { kind: "connecting" } | { kind: "loading"; tool?: string } | { kind: "error"; message: string } | { kind: "cancelled" } | { kind: "ready"; view: AnyView };

function Root() {
  const [phase, setPhase] = useState<Phase>({ kind: "connecting" });
  const [host, setHost] = useState<HostInfo>({ displayMode: "inline", canFullscreen: false, locale: navigator.language || "en-US" });
  const [bridge, setBridge] = useState<Bridge | null>(null);
  const live = useRef<{ store: Store | null; view: AnyView | null }>({ store: null, view: null });

  useEffect(() => {
    let tool: string | undefined;
    connect({
      onInput: (name) => {
        tool = name ?? tool;
        setPhase((p) => (p.kind === "ready" ? p : { kind: "loading", tool }));
      },
      onResult: (r) => {
        const view = r.structured as AnyView | undefined;
        if (r.isError || !view || !("view" in view)) {
          setPhase({ kind: "error", message: readError(r.text) });
          return;
        }
        if (view.timezone) setTimeZone(view.timezone);
        live.current.view = view;
        setPhase({ kind: "ready", view });
      },
      onCancelled: () => setPhase((p) => (p.kind === "ready" ? p : { kind: "cancelled" })),
      onHost: (h) => {
        setLocale(h.locale);
        setHost(h);
      },
    }, (app) => registerViewTools(app, () => live.current))
      .then((b) => {
        setBridge(b);
        setPhase((p) => (p.kind === "connecting" ? { kind: "loading", tool } : p));
      })
      .catch((err) => setPhase({ kind: "error", message: `Could not connect to the host: ${(err as Error).message}` }));
  }, []);

  useEffect(() => {
    document.documentElement.dataset.display = host.displayMode;
  }, [host.displayMode]);

  if (phase.kind === "ready" && bridge) {
    return (
      <StoreProvider key={phase.view.generatedAt} bridge={bridge} initial={phase.view} host={host} onView={(v) => (live.current.view = v)}>
        <Shell storeRef={live} />
      </StoreProvider>
    );
  }
  return (
    <main className="app app-state" aria-busy={phase.kind === "loading" || phase.kind === "connecting"}>
      {phase.kind === "error" ? (
        <div className="state state-error" role="alert">
          <p className="empty-title">Could not load this view</p>
          <p className="empty-text">{phase.message}</p>
        </div>
      ) : phase.kind === "cancelled" ? (
        <div className="state">
          <p className="empty-text">The request was cancelled.</p>
        </div>
      ) : (
        <div className="state">
          <span className="loader" aria-hidden="true" />
          <p className="empty-text">{phase.kind === "loading" && phase.tool ? LOADING_TEXT[phase.tool] ?? "Loading…" : "Loading…"}</p>
          <div className="skeleton" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        </div>
      )}
    </main>
  );
}

function Shell({ storeRef }: { storeRef: React.MutableRefObject<{ store: Store | null; view: AnyView | null }> }) {
  const store = useStore();
  storeRef.current.store = store;
  storeRef.current.view = store.view;
  const v = store.view;
  return (
    <main className={`app app-${v.view}${store.selectedId !== null ? " has-detail" : ""}`}>
      <div className="app-body">
        {v.view === "dashboard" ? <Dashboard view={v} /> : null}
        {v.view === "board" ? <Board view={v} /> : null}
        {v.view === "timeline" ? <Timeline view={v} /> : null}
        {v.view === "sprint" ? <Sprint view={v} /> : null}
        {v.view === "list" ? <List view={v} /> : null}
      </div>
      <Detail />
      <ToastView />
    </main>
  );
}

function readError(text: string): string {
  try {
    const parsed = JSON.parse(text);
    return [parsed.error, ...(parsed.next ?? [])].filter(Boolean).join(" ");
  } catch {
    return text || "The server returned no data.";
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
