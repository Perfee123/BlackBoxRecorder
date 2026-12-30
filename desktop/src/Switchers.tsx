import { useState } from "react";
import { Popover, DropdownMenu } from "radix-ui";
import { Command } from "cmdk";
import { useNavigate } from "react-router-dom";
import {
  Check,
  ChevronsUpDown,
  Settings2,
  FolderPlus,
  Folders,
  Search,
  History,
  Plus,
  Pin,
  FolderOpen,
  GitBranch,
  MoreHorizontal,
  Pencil,
  Tag,
  Download,
  Trash2,
  Info,
} from "lucide-react";
import { ProjectIcon, info, projectName, projectKey, normalized } from "./Projects";
import {
  AgentIcon,
  Button,
  Elapsed,
  Modal,
  StatusIndicator,
  act,
  call,
  cache,
  error,
  date,
  usePrefs,
  type Home,
  type Session,
  clientName,
} from "./ui";
import { toast } from "sonner";

export function defaultSessionName(_h: Home, _root: string, ms: number) {
  const at = new Date(ms);
  const prefix = usePrefs.getState().defaultSessionPrefix.trim();
  const timePart = at.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const dayPart = at.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
  return prefix ? `${prefix} · ${dayPart} ${timePart}` : `Session · ${dayPart} ${timePart}`;
}

export function sessionName(h: Home, s: Session) {
  return (
    usePrefs.getState().sessionNames[s.id] ||
    defaultSessionName(h, s.root, s.started_ms)
  );
}

