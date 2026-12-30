import { shortcuts, binding, shortcutKey } from "./Shortcuts";
import {
  ProjectPicker,
  SessionPicker,
  sessionName,
  defaultSessionName,
} from "./Switchers";
import { settingsSections, settingsPath } from "./sections";
import { useDebounced } from "./ui";
import Projects, {
  ProjectEditor,
  RecordingFields,
  info,
  projectName,
  patterns,
  normalized,
} from "./Projects";
import { Tip } from "./ui";
import "./style.css";
import { lazy, Suspense, useState, useEffect, useCallback } from "react";

import { NavLink, useNavigate, useLocation } from "react-router-dom";

import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { Component, type ReactNode } from "react";
import { Toaster, toast } from "sonner";
import { Command } from "cmdk";
import {
  LayoutGrid,
  AudioLines,
  ShieldCheck,
  Bot,
  History,
  GitBranch,
  Workflow,
  ChartNoAxesColumn,
  BookOpen,
  Package,
  Settings2,
  CircleHelp,
  Folder,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  FolderOpen,
  Minus,
  X,
  Maximize2,
  Minimize2,
  Circle,
  Square,
  Camera,
} from "lucide-react";
import {
  Button,
  Status,
  Empty,
  Modal,
  cache,
  call,
  error,
  useData,
  usePrefs,
  date,
  type Session,
  type Home,
  type PageProps,
} from "./ui";
import Overview from "./Overview";
const Settings = lazy(() => import("./Settings"));
const SessionHistory = lazy(() => import("./History"));
const pages = [
  ["projects", "Manage projects", Folder, Projects],
  ["overview", "Overview", LayoutGrid, Overview],
  ["flight", "Flight Recorder", AudioLines, lazy(() => import("./Flight"))],
  ["guardian", "Guardian", ShieldCheck, lazy(() => import("./Guardian"))],
  ["recovery", "Recovery", History, lazy(() => import("./Recovery"))],
  ["git", "Git", GitBranch, lazy(() => import("./Git"))],
  ["mcp", "MCP Manager", Workflow, lazy(() => import("./MCP"))],
  [
    "analytics",
    "Analytics",
    ChartNoAxesColumn,
    lazy(() => import("./Analytics")),
  ],
  ["memory", "Project Memory", BookOpen, lazy(() => import("./Memory"))],
  ["capsules", "Capsules", Package, lazy(() => import("./Capsules"))],
  ["agents", "AI Agents", Bot, lazy(() => import("./Agents"))],
  ["settings", "Settings", Settings2, Settings],
  ["help", "Help", CircleHelp, Settings],
] as const;

