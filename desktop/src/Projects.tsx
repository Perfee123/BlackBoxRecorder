import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { DropdownMenu } from "radix-ui";
import {
  Folder,
  Boxes,
  Globe,
  Terminal,
  AppWindow,
  Database,
  Plus,
  Trash2,
  Pencil,
  ChevronRight,
  History,
  Check,
  Pin,
  FolderOpen,
  LayoutGrid,
  List,
  MoreHorizontal,
  GitBranch,
  AlertTriangle,
  Play,
} from "lucide-react";
import {
  Button,
  Header,
  Modal,
  Choice,
  Empty,
  Row,
  Status,
  StatusIndicator,
  Tip,
  act,
  bytes,
  call,
  cache,
  error,
  clientName,
  date,
  nameOf,
  profiles,
  useData,
  usePrefs,
  type Home,
  type PageProps,
  type Project,
  type Session,
} from "./ui";
import { toast } from "sonner";

const icons = { Folder, Boxes, Globe, Terminal, AppWindow, Database };

export const normalized = (s: string) =>
  s
    .replaceAll("\\", "/")
    .replace(/^\/\/\?\//, "")
    .replace(/\/+$/, "")
    .toLowerCase();

export const projectKey = (h: Home, r: string) =>
  JSON.stringify([normalized(h.directory), normalized(r)]);

export function info(home: Home, r: string): Project | undefined {
  return usePrefs.getState().projects[projectKey(home, r)];
}

export function projectName(h: Home, r: string) {
  return info(h, r)?.name || nameOf(r);
}

export function ProjectIcon({ icon }: { icon?: string }) {
  const I = icons[icon as keyof typeof icons] ?? Folder;
  return <I />;
}

export const patterns = (exclude: string) =>
  exclude
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

export function RecordingFields({
  client,
  exclude,
  change,
}: {
  client: string;
  exclude: string;
  change: (v: Partial<Project>) => void;
}) {
  return (
    <>
      <label>
        Agent label
        <Choice
          value={client}
          onChange={(e) => change({ client: e.target.value })}
        >
          {Object.entries(profiles).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Choice>
      </label>
      <label>
        Additional exclusions
        <input
          value={exclude}
          placeholder="private-*, customer-data"
          onChange={(e) => change({ exclude: e.target.value })}
        />
      </label>
      <p>
        Separate file or folder names with commas. One * wildcard per name.
        Built-in exclusions always apply.
      </p>
    </>
  );
}

export function ProjectEditor({
  home,
  roots,
  editing = "",
  close,
}: {
  home: Home;
  roots: string[];
  editing?: string;
  close: () => void;
}) {
  const p = usePrefs(),
    nav = useNavigate();
  const [root, setRoot] = useState(editing),
    [issue, fail] = useState(""),
    [busy, work] = useState(false);
  const [draft, set] = useState<Project>({
    name: nameOf(root),
    client: p.client,
    exclude: p.exclude,
    icon: "Folder",
    ...info(home, root),
    removed: false,
  });
  const change = (v: Partial<Project>) => set((old) => ({ ...old, ...v }));
  const duplicate =
    !editing && roots.some((r) => normalized(r) === normalized(root));
  async function pick() {
    work(true);
    fail("");
    try {
      const r = await call<string | null>("project");
      if (r) {
        setRoot(r);
        change({
          name:
            draft.name && draft.name !== nameOf(root) ? draft.name : nameOf(r),
          ...info(home, r),
          removed: false,
        });
      }
    } catch (e) {
      fail(String(e));
    } finally {
      work(false);
    }
  }
  async function save() {
    if (!root || duplicate || !draft.name.trim()) return;
    work(true);
    fail("");
    try {
      await call("registerProject", { root, exclude: patterns(draft.exclude) });
      p.set({
        projects: {
          ...p.projects,
          [projectKey(home, root)]: { ...draft, name: draft.name.trim() },
        },
        ...(!editing ? { root, sid: "", onboarded: true } : {}),
      });
      await cache.invalidateQueries({ queryKey: ["home"] });
      close();
      if (!editing) nav("/overview");
    } catch (e) {
      fail(String(e));
    } finally {
      work(false);
    }
  }
  return (
    <Modal
      title={editing ? "Edit project" : "Add project"}
      close={() => !busy && close()}
    >
      <div className="directory">
        <Folder />
        <div className="grow min-w-0">
          <strong>Source directory</strong>
          <p className="path truncate">{root || "Choose a local project folder"}</p>
        </div>
        {!editing && (
          <Button disabled={busy} onClick={pick}>
            <Folder />
            {busy ? "Opening…" : "Browse…"}
          </Button>
        )}
      </div>
      {duplicate && (
        <p role="alert" className="warn mt-2">
          This directory is already registered. Choose it in the project
          selector.
        </p>
      )}
      <label>
        Project name
        <input
          maxLength={80}
          value={draft.name}
          onChange={(e) => change({ name: e.target.value })}
        />
      </label>
      <strong>Project icon</strong>
      <div className="segments mt-2 mb-4">
        {Object.entries(icons).map(([key, I]) => (
          <Tip key={key} label={key}>
            <button
              aria-label={key}
              aria-pressed={draft.icon === key}
              onClick={() => change({ icon: key })}
            >
              <I />
            </button>
          </Tip>
        ))}
      </div>
      <RecordingFields {...draft} change={change} />
      {issue && (
        <p role="alert" className="warn mt-2">
          {issue}
        </p>
      )}
      <div className="actions">
        <Button disabled={busy} onClick={close}>
          Cancel
        </Button>
        <Button
          disabled={!draft.name.trim() || !root || duplicate || busy}
          variant="primary"
          onClick={save}
        >
          {busy ? "Working…" : editing ? "Save changes" : "Add project"}
        </Button>
      </div>
    </Modal>
  );
}

type ProjectStatsData = {
  sessions: number;
  events: number;
  checkpoints: number;
  recovery_points: number;
  memory_notes: number;
  running: number;
  storage_bytes?: number;
  last_ms?: number | null;
  exists?: boolean;
};

function ProjectMeta({
  r,
  sessions,
}: {
  r: string;
  sessions: Session[];
}) {
  const stats = useData<ProjectStatsData>("projectStats", { root: r });
  const latestBranch = sessions.find((s) => s.branch)?.branch;
  const lastMs = stats.data?.last_ms ?? sessions[0]?.started_ms;
  const missing = stats.data?.exists === false;

  return (
    <>
      {missing && (
        <p className="statusInd amber" style={{ fontSize: 11.5 }}>
          <AlertTriangle /> Directory missing or relocated
        </p>
      )}
      {latestBranch && (
        <div className="bar" style={{ gap: 6 }}>
          <span className="branchLabel">
            <GitBranch />
            <span className="truncate">{latestBranch}</span>
          </span>
        </div>
      )}
      <div className="projectMetaGrid">
        <div>
          <small>Sessions</small>
          <strong>{sessions.length}</strong>
        </div>
        <div>
          <small>Storage</small>
          <strong>
            {stats.data?.storage_bytes != null
              ? bytes(stats.data.storage_bytes)
              : "—"}
          </strong>
        </div>
        <div>
          <small>Last activity</small>
          <strong>{lastMs ? date(lastMs).split(",")[0] : "—"}</strong>
        </div>
      </div>
    </>
  );
}

export default function Projects({
  home,
  roots,
  root,
  open,
  history,
  record,
}: PageProps) {
  const p = usePrefs(),
    nav = useNavigate(),
    [query, find] = useState(""),
    [sort, setSort] = useState<"recent" | "name" | "sessions">("recent"),
    [layout, setLayout] = useState<"grid" | "list">("grid"),
    [target, setTarget] = useState(""),
    [modal, show] = useState("");
  const [deleting, setDeleting] = useState(false);

  const pinnedSet = new Set(p.pinnedProjects.map(normalized));
  const list = roots
    .filter((r) =>
      (r + " " + projectName(home, r))
        .toLowerCase()
        .includes(query.toLowerCase()),
    )
    .sort((a, b) => {
      const pa = pinnedSet.has(normalized(a)) ? 1 : 0;
      const pb = pinnedSet.has(normalized(b)) ? 1 : 0;
      if (pa !== pb) return pb - pa;
      if (sort === "name")
        return projectName(home, a).localeCompare(projectName(home, b));
      if (sort === "sessions")
        return (
          home.sessions.filter((s) => s.root === b).length -
          home.sessions.filter((s) => s.root === a).length
        );
      const ta =
        p.recent[projectKey(home, a)] ??
        home.sessions.find((s) => s.root === a)?.started_ms ??
        0;
      const tb =
        p.recent[projectKey(home, b)] ??
        home.sessions.find((s) => s.root === b)?.started_ms ??
        0;
      return tb - ta;
    });

  const activeRoot = target || root || list[0] || "";
  const activeProject = (activeRoot && info(home, activeRoot)) || undefined;
  const stats = useData<ProjectStatsData>(
    "projectStats",
    { root: activeRoot },
    modal === "delete" && !!activeRoot,
  );

  const close = () => {
    if (!deleting) show("");
  };

  const openProject = (r: string, to = "/overview") => {
    p.set({
      root: r,
      sid: r === root ? p.sid : "",
      recent: { ...p.recent, [projectKey(home, r)]: Date.now() },
    });
    nav(to);
  };

  const togglePin = (r: string) => {
    const key = normalized(r);
    const has = pinnedSet.has(key);
    p.set({
      pinnedProjects: has
        ? p.pinnedProjects.filter((x) => normalized(x) !== key)
        : [...p.pinnedProjects, r],
    });
  };

  const renderMenu = (r: string) => {
    const isPinned = pinnedSet.has(normalized(r));
    return (
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            className="icon"
            aria-label="Project actions"
          >
            <MoreHorizontal />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="menu" align="end" sideOffset={4} style={{ minWidth: 200 }}>
            <DropdownMenu.Item className="option" onSelect={() => openProject(r)}>
              <span className="bar"><ChevronRight style={{ width: 13, height: 13 }} />Open project</span>
            </DropdownMenu.Item>
            <DropdownMenu.Item className="option" onSelect={() => void act("openFolder", { path: r })}>
              <span className="bar"><FolderOpen style={{ width: 13, height: 13 }} />Open in File Explorer</span>
            </DropdownMenu.Item>
            <DropdownMenu.Item className="option" onSelect={() => { setTarget(r); show("edit"); }}>
              <span className="bar"><Pencil style={{ width: 13, height: 13 }} />Rename &amp; settings</span>
            </DropdownMenu.Item>
            <DropdownMenu.Item className="option" onSelect={() => togglePin(r)}>
              <span className="bar"><Pin style={{ width: 13, height: 13 }} />{isPinned ? "Unpin project" : "Pin project"}</span>
            </DropdownMenu.Item>
            <DropdownMenu.Item className="option" onSelect={() => { openProject(r); setTimeout(record, 50); }}>
              <span className="bar"><Play style={{ width: 13, height: 13 }} />Start recording</span>
            </DropdownMenu.Item>
            <DropdownMenu.Item className="option" onSelect={() => history(r)}>
              <span className="bar"><History style={{ width: 13, height: 13 }} />View session history</span>
            </DropdownMenu.Item>
            <DropdownMenu.Separator style={{ height: 1, background: "var(--hair)", margin: "4px 0" }} />
            <DropdownMenu.Item className="option" onSelect={() => { setTarget(r); show("remove"); }}>
              <span className="bar"><Trash2 style={{ width: 13, height: 13 }} />Remove project</span>
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    );
  };

  return (
    <>
      <Header
        title="Manage projects"
        sub={`${roots.length} registered ${roots.length === 1 ? "project" : "projects"}`}
      >
        <Button onClick={() => history()}>All recordings</Button>
        <Button variant="primary" onClick={open}>
          <Plus />
          Add project
        </Button>
      </Header>

      <div className="bar wrap mb-4">
        <input
          type="search"
          aria-label="Find projects"
          placeholder="Search name or directory…"
          className="grow"
          style={{ minWidth: 220 }}
          value={query}
          onChange={(e) => find(e.target.value)}
        />
        <Choice
          aria-label="Sort projects"
          value={sort}
          onChange={(e) => setSort(e.target.value as typeof sort)}
        >
          <option value="recent">Recent activity</option>
          <option value="name">Name (A–Z)</option>
          <option value="sessions">Most sessions</option>
        </Choice>
        <div className="segments" role="group" aria-label="Layout">
          <button
            type="button"
            aria-label="Grid layout"
            aria-pressed={layout === "grid"}
            onClick={() => setLayout("grid")}
          >
            <LayoutGrid style={{ width: 14, height: 14 }} />
          </button>
          <button
            type="button"
            aria-label="List layout"
            aria-pressed={layout === "list"}
            onClick={() => setLayout("list")}
          >
            <List style={{ width: 14, height: 14 }} />
          </button>
        </div>
      </div>

      {!list.length ? (
        <div className="panel">
          <Empty
            title={query ? "No matching projects" : "Add your first project"}
            description="Choose a local folder to set recording preferences and start tracking development activity."
          >
            {!query && (
              <Button variant="primary" onClick={open}>
                <Plus />
                Add project
              </Button>
            )}
          </Empty>
        </div>
      ) : layout === "grid" ? (
        <div className="projectGrid">
          {list.map((r) => {
            const sessions = home.sessions.filter((s) => s.root === r);
            const live = sessions.some((s) => s.status === "running");
            const isPinned = pinnedSet.has(normalized(r));
            const proj = info(home, r);
            return (
              <div className="projectCard" key={r} data-active={r === root}>
                <div className="bar" style={{ gap: 10 }}>
                  <ProjectIcon icon={proj?.icon} />
                  <div className="grow min-w-0">
                    <div className="bar" style={{ gap: 6 }}>
                      <strong className="truncate" style={{ fontSize: 13.5 }}>
                        {projectName(home, r)}
                      </strong>
                      {isPinned && (
                        <Pin style={{ width: 12, height: 12, color: "var(--orange)" }} />
                      )}
                    </div>
                    <p className="path truncate" title={r} style={{ fontSize: 11 }}>
                      {r}
                    </p>
                  </div>
                  {renderMenu(r)}
                </div>

                <div className="bar wrap" style={{ gap: 10 }}>
                  <StatusIndicator
                    tone={live ? "good" : "neutral"}
                    label={live ? "Recording" : "Idle"}
                  />
                  <small className="muted">
                    {clientName(proj?.client ?? p.client)}
                  </small>
                </div>

                <ProjectMeta r={r} sessions={sessions} />

                <div className="bar" style={{ gap: 6, marginTop: "auto" }}>
                  <Button
                    variant={r === root ? "default" : "primary"}
                    className="sm"
                    onClick={() => openProject(r)}
                  >
                    {r === root ? (
                      <>
                        <Check /> Current
                      </>
                    ) : (
                      <>
                        Open <ChevronRight />
                      </>
                    )}
                  </Button>
                  <Button className="sm" variant="ghost" onClick={() => history(r)}>
                    <History />
                    History
                  </Button>
                  <span className="grow" />
                  <Button
                    className="sm"
                    variant="ghost"
                    aria-label="Remove project"
                    title="Remove project (keeps recordings)"
                    onClick={() => {
                      setTarget(r);
                      show("remove");
                    }}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="panel">
          {list.map((r) => {
            const sessions = home.sessions.filter((s) => s.root === r);
            const live = sessions.some((s) => s.status === "running");
            const isPinned = pinnedSet.has(normalized(r));
            const branch = sessions.find((s) => s.branch)?.branch;
            return (
              <div className="row" key={r}>
                <ProjectIcon icon={info(home, r)?.icon} />
                <div className="grow min-w-0">
                  <div className="bar" style={{ gap: 6 }}>
                    <strong className="truncate">{projectName(home, r)}</strong>
                    {isPinned && (
                      <Pin style={{ width: 11, height: 11, color: "var(--orange)" }} />
                    )}
                    {branch && (
                      <span className="branchLabel">
                        <GitBranch />
                        {branch}
                      </span>
                    )}
                  </div>
                  <p className="path truncate" title={r} style={{ fontSize: 11.5 }}>
                    {r}
                  </p>
                </div>
                <StatusIndicator
                  tone={live ? "good" : "neutral"}
                  label={live ? "Recording" : "Idle"}
                />
                <small className="tabular-nums muted" style={{ minWidth: 74, textAlign: "right" }}>
                  {sessions.length} {sessions.length === 1 ? "session" : "sessions"}
                </small>
                <Button className="sm" onClick={() => openProject(r)}>
                  Open
                </Button>
                <Button
                  className="sm"
                  variant="ghost"
                  aria-label="Remove project"
                  title="Remove project (keeps recordings)"
                  onClick={() => {
                    setTarget(r);
                    show("remove");
                  }}
                >
                  <Trash2 />
                </Button>
                {renderMenu(r)}
              </div>
            );
          })}
        </div>
      )}

      {modal === "edit" && activeRoot && (
        <ProjectEditor
          editing={activeRoot}
          roots={roots}
          home={home}
          close={close}
        />
      )}
      {modal === "remove" && activeRoot && (
        <Modal
          title={"Remove " + projectName(home, activeRoot) + "?"}
          close={close}
        >
          <p className="mb-3">
            Your source folder on disk is never modified or deleted. Choose
            whether to keep or permanently erase associated recordings:
          </p>
          <div className="panel mb-3">
            <Row
              label="Remove project"
              hint="Hides this project on this device. The source folder stays untouched. Recordings and checkpoints remain available under All recordings."
            />
            <Row
              label="Delete project and recordings"
              hint="Permanently deletes all sessions, events, checkpoints, and project memory from the local database."
            />
          </div>
          <div className="actions">
            <Button onClick={close}>Cancel</Button>
            <Button variant="danger" onClick={() => show("delete")}>
              Delete recordings…
            </Button>
            <Button
              onClick={() => {
                p.set({
                  projects: {
                    ...p.projects,
                    [projectKey(home, activeRoot)]: {
                      name: projectName(home, activeRoot),
                      icon: "Folder",
                      exclude: p.exclude,
                      client: p.client,
                      ...activeProject,
                      removed: true,
                    },
                  },
                  ...(root === activeRoot ? { root: "", sid: "" } : {}),
                });
                close();
              }}
            >
              Remove project
            </Button>
          </div>
        </Modal>
      )}
      {modal === "delete" && activeRoot && (
        <Modal
          title={"Permanently delete " + projectName(home, activeRoot) + "?"}
          close={close}
        >
          <p className="warn mb-3">
            This permanently removes all recording data for this project from
            your local BlackBox database. Your source files on disk will NOT be
            deleted.
          </p>
          <Status query={stats} skeletonRows={3} />
          {stats.data && (
            <div className="panel mb-3">
              <Row label="Sessions">{stats.data.sessions}</Row>
              <Row label="Events">{stats.data.events}</Row>
              <Row label="Checkpoints">{stats.data.checkpoints}</Row>
              <Row label="Recovery points">{stats.data.recovery_points}</Row>
              <Row label="Project memory notes">{stats.data.memory_notes}</Row>
              {stats.data.storage_bytes != null && (
                <Row label="Stored blobs">{bytes(stats.data.storage_bytes)}</Row>
              )}
            </div>
          )}
          {stats.data && stats.data.running > 0 && (
            <p className="warn mb-3" role="alert">
              Stop {stats.data.running} active recording(s) for this project
              before deleting it.
            </p>
          )}
          <div className="actions">
            <Button disabled={deleting} onClick={close}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={deleting || !stats.data || stats.data.running > 0}
              onClick={async () => {
                setDeleting(true);
                try {
                  await call("deleteProject", {
                    root: activeRoot,
                    confirm: true,
                  });
                  const nextProjects = { ...p.projects };
                  delete nextProjects[projectKey(home, activeRoot)];
                  p.set({
                    projects: nextProjects,
                    pinnedProjects: p.pinnedProjects.filter(
                      (x) => normalized(x) !== normalized(activeRoot),
                    ),
                    ...(root === activeRoot ? { root: "", sid: "" } : {}),
                  });
                  await cache.invalidateQueries();
                  toast.success("Project and recordings deleted");
                  show("");
                } catch (e) {
                  error(e);
                } finally {
                  setDeleting(false);
                }
              }}
            >
              {deleting ? "Deleting…" : "Delete permanently"}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
