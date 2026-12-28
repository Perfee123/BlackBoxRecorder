import { useState } from "react";
import { Popover } from "radix-ui";
import { Command } from "cmdk";
import { useNavigate } from "react-router-dom";
import {
  Check,
  ChevronsUpDown,
  Settings2,
  FolderPlus,
  Folders,
  Clock3,
  Search,
  History,
  Plus,
  Pin,
  FolderOpen,
} from "lucide-react";
import { ProjectIcon, info, projectName, projectKey, normalized } from "./Projects";
import {
  Button,
  Elapsed,
  act,
  date,
  usePrefs,
  type Home,
  type Session,
  clientName,
} from "./ui";

export function defaultSessionName(h: Home, root: string, ms: number) {
  const at = new Date(ms);
  const prefix = usePrefs.getState().defaultSessionPrefix.trim();
  return (
    (prefix || projectName(h, root)) +
    " · " +
    at.toLocaleDateString(undefined, { month: "short", day: "numeric" }) +
    " " +
    at.toLocaleTimeString(undefined, { hour12: false })
  );
}

export function sessionName(h: Home, s: Session) {
  return (
    usePrefs.getState().sessionNames[s.id] ||
    defaultSessionName(h, s.root, s.started_ms)
  );
}

function dateGroupLabel(ms: number) {
  const d = new Date(ms);
  const now = new Date();
  const startOf = (x: Date) =>
    new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((startOf(now) - startOf(d)) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: d.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}

function statusTone(status: string) {
  if (status === "running") return "good";
  if (status === "interrupted") return "amber";
  return "";
}

function Box({
  label,
  trigger,
  children,
  project = false,
  footer,
}: {
  label: string;
  trigger: React.ReactNode;
  children: (close: () => void, query: string) => React.ReactNode;
  project?: boolean;
  footer?: (close: () => void) => React.ReactNode;
}) {
  const [visible, set] = useState(false),
    [query, search] = useState("");
  const close = () => {
    set(false);
    search("");
  };
  return (
    <Popover.Root
      open={visible}
      onOpenChange={(v) => (v ? set(true) : close())}
    >
      <Popover.Trigger
        className={project ? "project" : "sessionPick"}
        aria-label={label}
        data-switcher={project ? "project" : "session"}
      >
        {trigger}
        <ChevronsUpDown />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className={
            project ? "menu switcher" : "menu switcher sessionSwitcher"
          }
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={10}
          avoidCollisions
          onCloseAutoFocus={(e) => {
            if (document.querySelector('[role="dialog"].modal'))
              e.preventDefault();
          }}
        >
          <Command shouldFilter={false} loop>
            <div className="switcherSearch">
              <Search />
              <Command.Input
                value={query}
                onValueChange={search}
                placeholder={
                  project
                    ? "Search projects…"
                    : "Search sessions by name, agent or date…"
                }
                autoFocus
              />
            </div>
            <Command.List>
              {children(close, query.toLowerCase().trim())}
            </Command.List>
          </Command>
          {footer?.(close)}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function ProjectPicker({
  home,
  root,
  roots,
  add,
  edit,
}: {
  home: Home;
  root: string;
  roots: string[];
  add: () => void;
  edit: () => void;
}) {
  const p = usePrefs(),
    nav = useNavigate();
  const used = (r: string) =>
    p.recent[projectKey(home, r)] ??
    home.sessions.find((s) => s.root === r)?.started_ms ??
    0;

  return (
    <Box
      label="Switch project"
      project
      trigger={
        <>
          <ProjectIcon icon={info(home, root)?.icon} />
          <span className="truncate">
            {root ? projectName(home, root) : "Select project"}
          </span>
        </>
      }
      footer={(close) => (
        <div className="switchFooter">
          <Button
            className="sm"
            onClick={() => {
              close();
              add();
            }}
          >
            <FolderPlus />
            Add project
          </Button>
          <Button
            className="sm"
            variant="ghost"
            onClick={() => {
              close();
              nav("/projects");
            }}
          >
            <Folders />
            Manage projects
          </Button>
        </div>
      )}
    >
      {(close, q) => {
        const sorted = roots
          .filter((r) =>
            (projectName(home, r) + " " + r).toLowerCase().includes(q),
          )
          .sort((a, b) => used(b) - used(a));
        const pick = (r: string) => {
          p.set({
            root: r,
            sid: r === root ? p.sid : "",
            recent: { ...p.recent, [projectKey(home, r)]: Date.now() },
          });
          close();
          nav("/overview");
        };
        const renderItem = (r: string) => (
          <Command.Item key={r} value={r} onSelect={() => pick(r)}>
            <ProjectIcon icon={info(home, r)?.icon} />
            <div className="grow min-w-0">
              <strong className="block truncate">{projectName(home, r)}</strong>
              <p className="truncate" title={r}>
                {r}
              </p>
            </div>
            {root === r && <Check />}
          </Command.Item>
        );
        if (!sorted.length)
          return (
            <p className="pad muted">
              {q ? "No matching projects" : "No projects registered yet"}
            </p>
          );

        const pinnedKeys = new Set(p.pinnedProjects.map(normalized));
        const current = !q && sorted.includes(root) ? [root] : [];
        const rest = q ? sorted : sorted.filter((r) => r !== root);
        const pinned = q ? [] : rest.filter((r) => pinnedKeys.has(normalized(r)));
        const unpinned = rest.filter((r) => !pinnedKeys.has(normalized(r)));
        const recent = q ? [] : unpinned.slice(0, 4);
        const others = q ? sorted : unpinned.slice(4);

        return (
          <>
            {current.length > 0 && (
              <Command.Group heading="Current project">
                {current.map(renderItem)}
              </Command.Group>
            )}
            {pinned.length > 0 && (
              <Command.Group heading="Pinned projects">
                {pinned.map(renderItem)}
              </Command.Group>
            )}
            {recent.length > 0 && (
              <Command.Group heading="Recent projects">
                {recent.map(renderItem)}
              </Command.Group>
            )}
            {others.length > 0 && (
              <Command.Group heading={q ? "Matches" : "All projects"}>
                {others.map(renderItem)}
              </Command.Group>
            )}
            {root && !info(home, root)?.removed && (
              <Command.Group className="switchActions">
                <Command.Item
                  onSelect={() => {
                    close();
                    void act("openFolder", { path: root });
                  }}
                >
                  <FolderOpen />
                  Open in File Explorer
                </Command.Item>
                <Command.Item
                  onSelect={() => {
                    close();
                    edit();
                  }}
                >
                  <Settings2 />
                  Project settings
                </Command.Item>
                <Command.Item
                  onSelect={() => {
                    const key = normalized(root);
                    const has = p.pinnedProjects.some((x) => normalized(x) === key);
                    p.set({
                      pinnedProjects: has
                        ? p.pinnedProjects.filter((x) => normalized(x) !== key)
                        : [...p.pinnedProjects, root],
                    });
                  }}
                >
                  <Pin />
                  {pinnedKeys.has(normalized(root))
                    ? "Unpin project"
                    : "Pin project"}
                </Command.Item>
              </Command.Group>
            )}
          </>
        );
      }}
    </Box>
  );
}

export function SessionPicker({
  home,
  current,
  list,
  history,
  newSession,
}: {
  home: Home;
  current: Session;
  list: Session[];
  history: () => void;
  newSession?: () => void;
}) {
  const p = usePrefs(),
    nav = useNavigate();

  return (
    <Box
      label="Session"
      trigger={
        <>
          <span
            className={
              "sessionDot" + (current.status === "running" ? " live" : "")
            }
          />
          <span className="truncate">{sessionName(home, current)}</span>
          <small className={statusTone(current.status)}>
            {current.status}
          </small>
        </>
      }
      footer={(close) => (
        <div className="switchFooter">
          {newSession && (
            <Button
              className="sm"
              onClick={() => {
                close();
                newSession();
              }}
            >
              <Plus />
              New session
            </Button>
          )}
          <Button
            className="sm"
            variant="ghost"
            onClick={() => {
              close();
              history();
            }}
          >
            <History />
            View all sessions · {list.length}
          </Button>
        </div>
      )}
    >
      {(close, q) => {
        const filtered = list.filter((s) =>
          [
            sessionName(home, s),
            date(s.started_ms),
            clientName(s.client),
            s.status,
            s.id,
          ]
            .join(" ")
            .toLowerCase()
            .includes(q),
        );
        if (!filtered.length)
          return <p className="pad muted">No matching sessions</p>;

        const renderItem = (s: Session) => (
          <Command.Item
            key={s.id}
            value={s.id}
            onSelect={() => {
              p.set({ sid: s.id });
              close();
              nav({ search: "" });
            }}
          >
            <Clock3 />
            <div className="grow min-w-0">
              <strong className="block truncate">{sessionName(home, s)}</strong>
              <p className="truncate">
                {date(s.started_ms)} · {clientName(s.client)}
              </p>
            </div>
            <div className="bar" style={{ gap: 6, flexShrink: 0 }}>
              <small className="tabular-nums">
                <Elapsed session={s} />
              </small>
              <span className={"badge " + statusTone(s.status)}>
                {s.status}
              </span>
              {s.id === current.id && <Check />}
            </div>
          </Command.Item>
        );

        const currentGroup = !q
          ? filtered.filter((s) => s.id === current.id)
          : [];
        const remaining = q
          ? filtered
          : filtered.filter((s) => s.id !== current.id).slice(0, 40);

        const groups = new Map<string, Session[]>();
        for (const s of remaining) {
          const label =
            s.status === "running" ? "Active" : dateGroupLabel(s.started_ms);
          if (!groups.has(label)) groups.set(label, []);
          groups.get(label)!.push(s);
        }

        return (
          <>
            {currentGroup.length > 0 && (
              <Command.Group heading="Current session">
                {currentGroup.map(renderItem)}
              </Command.Group>
            )}
            {Array.from(groups.entries()).map(([heading, items]) => (
              <Command.Group key={heading} heading={heading}>
                {items.map(renderItem)}
              </Command.Group>
            ))}
          </>
        );
      }}
    </Box>
  );
}