export function Chrome({
  search,
  active,
}: {
  search: () => void;
  active: () => void;
}) {
  const { native, collapsed, set } = usePrefs();
  const [max, setMax] = useState(false);
  useEffect(() => {
    const update = () => void win.isMaximized().then(setMax, error);
    update();
    const sub = win.onResized(update);
    return () => {
      void sub.then((f) => f());
    };
  }, []);
  return (
    <header data-tauri-drag-region>
      <img
        className="brand"
        data-tauri-drag-region
        src="/bbr.png"
        alt="BlackBox Recorder"
      />
      <Tip
        label={
          collapsed
            ? "Expand sidebar · " + binding("sidebar")
            : "Collapse sidebar · " + binding("sidebar")
        }
      >
        <button
          className="icon sidebar-toggle"
          aria-expanded={!collapsed}
          aria-label="Toggle sidebar"
          onClick={() => set({ collapsed: !collapsed })}
        >
          {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
        </button>
      </Tip>
      <div className="grow h-full" data-tauri-drag-region />
      <button className="search" onClick={search}>
        <Search /> Search <kbd>{binding("palette")}</kbd>
      </button>
      <RecordingStatus active={active} />
      {!native && (
        <div className="window-controls">
          <button
            title="Minimize"
            aria-label="Minimize"
            onClick={() => win.minimize().catch(error)}
          >
            <Minus />
          </button>
          <button
            title={max ? "Restore" : "Maximize"}
            aria-label={max ? "Restore" : "Maximize"}
            onClick={() => win.toggleMaximize().catch(error)}
          >
            {max ? <Minimize2 /> : <Maximize2 />}
          </button>
          <button
            title="Close (Alt+F4)"
            aria-label="Close"
            onClick={() => win.close().catch(error)}
          >
            <X />
          </button>
        </div>
      )}
    </header>
  );
}
function RecordingStatus({ active }: { active: () => void }) {
  const q = useData<Home>("home");
  const n = q.data?.sessions.filter((s) => s.status === "running").length;
  return n ? (
    <button className="recording" onClick={active}>
      <i /> Recording{n > 1 ? " · " + n : ""}
    </button>
  ) : (
    <span className="idle">
      <i /> {q.error ? "Unavailable" : q.data ? "Idle" : "Connecting"}
    </span>
  );
}
class WorkspaceBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div role="alert">
        <h2>This workspace could not be displayed</h2>
        <p>Check session status before starting another recording.</p>
        <Button onClick={() => this.setState({ failed: false })}>
          Retry workspace
        </Button>
      </div>
    ) : (
      this.props.children
    );
  }
}
function isTempTestProject(path: string) {
  return /[\\/]temp[\\/](?:bbr[-_](?:test|load|install|link|hook|guardian|hardening|calculator|client|sample)[-_][0-9a-f-]{8,}|bbr\s+stage\d+)/i.test(
    path,
  );
}
const win = getCurrentWindow();
export default function App() {
  const prefs = usePrefs();
  const { collapsed, theme, set, native, notifications, background, width } =
    prefs;
  const [modal, show] = useState("");
  const [busy, working] = useState(false);
  const [snapshot, capture] = useState(false);
  const nav = useNavigate(),
    loc = useLocation();
  const [route, , , Page] =
    pages.find((p) => "/" + p[0] === loc.pathname) ?? pages[1];
  const query = useData<Home>("home", {}, true, 5000);
  const home = query.data;
  const sessions = home?.sessions ?? [];
  const roots = home
    ? Array.from(
        new Map(
          [...(home.projects ?? []), ...sessions.map((s) => s.root)]
            .filter((r) => !info(home, r)?.removed && !isTempTestProject(r))
            .map((r) => [normalized(r), r]),
        ).values(),
      )
    : [];
  const root =
    roots.includes(prefs.root) ||
    sessions.some((s) => s.id === prefs.sid && s.root === prefs.root)
      ? prefs.root
      : (roots[0] ?? "");
  const project = home && info(home, root);
  const [historyRoot, scope] = useState("");
  const history = (r = "") => {
    scope(r);
    show("history");
  };
  const [draft, configure] = useState({
    client: prefs.client,
    exclude: prefs.exclude,
  });
  const list = sessions.filter((s) => s.root === root);
  const session = list.find((s) => s.id === prefs.sid) ?? list[0];
  const live = session?.status === "running";
  useEffect(() => {
    if (session && !prefs.sid) set({ sid: session.id });
  }, [prefs.sid, session, set]);
  const select = (s: Session, to = "/flight") => {
    set({ root: s.root, sid: s.id });
    nav(to);
  };
  const open = useCallback(() => show("add"), []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.density = prefs.density;
    document.documentElement.dataset.motion = prefs.motion ? "on" : "off";
    document.documentElement.dataset.fontSize = prefs.fontSize;
    document.documentElement.dataset.codeSize = prefs.codeSize;
    document.documentElement.dataset.lineNumbers = prefs.lineNumbers
      ? "on"
      : "off";
    document.documentElement.dataset.wrapCode = prefs.wrapCode ? "on" : "off";
  }, [
    theme,
    prefs.density,
    prefs.motion,
    prefs.fontSize,
    prefs.codeSize,
    prefs.lineNumbers,
    prefs.wrapCode,
  ]);
  useEffect(() => {
    void win
      .setDecorations(native)
      .catch(error)
      .finally(() => win.show().catch(error));
  }, [native]);
  useEffect(() => {
    void call("preferences", { background, notifications }).catch(error);
  }, [background, notifications]);
  useEffect(() => {
    const subs = [
      listen("sessions-changed", () => void cache.invalidateQueries()),
      listen<string>("recorder-error", (e) => error(e.payload)),
    ];

    return () => {
      subs.forEach((p) => void p.then((f) => f()));
    };
  }, []);
  const [name, rename] = useState("");
  const record = () => {
    rename(home && root ? defaultSessionName(home, root, Date.now()) : "");
    configure({
      client: project?.client ?? prefs.client,
      exclude: project?.exclude ?? prefs.exclude,
    });
    return root && !project?.removed
      ? show(live ? "stop" : "start")
      : live
        ? show("stop")
        : open();
  };
  const checkpoint = () => {
    capture(prefs.checkpointContents);
    show("checkpoint");
  };
  const close = () => {
    if (!busy) show("");
  };
  const resize = (x: number) => set({ width: Math.min(288, Math.max(190, x)) });
  const props: PageProps | undefined = home
    ? { home, session, root, roots, history, select, open, record, checkpoint }
    : undefined;
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        document.querySelector('[role="dialog"],[role="listbox"],[role="menu"]')
      )
        return;
      const chord = shortcutKey(e),
        id = shortcuts.find(([id]) => binding(id) === chord)?.[0];
      if (!id) return;
      if (
        (e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement) &&
        id !== "palette" &&
        id !== "refresh"
      )
        return;
      e.preventDefault();
      switch (id) {
        case "palette":
          show("palette");
          break;
        case "sidebar":
          set({ collapsed: !collapsed });
          break;
        case "add":
          if (home) open();
          break;
        case "history":
          if (home) history(root);
          break;
        case "record":
          if (home) record();
          break;
        case "checkpoint":
          if (live) checkpoint();
          else toast.info("Start recording to create a checkpoint");
          break;
        case "refresh": {
          const b = document.querySelector<HTMLButtonElement>(
            "main [data-refresh]",
          );
          if (b) b.click();
          else
            toast.promise(cache.invalidateQueries(), {
              loading: "Refreshing…",
              success: "Workspace refreshed",
              error: "Could not refresh",
            });
          break;
        }
        case "session":
        case "project": {
          const b = document.querySelector<HTMLButtonElement>(
            '[data-switcher="' + id + '"]',
          );
          if (b) b.click();
          else if (home) history(root);
          break;
        }
        default:
          nav("/" + id);
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  async function submit() {
    working(true);
    try {
      if (modal === "start") {
        const id = await call<string>("start", {
          root,
          client: draft.client,
          exclude: patterns(draft.exclude),
          recording: prefs.recording,
        });
        set({
          root,
          sid: id,
          sessionNames: { ...prefs.sessionNames, [id]: name.trim() },
        });
        toast.success("Recording started");
      } else if (modal === "stop") await call("stop", { sid: session?.id });
      else {
        await call("checkpoint", { sid: session?.id, snapshot });
        toast.success("Checkpoint created");
      }
      show("");
      void cache.invalidateQueries();
    } catch (e) {
      error(e);
    } finally {
      working(false);
    }
  }
  return (
    <>
      <Chrome
        search={() => show("palette")}
        active={() => {
          const s = sessions.find((s) => s.status === "running");
          if (s) select(s);
        }}
      />
      <div className="body">
        <aside
          className={collapsed ? "collapsed" : ""}
          style={{ width: collapsed ? 58 : width }}
        >
          {home && (
            <ProjectPicker
              home={home}
              root={root}
              roots={roots}
              add={open}
              edit={() => show("edit")}
            />
          )}
          <nav>
            {pages
              .filter(([to]) => to !== "projects")
              .map(([to, label, Icon]) => (
                <div
                  key={to}
                  className={to === "agents" ? "push" : undefined}
                  style={{ display: "contents" }}
                >
                  {to === "mcp" && (
                    <div className="navDivider" role="separator" />
                  )}
                  <Tip label={label}>
                    <NavLink
                      to={"/" + to}
                      aria-label={label}
                      className={
                        (to === "agents" ? "push " : "") +
                        (to === route ? "selected" : "")
                      }
                    >
                      <Icon />
                      <span>{label}</span>
                    </NavLink>
                  </Tip>
                </div>
              ))}
          </nav>
          {!collapsed && (
            <div
              className="resize"
              role="separator"
              aria-label="Sidebar width"
              aria-orientation="vertical"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowRight")
                  resize(width + (e.key === "ArrowLeft" ? -10 : 10));
              }}
              onPointerDown={(e) =>
                e.currentTarget.setPointerCapture(e.pointerId)
              }
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId))
                  resize(e.clientX);
              }}
            />
          )}
        </aside>
        <div className="workspace">
          {home && !home.protected && (
            <button className="warn" onClick={() => nav("/settings#privacy")}>
              Plaintext store · Review migration in Privacy &amp; Security
            </button>
          )}
          {session &&
            [
              "overview",
              "flight",
              "guardian",
              "recovery",
              "git",
              "mcp",
              "capsules",
            ].includes(route) && (
              <div className="session bar">
                <SessionPicker
                  home={home!}
                  current={session}
                  list={list}
                  history={() => history(root)}
                  newSession={record}
                />
                <Button variant="ghost" onClick={() => history(root)}>
                  History
                </Button>
                {(() => {
                  const activeRec = sessions.find(
                    (x) => x.status === "running" && x.id !== session.id,
                  );
                  return activeRec ? (
                    <Button
                      className="sm"
                      onClick={() => select(activeRec, "/" + route)}
                    >
                      <span className="sessionDot live" />
                      Active recording · {projectName(home!, activeRec.root)}
                    </Button>
                  ) : null;
                })()}
                <span className="grow" />
                {["overview", "flight", "recovery"].includes(route) && (
                  <>
                    {live && (
                      <Button onClick={checkpoint}>
                        <Camera />
                        Checkpoint
                      </Button>
                    )}
                    <Button
                      variant={live ? "default" : "primary"}
                      disabled={busy || session.status === "stopping"}
                      onClick={record}
                    >
                      {live ? <Square /> : <Circle />}
                      {live
                        ? "Stop recording"
                        : session.status === "stopping"
                          ? "Stopping…"
                          : "Start recording"}
                    </Button>
                  </>
                )}
              </div>
            )}
          <main key={route}>
            <Status query={query} />
            {query.error && (
              <Button onClick={() => query.refetch()}>Retry</Button>
            )}
            {props && (
              <Suspense
                fallback={
                  <div className="workspaceLoader" role="status">
                    <span className="loaderSpinner" />
                    <span>Loading workspace…</span>
                  </div>
                }
              >
                <WorkspaceBoundary key={route + (session?.id ?? root)}>
                  <div className="page">
                    {!session &&
                    ["flight", "guardian", "recovery", "memory"].includes(
                      route,
                    ) ? (
                      <Empty
                        title={
                          root ? "No sessions recorded yet" : "No project selected"
                        }
                        description={
                          root
                            ? "Start a recording for " +
                              projectName(home!, root) +
                              " to populate this workspace."
                            : "Add a local project folder to begin recording and inspecting development activity."
                        }
                      >
                        <Button variant="primary" onClick={root ? record : open}>
                          {root ? <Circle /> : <FolderOpen />}
                          {root ? "Start recording" : "Add project"}
                        </Button>
                      </Empty>
                    ) : (
                      <Page
                        key={(session?.id ?? root) + loc.search}
                        {...props}
                      />
                    )}
                  </div>
                </WorkspaceBoundary>
              </Suspense>
            )}
          </main>
        </div>
      </div>
      {modal === "edit" && home && (
        <ProjectEditor editing={root} roots={roots} home={home} close={close} />
      )}
      {modal === "add" && home && (
        <ProjectEditor home={home} roots={roots} close={close} />
      )}
      {modal === "history" && (
        <Suspense fallback={null}>
          <SessionHistory
            home={home!}
            sessions={
              historyRoot
                ? sessions.filter((s) => s.root === historyRoot)
                : sessions
            }
            select={select}
            close={close}
          />
        </Suspense>
      )}
      {modal === "palette" && props && <Palette {...props} close={close} />}
      {["checkpoint", "start", "stop"].includes(modal) && (
        <Modal
          title={
            modal === "checkpoint"
              ? "Create checkpoint"
              : modal === "start"
                ? "New session & start recording"
                : "Stop recording"
          }
          close={close}
        >
          <p className="path mb-2">{root}</p>
          {modal === "start" ? (
            <>
              <label>
                Session name
                <input
                  maxLength={96}
                  value={name}
                  onChange={(e) => rename(e.target.value)}
                  placeholder="Project and start time"
                />
              </label>
              <RecordingFields
                {...draft}
                change={(v) => configure({ ...draft, ...v })}
              />
              <p className="mt-2">
                BlackBox Recorder creates the session and starts recording
                immediately. The client label alone records files and Git.
                Connect hooks or a live stream in AI Agents.
                {prefs.recording.output_bytes > 0 && " Redacted command and output capture is enabled."}
                {(prefs.recording.triggers.length > 0 || prefs.recording.interval_seconds > 0) &&
                  (prefs.recording.snapshot ? " Automatic snapshots include file contents." : " Automatic checkpoints store hashes only.")}
              </p>
            </>
          ) : modal === "stop" ? (
            <p>
              Finish session {session?.id.slice(0, 8)} after a final scan.
              Complete any checks or gateway calls first.
            </p>
          ) : (
            <>
              <label className="bar">
                <input
                  type="checkbox"
                  checked={snapshot}
                  onChange={(e) => capture(e.target.checked)}
                />{" "}
                Include file contents for recovery
              </label>
              <p>
                {snapshot
                  ? "Captures eligible files up to 64 MiB total. Review exclusions before continuing."
                  : "Hashes only. This checkpoint can compare changes but cannot restore files."}
              </p>
            </>
          )}
          <div className="actions">
            <Button disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button disabled={busy} variant="primary" onClick={submit}>
              {busy
                ? "Working…"
                : modal === "checkpoint"
                  ? "Create checkpoint"
                  : modal === "start"
                    ? "Start recording"
                    : "Stop recording"}
            </Button>
          </div>
        </Modal>
      )}
      <Toaster
        position="bottom-right"
        offset={18}
        theme={
          theme === "light" ? "light" : theme === "dark" ? "dark" : "system"
        }
        toastOptions={{ className: "notice" }}
        closeButton
      />
    </>
  );
}
type Matches = {
  events: [string, number, number, string][];
  points: [string, string, number, boolean][];
};
function Palette({
  home,
  session,
  roots,
  root,
  open,
  record,
  checkpoint,
  history,
  select,
  close,
}: PageProps & { close: () => void }) {
  const [text, find] = useState(""),
    term = useDebounced(text.trim()),
    nav = useNavigate(),
    p = usePrefs();
  const results = useData<Matches>("search", { term }, term.length >= 2);
  const notes = useData<{ id: string; kind: string; body: string }[]>(
    "notes",
    { sid: session?.id, search: term, offset: 0 },
    !!session && term.length >= 2,
  );
  const matches = (s: string) =>
    s.toLowerCase().includes(text.trim().toLowerCase());
  const go = (path: string) => {
    close();
    nav(path);
  };
  const jump = (id: string, path: string) => {
    const s = home.sessions.find((x) => x.id === id);
    if (s) {
      close();
      select(s, path);
    }
  };
  return (
    <Modal title="Search & commands" close={close}>
      <Command loop shouldFilter={false} className="palette">
        <Command.Input
          value={text}
          onValueChange={find}
          maxLength={120}
          placeholder="Projects, events, settings or commands…"
          autoFocus
        />
        <Command.List>
          <Command.Empty>
            {results.isFetching || notes.isFetching
              ? "Searching…"
              : "No matches"}
          </Command.Empty>
          <Command.Group heading="Commands">
            {matches("Switch project") && (
              <Command.Item
                onSelect={() => {
                  close();
                  requestAnimationFrame(() =>
                    document
                      .querySelector<HTMLButtonElement>(
                        '[data-switcher="project"]',
                      )
                      ?.click(),
                  );
                }}
              >
                <Folder />
                Switch project<kbd>{binding("project")}</kbd>
              </Command.Item>
            )}
            {matches("Keyboard shortcuts") && (
              <Command.Item onSelect={() => go("/settings#keyboard")}>
                <Settings2 />
                Keyboard shortcuts
              </Command.Item>
            )}
            {matches("Add project") && (
              <Command.Item onSelect={open}>
                <FolderOpen />
                Add project<kbd>{binding("add")}</kbd>
              </Command.Item>
            )}
            {matches("Session history") && (
              <Command.Item onSelect={() => history()}>
                <History />
                Session history
              </Command.Item>
            )}
            {root &&
              matches(
                (session?.status === "running" ? "Stop" : "Start") +
                  " recording",
              ) && (
                <Command.Item onSelect={record}>
                  <Circle />
                  {session?.status === "running" ? "Stop" : "Start"} recording
                </Command.Item>
              )}
            {session?.status === "running" && matches("Create checkpoint") && (
              <Command.Item onSelect={checkpoint}>
                <Camera />
                Create checkpoint
              </Command.Item>
            )}
          </Command.Group>
          <Command.Group heading="Projects">
            {roots
              .filter((r) => matches(projectName(home, r) + " " + r))
              .slice(0, 6)
              .map((r) => (
                <Command.Item
                  key={r}
                  value={"project " + r}
                  onSelect={() => {
                    p.set({ root: r, sid: "" });
                    go("/overview");
                  }}
                >
                  <Folder />
                  {projectName(home, r)}
                  <small className="truncate">{r}</small>
                </Command.Item>
              ))}
          </Command.Group>
          <Command.Group heading="Workspaces">
            {pages
              .filter(([, label]) => matches(label))
              .map(([to, label, I]) => (
                <Command.Item key={to} onSelect={() => go("/" + to)}>
                  <I />
                  {label}
                  <kbd>{binding(to)}</kbd>
                </Command.Item>
              ))}
          </Command.Group>
          <Command.Group heading="Sessions">
            {home.sessions
              .filter((s) =>
                matches(
                  [
                    s.id,
                    projectName(home, s.root),
                    date(s.started_ms),
                    s.client,
                    p.sessionNames[s.id],
                  ].join(" "),
                ),
              )
              .slice(0, 8)
              .map((s) => (
                <Command.Item
                  value={s.id}
                  key={s.id}
                  onSelect={() => jump(s.id, "/flight")}
                >
                  <History />
                  {sessionName(home, s)}
                  <small>{s.id.slice(0, 8)}</small>
                </Command.Item>
              ))}
          </Command.Group>
          {term === text.trim() && term.length >= 2 && (
            <>
              <Command.Group heading="Checkpoints">
                {results.data?.points.map(([sid, id, at, snap]) => (
                  <Command.Item
                    key={id}
                    value={id}
                    onSelect={() => jump(sid, "/recovery?point=" + id)}
                  >
                    <Camera />
                    {snap ? "Snapshot" : "Hashes only"} · {id.slice(0, 8)}
                    <small>{date(at)}</small>
                  </Command.Item>
                ))}
              </Command.Group>
              <Command.Group heading="Events">
                {results.data?.events.map(([sid, id, at, kind]) => (
                  <Command.Item
                    key={id}
                    onSelect={() => jump(sid, "/flight?search=%23" + id)}
                  >
                    <AudioLines />
                    {kind.replaceAll(".", " ")} · #{id}
                    <small>{date(at)}</small>
                  </Command.Item>
                ))}
              </Command.Group>
              <Command.Group heading="Project memory">
                {notes.data?.slice(0, 5).map((n) => (
                  <Command.Item
                    value={n.id}
                    key={n.id}
                    onSelect={() =>
                      go("/memory?search=" + encodeURIComponent(term))
                    }
                  >
                    <BookOpen />
                    {n.kind}
                    <small className="truncate">{n.body.slice(0, 90)}</small>
                  </Command.Item>
                ))}
              </Command.Group>
              <Status query={results} />
              {session && <Status query={notes} />}
            </>
          )}
          <Command.Group heading="Settings">
            {settingsSections
              .filter(([name, , keys]) => matches(name + " " + keys))
              .map(([name, I, keys]) => (
                <Command.Item
                  key={name}
                  value={"settings " + name}
                  onSelect={() => go(settingsPath(name))}
                >
                  <I />
                  {name}
                  <small className="truncate">{keys}</small>
                </Command.Item>
              ))}
          </Command.Group>
        </Command.List>
        <p className="mt-3">↑ ↓ Navigate　 Enter Open　 Esc Close</p>
      </Command>
    </Modal>
  );
}
