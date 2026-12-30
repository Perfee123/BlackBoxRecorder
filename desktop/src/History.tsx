import { sessionName } from "./Switchers";
import { projectName } from "./Projects";
import {
  AgentIcon,
  Status,
  StatusIndicator,
  useSummary,
  usePoints,
  type Home,
  Elapsed,
  CopyButton,
  Choice,
  Button,
  Modal,
  Virtual,
  call,
  cache,
  clientName,
  date,
  error,
  profiles,
  usePrefs,
  type Session,
} from "./ui";
import { useState } from "react";
import { GitBranch, Pin, Pencil, Check, X } from "lucide-react";

function localDate(ms: number) {
  const d = new Date(ms);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}

type Cleanup = { sessions: string[]; token: string };

export function CleanupButton({
  sid,
  done,
}: {
  sid?: string;
  done?: () => void;
}) {
  const [plan, setPlan] = useState<Cleanup>();
  const [busy, setBusy] = useState(false);
  async function run(confirm: boolean) {
    setBusy(true);
    try {
      const result = await call<Cleanup>("cleanup", {
        sid,
        confirm,
        token: confirm ? plan?.token : null,
      });
      if (confirm) {
        setPlan(undefined);
        await cache.invalidateQueries();
        done?.();
      } else setPlan(result);
    } catch (e) {
      setPlan(undefined);
      error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        type="button"
        variant={sid ? "danger" : "default"}
        disabled={busy}
        onClick={() => run(false)}
      >
        {sid ? "Delete session" : "Preview retention cleanup"}
      </Button>
      {plan && (
        <Modal
          title="Review recordings for deletion"
          close={() => {
            if (!busy) setPlan(undefined);
          }}
        >
          {plan.sessions.length > 0 ? (
            <>
              <p>
                Deleting these recordings removes their events and checkpoints.
                Shared snapshot bytes are kept while another checkpoint
                references them.
              </p>
              <pre>{plan.sessions.join("\n")}</pre>
            </>
          ) : (
            <p>No closed recordings qualify for cleanup.</p>
          )}
          <div className="actions">
            <Button
              type="button"
              disabled={busy}
              onClick={() => setPlan(undefined)}
            >
              Cancel
            </Button>
            {!!plan.sessions.length && (
              <Button
                type="button"
                disabled={busy}
                variant="danger"
                onClick={() => run(true)}
              >
                Delete {plan.sessions.length} recording
                {plan.sessions.length === 1 ? "" : "s"}
              </Button>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}

export default function History({
  home,
  sessions,
  select,
  close,
}: {
  home: Home;
  sessions: Session[];
  select: (s: Session, to?: string) => void;
  close: () => void;
}) {
  const [search, find] = useState(""),
    [status, filter] = useState(""),
    [agent, choose] = useState(""),
    [branchFilter, setBranchFilter] = useState(""),
    [day, setDay] = useState("");
  const [editing, edit] = useState<Session>(),
    [renaming, setRenaming] = useState(false),
    [title, rename] = useState("");
  const { sessionNames, sessionMeta, set } = usePrefs();
  const current = sessions.find((s) => s.id === editing?.id) ?? editing;
  const stats = useSummary(current),
    points = usePoints(current),
    d = stats.data;

  const branches = Array.from(
    new Set(sessions.map((s) => s.branch).filter(Boolean) as string[]),
  ).sort();

  const filtered = sessions
    .filter(
      (s) =>
        (!status || status === s.status) &&
        (!agent || agent === (s.client ?? "generic")) &&
        (!branchFilter ||
          (branchFilter === "__none__"
            ? !s.branch
            : s.branch === branchFilter)) &&
        (!day || localDate(s.started_ms) === day) &&
        [
          s.id,
          projectName(home, s.root),
          s.root,
          s.branch ?? "",
          sessionName(home, s),
          clientName(s.client),
          date(s.started_ms),
          ...(sessionMeta[s.id]?.tags ?? []),
        ]
          .join(" ")
          .toLowerCase()
          .includes(search.toLowerCase()),
    )
    .sort((a, b) => {
      const pa = sessionMeta[a.id]?.pinned ? 1 : 0;
      const pb = sessionMeta[b.id]?.pinned ? 1 : 0;
      if (pa !== pb) return pb - pa;
      return b.started_ms - a.started_ms;
    });

  return (
    <Modal wide title="Session history" close={close} expandable>
      <div className="bar flex-wrap" style={{ gap: 8 }}>
        <input
          type="search"
          className="grow"
          style={{ minWidth: 180 }}
          aria-label="Find sessions"
          value={search}
          placeholder="Find by name, branch, tag, or ID"
          onChange={(e) => find(e.target.value)}
        />
        <Choice
          aria-label="Session status"
          value={status}
          onChange={(e) => filter(e.target.value)}
        >
          <option value="">All states</option>
          {["running", "stopping", "stopped", "interrupted"].map((x) => (
            <option key={x} value={x}>
              {x[0].toUpperCase() + x.slice(1)}
            </option>
          ))}
        </Choice>
        <Choice
          aria-label="Agent filter"
          value={agent}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">All agents</option>
          {Object.entries(profiles).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Choice>
        {branches.length > 0 && (
          <Choice
            aria-label="Branch filter"
            value={branchFilter}
            onChange={(e) => setBranchFilter(e.target.value)}
          >
            <option value="">All branches</option>
            {branches.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
            <option value="__none__">No branch recorded</option>
          </Choice>
        )}
        <input
          aria-label="Recording date"
          type="date"
          value={day}
          onChange={(e) => setDay(e.target.value)}
        />
      </div>
      <div className="panel mt-4">
        <div
          className="historyRow tableHead"
          style={{
            gridTemplateColumns:
              "minmax(180px, 1.4fr) minmax(110px, 0.9fr) 115px 78px 92px 64px",
          }}
        >
          <span>Project / session</span>
          <span>Agent</span>
          <span>Started</span>
          <span>Duration</span>
          <span>Status</span>
          <span />
        </div>
        <Virtual
          height={Math.min(400, Math.max(56, filtered.length * 56))}
          size={56}
          count={filtered.length}
          item={(i) => {
            const s = filtered[i];
            const meta = sessionMeta[s.id];
            return (
              <button
                className="historyRow"
                style={{
                  gridTemplateColumns:
                    "minmax(180px, 1.4fr) minmax(110px, 0.9fr) 115px 78px 92px 64px",
                }}
                data-active={editing?.id === s.id}
                onClick={() => {
                  edit(s);
                  setRenaming(false);
                  rename(sessionName(home, s));
                }}
              >
                <div title={s.root} className="min-w-0">
                  <div className="bar" style={{ gap: 6 }}>
                    <strong className="truncate">{sessionName(home, s)}</strong>
                    {meta?.pinned && (
                      <Pin style={{ width: 11, height: 11, color: "var(--orange)" }} />
                    )}
                  </div>
                  <div className="bar" style={{ gap: 6, marginTop: 2 }}>
                    <small className="truncate muted">
                      {projectName(home, s.root)}
                    </small>
                    {s.branch && (
                      <span className="branchLabel">
                        <GitBranch />
                        <span className="truncate">{s.branch}</span>
                      </span>
                    )}
                  </div>
                </div>
                <span className="bar" style={{ gap: 6 }}>
                  <AgentIcon client={s.client} />
                  <span className="truncate">{clientName(s.client)}</span>
                </span>
                <span className="tabular-nums">{date(s.started_ms)}</span>
                <span className="tabular-nums">
                  <Elapsed session={s} />
                </span>
                <span>
                  <StatusIndicator
                    tone={
                      s.status === "running"
                        ? "good"
                        : s.status === "interrupted"
                          ? "amber"
                          : "neutral"
                    }
                    label={s.status[0].toUpperCase() + s.status.slice(1)}
                  />
                </span>
                <span className="muted" style={{ textAlign: "right" }}>
                  Details
                </span>
              </button>
            );
          }}
        />
      </div>
      <p className="mt-3 tabular-nums">
        {filtered.length} recordings · Select a row to inspect
      </p>
      {editing && current && (
        <Modal
          title="Session details"
          wide
          close={() => {
            setRenaming(false);
            edit(undefined);
          }}
        >
          <div className="bar wrap mb-2" style={{ gap: 8 }}>
            {renaming ? (
              <form
                className="bar grow"
                style={{ gap: 6, minWidth: 220 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  set({
                    sessionNames: {
                      ...sessionNames,
                      [current.id]: title.trim(),
                    },
                  });
                  setRenaming(false);
                }}
              >
                <input
                  autoFocus
                  className="grow"
                  style={{ height: 30 }}
                  aria-label="Session name"
                  value={title}
                  maxLength={96}
                  onChange={(e) => rename(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      rename(sessionName(home, current));
                      setRenaming(false);
                    }
                  }}
                />
                <button
                  type="submit"
                  className="icon"
                  aria-label="Save session name"
                  title="Save"
                >
                  <Check className="confirmed" />
                </button>
                <button
                  type="button"
                  className="icon"
                  aria-label="Cancel rename"
                  title="Cancel"
                  onClick={() => {
                    rename(sessionName(home, current));
                    setRenaming(false);
                  }}
                >
                  <X />
                </button>
              </form>
            ) : (
              <div className="bar min-w-0" style={{ gap: 6 }}>
                <h2 className="mb-0 truncate" style={{ fontSize: 16 }}>
                  {sessionName(home, current)}
                </h2>
                <button
                  type="button"
                  className="icon"
                  aria-label="Rename session"
                  title="Rename session"
                  onClick={() => {
                    rename(sessionName(home, current));
                    setRenaming(true);
                  }}
                >
                  <Pencil style={{ width: 14, height: 14 }} />
                </button>
              </div>
            )}
            <span className="grow" />
            <StatusIndicator
              tone={
                current.status === "running"
                  ? "good"
                  : current.status === "interrupted"
                    ? "amber"
                    : "neutral"
              }
              label={current.status[0].toUpperCase() + current.status.slice(1)}
            />
          </div>
          <div className="bar wrap mb-3" style={{ gap: 8 }}>
            <strong style={{ fontSize: 12.5 }}>
              {projectName(home, current.root)} · {clientName(current.client)}
            </strong>
            {current.branch && (
              <span className="branchLabel">
                <GitBranch />
                {current.branch}
              </span>
            )}
            <span className="grow" />
            <small className="tabular-nums muted">
              {new Date(current.started_ms).toLocaleString()} →{" "}
              {current.ended_ms
                ? new Date(current.ended_ms).toLocaleString()
                : "Running"}
            </small>
          </div>
          <div className="bar mb-3" style={{ gap: 6 }}>
            <code className="muted" style={{ fontSize: 11.5 }}>{current.id}</code>
            <CopyButton icon value={current.id} label="Copy session ID" />
          </div>
          <Status query={stats} skeletonRows={3} />
          <Status query={points} />
          {d && (
            <>
              <div className="panel mb-4">
                <div className="metrics" style={{ borderTop: 0 }}>
                  {[
                    ["Events", d.total, "/flight"],
                    [
                      "File changes",
                      d.change_types?.reduce((n, x) => n + x[1], 0),
                      "/flight?category=file",
                    ],
                    ["Guardian findings", d.warnings, "/guardian"],
                    [
                      "Passed / failed",
                      d.passed + " / " + d.failed,
                      "/flight?category=verification",
                    ],
                  ].map(([label, n, to]) => (
                    <button
                      key={label}
                      onClick={() => {
                        select(current, String(to));
                        close();
                      }}
                    >
                      <span>{label}</span>
                      <b className="tabular-nums">{n}</b>
                    </button>
                  ))}
                </div>
              </div>
              <div className="split my-4">
                <section>
                  <h2>Modified files</h2>
                  {d.frequent?.length ? (
                    d.frequent.slice(0, 4).map(([path, n]) => (
                      <button
                        className="row"
                        key={path}
                        onClick={() => {
                          select(
                            current,
                            "/flight?search=" + encodeURIComponent(path),
                          );
                          close();
                        }}
                      >
                        <code className="grow truncate">{path}</code>
                        <span className="tabular-nums">{n}</span>
                      </button>
                    ))
                  ) : (
                    <p>No modifications recorded.</p>
                  )}
                </section>
                <section>
                  <h2>Checkpoints</h2>
                  {points.data?.length ? (
                    points.data
                      .slice(-4)
                      .reverse()
                      .map((x) => (
                        <button
                          className="row"
                          key={x.id}
                          onClick={() => {
                            select(current, "/recovery?point=" + x.id);
                            close();
                          }}
                        >
                          <span className="grow">
                            {x.snapshot ? "Content snapshot" : "Hashes only"}
                          </span>
                          <small className="tabular-nums">{date(x.at_ms)}</small>
                        </button>
                      ))
                  ) : (
                    <p>No checkpoints recorded.</p>
                  )}
                </section>
              </div>
            </>
          )}
          <div className="actions">
            {["stopped", "interrupted"].includes(current.status) && (
              <CleanupButton sid={current.id} done={() => edit(undefined)} />
            )}
            <span className="grow" />
            <Button
              onClick={() => {
                select(current, "/recovery");
                close();
              }}
            >
              Checkpoints ({points.data?.length ?? "…"})
            </Button>
            <Button
              autoFocus
              variant="primary"
              onClick={() => {
                select(current);
                close();
              }}
            >
              Open recording
            </Button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
