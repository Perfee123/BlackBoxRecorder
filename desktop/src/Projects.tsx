import { useState } from "react";
import { useNavigate } from "react-router-dom";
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
  Camera,
  Check,
  Pin,
  FolderOpen,
} from "lucide-react";
import {
  Button,
  Header,
  Modal,
  Choice,
  Empty,
  Row,
  Status,
  Tip,
  act,
  call,
  cache,
  error,
  clientName,
  date,
  nameOf,
  profiles,
  useData,
  usePrefs,
  usePoints,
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
        <div className="grow">
          <strong>Source directory</strong>
          <p className="path">{root || "Choose a local project folder"}</p>
        </div>
        {!editing && (
          <Button disabled={busy} onClick={pick}>
            <Folder />
            {busy ? "Opening…" : "Browse…"}
          </Button>
        )}
      </div>
      {duplicate && (
        <p role="alert" className="warn">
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
      <div className="segments mt-2 mb-5">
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
        <p role="alert" className="warn">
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
function ProjectSession({
  s,
  select,
}: {
  s: Session;
  select: PageProps["select"];
}) {
  const points = usePoints(s);
  return (
    <div>
      <button className="row" onClick={() => select(s)}>
        <History />
        <span className="grow">
          {date(s.started_ms)} · {clientName(s.client)}
        </span>
        <span className="badge">{s.status}</span>
        <ChevronRight />
      </button>
      <Status query={points} />
      {points.data
        ?.slice(-3)
        .reverse()
        .map((x) => (
          <button
            key={x.id}
            className="row"
            onClick={() => select(s, "/recovery?point=" + x.id)}
          >
            <Camera />
            <span className="grow">
              {x.snapshot ? "Content snapshot" : "Hashes only"}
            </span>
            <small>{date(x.at_ms)}</small>
          </button>
        ))}
    </div>
  );
}
export default function Projects({
  home,
  roots,
  root,
  select,
  open,
  history,
}: PageProps) {
  const p = usePrefs(),
    nav = useNavigate(),
    [query, find] = useState(""),
    [chosen, choose] = useState(root),
    [modal, show] = useState("");
  const list = roots.filter((r) =>
    (r + " " + projectName(home, r))
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const r = list.includes(chosen) ? chosen : list[0];
  const sessions = home.sessions.filter((s) => s.root === r),
    project = (r && info(home, r)) || undefined;
  const isPinned =
    !!r && p.pinnedProjects.some((x) => normalized(x) === normalized(r));
  const stats = useData<{
    sessions: number;
    events: number;
    checkpoints: number;
    recovery_points: number;
    memory_notes: number;
    running: number;
  }>("projectStats", { root: r }, modal === "delete" && !!r);
  const [deleting, setDeleting] = useState(false);
  const close = () => {
    if (!deleting) show("");
  };
  return (
    <>
      <Header
        title="Manage projects"
        sub={roots.length + " registered " + (roots.length === 1 ? "project" : "projects")}
      >
        <Button onClick={() => history()}>All recordings</Button>
        <Button variant="primary" onClick={open}>
          <Plus />
          Add project
        </Button>
      </Header>
      <div className="split" style={{ alignItems: "start" }}>
        <section style={{ maxWidth: 360 }}>
          <input
            type="search"
            aria-label="Find projects"
            placeholder="Search name or directory…"
            className="w-full mb-3"
            value={query}
            onChange={(e) => find(e.target.value)}
          />
          {list.length > 0 ? (
            <div className="panel">
              {list.map((path) => {
                const count = home.sessions.filter((s) => s.root === path).length;
                return (
                  <button
                    className="row"
                    data-active={path === r}
                    key={path}
                    onClick={() => choose(path)}
                  >
                    <ProjectIcon icon={info(home, path)?.icon} />
                    <div className="grow min-w-0">
                      <strong className="block truncate">
                        {projectName(home, path)}
                      </strong>
                      <p className="truncate" title={path}>
                        {path}
                      </p>
                    </div>
                    <small className="tabular-nums">{count}</small>
                    {path === root && <Check />}
                  </button>
                );
              })}
            </div>
          ) : (
            <Empty
              title={query ? "No matching projects" : "Add your first project"}
            >
              <p>Choose a local folder to set recording preferences.</p>
            </Empty>
          )}
        </section>
        {r && (
          <section className="stack self-start">
            <div className="panel">
              <div className="row">
                <ProjectIcon icon={project?.icon} />
                <div className="grow min-w-0">
                  <h2 className="mb-0">{projectName(home, r)}</h2>
                  <p className="path truncate" title={r}>
                    {r}
                  </p>
                </div>
                <Button
                  variant="primary"
                  onClick={() => {
                    p.set({ root: r, sid: r === root ? p.sid : "" });
                    nav("/overview");
                  }}
                >
                  Open <ChevronRight />
                </Button>
              </div>
              <Row
                label={"Default agent · " + clientName(project?.client ?? p.client)}
                hint={
                  "Extra exclusions: " +
                  ((project?.exclude ?? p.exclude) || "None")
                }
              >
                <Button
                  variant="ghost"
                  className="sm"
                  aria-label={isPinned ? "Unpin project" : "Pin project"}
                  title={isPinned ? "Unpin project" : "Pin project"}
                  onClick={() => {
                    const key = normalized(r);
                    p.set({
                      pinnedProjects: isPinned
                        ? p.pinnedProjects.filter((x) => normalized(x) !== key)
                        : [...p.pinnedProjects, r],
                    });
                  }}
                >
                  <Pin className={isPinned ? "accent" : ""} />
                </Button>
                <Button
                  variant="ghost"
                  className="sm"
                  aria-label="Open in File Explorer"
                  title="Open in File Explorer"
                  onClick={() => void act("openFolder", { path: r })}
                >
                  <FolderOpen />
                </Button>
                <Button onClick={() => show("edit")}>
                  <Pencil />
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  aria-label="Remove project"
                  title="Remove project (keeps recordings)"
                  onClick={() => show("remove")}
                >
                  <Trash2 />
                </Button>
              </Row>
            </div>
            <div className="panel">
              <div className="sectionHeader">
                <History />
                <span>Recording history</span>
                <small>{sessions.length} sessions</small>
                {sessions.length > 0 && (
                  <Button
                    className="sm"
                    variant="ghost"
                    onClick={() => history(r)}
                  >
                    View all
                  </Button>
                )}
              </div>
              {sessions.slice(0, 6).map((s) => (
                <ProjectSession key={s.id} s={s} select={select} />
              ))}
              {!sessions.length && (
                <p className="pad muted">No sessions recorded for this project yet.</p>
              )}
            </div>
          </section>
        )}
      </div>
      {modal === "edit" && (
        <ProjectEditor editing={r} roots={roots} home={home} close={close} />
      )}
      {modal === "remove" && (
        <Modal title={"Remove " + projectName(home, r) + "?"} close={close}>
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
              hint="Permanently deletes all sessions, events, checkpoints, and project memory from the local database so they will not reappear if re-added."
            />
          </div>
          <div className="actions">
            <Button onClick={close}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => show("delete")}
            >
              Delete recordings…
            </Button>
            <Button
              onClick={() => {
                p.set({
                  projects: {
                    ...p.projects,
                    [projectKey(home, r)]: {
                      name: projectName(home, r),
                      icon: "Folder",
                      exclude: p.exclude,
                      client: p.client,
                      ...project,
                      removed: true,
                    },
                  },
                  ...(root === r ? { root: "", sid: "" } : {}),
                });
                close();
              }}
            >
              Remove project
            </Button>
          </div>
        </Modal>
      )}
      {modal === "delete" && (
        <Modal
          title={"Permanently delete " + projectName(home, r) + "?"}
          close={close}
        >
          <p className="warn mb-3">
            This permanently removes all recording data for this project from
            your local BlackBox database. Your source files on disk will NOT be
            deleted.
          </p>
          <Status query={stats} />
          {stats.data && (
            <div className="panel mb-3">
              <Row label="Sessions">{stats.data.sessions}</Row>
              <Row label="Events">{stats.data.events}</Row>
              <Row label="Checkpoints">{stats.data.checkpoints}</Row>
              <Row label="Recovery points">{stats.data.recovery_points}</Row>
              <Row label="Project memory notes">{stats.data.memory_notes}</Row>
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
              disabled={
                deleting || !stats.data || stats.data.running > 0
              }
              onClick={async () => {
                setDeleting(true);
                try {
                  await call("deleteProject", { root: r, confirm: true });
                  const nextProjects = { ...p.projects };
                  delete nextProjects[projectKey(home, r)];
                  p.set({
                    projects: nextProjects,
                    pinnedProjects: p.pinnedProjects.filter(
                      (x) => normalized(x) !== normalized(r),
                    ),
                    ...(root === r ? { root: "", sid: "" } : {}),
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