function shortDate(ms: number) {
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function sessionStatusTone(status: string): "good" | "amber" | "neutral" {
  if (status === "running") return "good";
  if (status === "interrupted") return "amber";
  return "neutral";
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
                    : "Search by name, branch, agent, tag, or date…"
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
              <Command.Group heading="Pinned">
                {pinned.map(renderItem)}
              </Command.Group>
            )}
            {recent.length > 0 && (
              <Command.Group heading="Recent">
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
  const [groupByBranch, setGroupByBranch] = useState(
    list.some((s) => !!s.branch),
  );
  const [action, setAction] = useState<{
    mode: "rename" | "meta" | "delete";
    s: Session;
  }>();
  const [draftName, setDraftName] = useState("");
  const [draftDesc, setDraftDesc] = useState("");
  const [draftTags, setDraftTags] = useState("");
  const [draftGroup, setDraftGroup] = useState("");
  const [busy, setBusy] = useState(false);

  const openAction = (mode: "rename" | "meta" | "delete", s: Session) => {
    const m = p.sessionMeta[s.id] ?? {};
    setDraftName(sessionName(home, s));
    setDraftDesc(m.description ?? "");
    setDraftTags((m.tags ?? []).join(", "));
    setDraftGroup(m.group ?? "");
    setAction({ mode, s });
  };

  return (
    <>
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
            {current.branch && (
              <span className="branchLabel">
                <GitBranch />
                <span className="truncate">{current.branch}</span>
              </span>
            )}
            <StatusIndicator
              tone={sessionStatusTone(current.status)}
              label={current.status[0].toUpperCase() + current.status.slice(1)}
            />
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
            <button
              type="button"
              className="link"
              style={{ height: 26, fontSize: 12 }}
              onClick={() => setGroupByBranch((v) => !v)}
            >
              <GitBranch style={{ width: 13, height: 13 }} />
              {groupByBranch ? "Group by date" : "Group by branch"}
            </button>
            <Button
              className="sm"
              variant="ghost"
              onClick={() => {
                close();
                history();
              }}
            >
              <History />
              View all · {list.length}
            </Button>
          </div>
        )}
      >
        {(close, q) => {
          const filtered = list.filter((s) => {
            const m = p.sessionMeta[s.id];
            return [
              sessionName(home, s),
              s.branch ?? "",
              date(s.started_ms),
              clientName(s.client),
              s.status,
              s.id,
              ...(m?.tags ?? []),
              m?.description ?? "",
              m?.group ?? "",
            ]
              .join(" ")
              .toLowerCase()
              .includes(q);
          });
          if (!filtered.length)
            return <p className="pad muted">No matching sessions</p>;

          const pinned = filtered.filter((s) => p.sessionMeta[s.id]?.pinned);
          const rest = filtered.filter((s) => !p.sessionMeta[s.id]?.pinned);

          const groups = new Map<string, Session[]>();
          if (pinned.length) groups.set("Pinned", pinned);

          for (const s of rest.slice(0, 50)) {
            let label: string;
            if (groupByBranch) {
              label =
                s.branch ||
                p.sessionMeta[s.id]?.group ||
                "No branch recorded";
            } else {
              label =
                s.status === "running"
                  ? "Active"
                  : shortDate(s.started_ms);
            }
            if (!groups.has(label)) groups.set(label, []);
            groups.get(label)!.push(s);
          }

          return (
            <>
              {Array.from(groups.entries()).map(([heading, items]) => (
                <Command.Group key={heading} heading={heading}>
                  {items.map((s) => {
                    const meta = p.sessionMeta[s.id];
                    return (
                      <div
                        key={s.id}
                        className="sessionItemRow"
                        data-active={s.id === current.id}
                      >
                        <button
                          type="button"
                          className="bar min-w-0 text-left"
                          style={{ gap: 8 }}
                          onClick={() => {
                            p.set({ sid: s.id });
                            close();
                            nav({ search: "" });
                          }}
                        >
                          <AgentIcon client={s.client} />
                          <div className="min-w-0 grow">
                            <div className="bar" style={{ gap: 6 }}>
                              <strong className="truncate" style={{ fontSize: 12.5 }}>
                                {sessionName(home, s)}
                              </strong>
                              {meta?.pinned && (
                                <Pin
                                  style={{
                                    width: 11,
                                    height: 11,
                                    color: "var(--orange)",
                                    flexShrink: 0,
                                  }}
                                />
                              )}
                            </div>
                            <p className="truncate" style={{ fontSize: 11.5 }}>
                              {clientName(s.client)}
                              {s.branch && !groupByBranch ? ` · ${s.branch}` : ""}
                              {meta?.tags?.length ? ` · ${meta.tags.slice(0, 2).join(", ")}` : ""}
                            </p>
                          </div>
                        </button>
                        <small className="tabular-nums muted" style={{ fontSize: 11.5 }}>
                          {shortDate(s.started_ms)}
                        </small>
                        <small className="tabular-nums muted" style={{ fontSize: 11.5, textAlign: "right" }}>
                          <Elapsed session={s} />
                        </small>
                        <div style={{ display: "flex", justifyContent: "flex-end" }}>
                          <StatusIndicator
                            tone={sessionStatusTone(s.status)}
                            label={s.status[0].toUpperCase() + s.status.slice(1)}
                          />
                        </div>
                        <DropdownMenu.Root>
                          <DropdownMenu.Trigger asChild>
                            <button
                              type="button"
                              className="icon"
                              style={{ width: 24, height: 24 }}
                              aria-label="Session actions"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <MoreHorizontal />
                            </button>
                          </DropdownMenu.Trigger>
                          <DropdownMenu.Portal>
                            <DropdownMenu.Content
                              className="menu"
                              align="end"
                              sideOffset={4}
                              style={{ minWidth: 190, zIndex: 95 }}
                            >
                              <DropdownMenu.Item
                                className="option"
                                onSelect={() => openAction("rename", s)}
                              >
                                <span className="bar">
                                  <Pencil style={{ width: 13, height: 13 }} />
                                  Rename session
                                </span>
                              </DropdownMenu.Item>
                              <DropdownMenu.Item
                                className="option"
                                onSelect={() => openAction("meta", s)}
                              >
                                <span className="bar">
                                  <Tag style={{ width: 13, height: 13 }} />
                                  Description &amp; tags
                                </span>
                              </DropdownMenu.Item>
                              <DropdownMenu.Item
                                className="option"
                                onSelect={() => {
                                  const isPinned = !!meta?.pinned;
                                  p.set({
                                    sessionMeta: {
                                      ...p.sessionMeta,
                                      [s.id]: { ...meta, pinned: !isPinned },
                                    },
                                  });
                                  toast.success(
                                    isPinned ? "Session unpinned" : "Session pinned",
                                  );
                                }}
                              >
                                <span className="bar">
                                  <Pin style={{ width: 13, height: 13 }} />
                                  {meta?.pinned ? "Unpin" : "Pin"}
                                </span>
                              </DropdownMenu.Item>
                              <DropdownMenu.Item
                                className="option"
                                onSelect={() => {
                                  p.set({ sid: s.id });
                                  close();
                                  history();
                                }}
                              >
                                <span className="bar">
                                  <Info style={{ width: 13, height: 13 }} />
                                  View details
                                </span>
                              </DropdownMenu.Item>
                              <DropdownMenu.Item
                                className="option"
                                onSelect={() => {
                                  p.set({ sid: s.id });
                                  close();
                                  nav("/capsules");
                                }}
                              >
                                <span className="bar">
                                  <Download style={{ width: 13, height: 13 }} />
                                  Export evidence
                                </span>
                              </DropdownMenu.Item>
                              {s.status !== "running" && (
                                <>
                                  <DropdownMenu.Separator
                                    style={{
                                      height: 1,
                                      background: "var(--hair)",
                                      margin: "4px 0",
                                    }}
                                  />
                                  <DropdownMenu.Item
                                    className="option bad"
                                    onSelect={() => openAction("delete", s)}
                                  >
                                    <span className="bar">
                                      <Trash2 style={{ width: 13, height: 13 }} />
                                      Delete session
                                    </span>
                                  </DropdownMenu.Item>
                                </>
                              )}
                            </DropdownMenu.Content>
                          </DropdownMenu.Portal>
                        </DropdownMenu.Root>
                      </div>
                    );
                  })}
                </Command.Group>
              ))}
            </>
          );
        }}
      </Box>

      {action?.mode === "rename" && (
        <Modal title="Rename session" close={() => setAction(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              p.set({
                sessionNames: {
                  ...p.sessionNames,
                  [action.s.id]: draftName.trim(),
                },
              });
              toast.success("Session renamed");
              setAction(undefined);
            }}
          >
            <label>
              Session name
              <input
                autoFocus
                maxLength={96}
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder={defaultSessionName(
                  home,
                  action.s.root,
                  action.s.started_ms,
                )}
              />
            </label>
            <div className="actions">
              <Button type="button" onClick={() => setAction(undefined)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary">
                Save name
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {action?.mode === "meta" && (
        <Modal title="Session details & tags" close={() => setAction(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const tags = draftTags
                .split(",")
                .map((x) => x.trim())
                .filter(Boolean)
                .slice(0, 8);
              p.set({
                sessionMeta: {
                  ...p.sessionMeta,
                  [action.s.id]: {
                    ...p.sessionMeta[action.s.id],
                    description: draftDesc.trim(),
                    tags,
                    group: draftGroup.trim(),
                  },
                },
              });
              toast.success("Session updated");
              setAction(undefined);
            }}
          >
            <label>
              Description
              <textarea
                value={draftDesc}
                onChange={(e) => setDraftDesc(e.target.value)}
                placeholder="What was worked on during this session?"
                style={{ height: 80 }}
              />
            </label>
            <label>
              Tags
              <input
                value={draftTags}
                onChange={(e) => setDraftTags(e.target.value)}
                placeholder="bugfix, refactor, feature"
              />
            </label>
            {!action.s.branch && (
              <label>
                Group (for non-Git projects)
                <input
                  value={draftGroup}
                  onChange={(e) => setDraftGroup(e.target.value)}
                  placeholder="Optional organizational group"
                />
              </label>
            )}
            <div className="actions">
              <Button type="button" onClick={() => setAction(undefined)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary">
                Save
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {action?.mode === "delete" && (
        <Modal
          title="Delete session?"
          close={() => !busy && setAction(undefined)}
        >
          <p className="mb-3">
            Permanently remove{" "}
            <strong>{sessionName(home, action.s)}</strong> and its recorded
            events and checkpoints. Shared snapshot blobs kept by other
            checkpoints remain safe.
          </p>
          <div className="actions">
            <Button disabled={busy} onClick={() => setAction(undefined)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const preview = await call<{
                    sessions: string[];
                    token: string;
                  }>("cleanup", {
                    sid: action.s.id,
                    confirm: false,
                    token: null,
                  });
                  if (preview.sessions.length) {
                    await call("cleanup", {
                      sid: action.s.id,
                      confirm: true,
                      token: preview.token,
                    });
                    toast.success("Session deleted");
                    await cache.invalidateQueries();
                  } else {
                    toast.info("Session cannot be deleted yet");
                  }
                  setAction(undefined);
                } catch (e) {
                  error(e);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Deleting…" : "Delete session"}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
