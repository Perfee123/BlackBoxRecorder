import { sessionName } from "./Switchers";
import { projectName } from "./Projects";
import {
  Status,
  useSummary,
  usePoints,
  type Home,
  Elapsed,
  CopyButton,
} from "./ui";
import { Choice } from "./ui";
import { useState } from "react";
import {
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
      <Button type="button" disabled={busy} onClick={() => run(false)}>
        {sid ? "Delete session…" : "Preview retention cleanup…"}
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
    [day, setDay] = useState("");
  const [editing, edit] = useState<Session>(),
    [title, rename] = useState("");
  const { sessionNames, set } = usePrefs();
  const current = sessions.find((s) => s.id === editing?.id) ?? editing;
  const stats = useSummary(current),
    points = usePoints(current),
    d = stats.data;
  const filtered = sessions.filter(
    (s) =>
      (!status || status === s.status) &&
      (!agent || agent === (s.client ?? "generic")) &&
      (!day || localDate(s.started_ms) === day) &&
      [
        s.id,
        projectName(home, s.root),
        s.root,
        sessionName(home, s),
        clientName(s.client),
        date(s.started_ms),
      ]
        .join(" ")
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  return (
    <Modal wide title="Session history" close={close}>
      <div className="bar flex-wrap">
        <input
          type="search"
          aria-label="Find sessions"
          value={search}
          placeholder="Find by name or ID"
          onChange={(e) => find(e.target.value)}
        />
        <Choice
          aria-label="Session status"
          value={status}
          onChange={(e) => filter(e.target.value)}
        >
          <option value="">All states</option>
          {["running", "stopping", "stopped", "interrupted"].map((x) => (
            <option key={x}>{x}</option>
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
        <input
          aria-label="Recording date"
          type="date"
          value={day}
          onChange={(e) => setDay(e.target.value)}
        />
      </div>
      <div className="panel mt-4">
        <div className="historyRow tableHead">
          <span>Project / session</span>
          <span>Agent</span>
          <span>Started</span>
          <span>Duration</span>
          <span>Status</span>
          <span />
        </div>
        <Virtual
          height={Math.min(390, Math.max(1, filtered.length * 56))}
          size={56}
          count={filtered.length}
          item={(i) => {
            const s = filtered[i];
            return (
              <button
                className="historyRow"
                data-active={editing?.id === s.id}
                onClick={() => {
                  edit(s);
                  rename(sessionName(home, s));
                }}
              >
                <div title={s.root}>
                  <strong>{projectName(home, s.root)}</strong>
                  <p>{sessionName(home, s)}</p>
                </div>
                <span>{clientName(s.client)}</span>
                <span>{date(s.started_ms)}</span>
                <Elapsed session={s} />
                <span className={s.status === "running" ? "good" : ""}>
                  {s.status}
                </span>
                <span className="muted">Details</span>
              </button>
            );
          }}
        />
      </div>
      <p className="mt-3">
        {filtered.length} recordings · Select a row to inspect
      </p>
      {editing && current && (
        <Modal
          title={sessionName(home, current)}
          wide
          close={() => edit(undefined)}
        >
          <div className="bar wrap mb-2">
            <strong>
              {projectName(home, current.root)} · {clientName(current.client)}
            </strong>
            <span
              className={
                "badge " + (current.status === "running" ? "good" : current.status === "interrupted" ? "amber" : "")
              }
            >
              {current.status}
            </span>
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
              variant="primary"
              onClick={() => {
                select(current);
                close();
              }}
            >
              Open recording
            </Button>
          </div>
          <div className="bar wrap mb-3">
            <code className="muted">{current.id}</code>
            <CopyButton icon value={current.id} label="Copy session ID" />
            <small>
              {new Date(current.started_ms).toLocaleString()} →{" "}
              {current.ended_ms
                ? new Date(current.ended_ms).toLocaleString()
                : "Running"}
            </small>
          </div>
          <Status query={stats} />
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
                      <b>{n}</b>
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
                        {n}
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
                            {x.snapshot ? "Snapshot" : "Hashes only"}
                          </span>
                          {date(x.at_ms)}
                        </button>
                      ))
                  ) : (
                    <p>No checkpoints recorded.</p>
                  )}
                </section>
              </div>
              {d.highlights?.slice(0, 3).map(([id, at, kind]) => (
                <button
                  className="row"
                  key={id}
                  onClick={() => {
                    select(current, "/flight?search=%23" + id);
                    close();
                  }}
                >
                  <span className="grow capitalize">
                    {kind.replace(/[._]/g, " ")}
                  </span>
                  <small>{date(at)}</small>
                </button>
              ))}
            </>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              set({
                sessionNames: { ...sessionNames, [editing.id]: title.trim() },
              });
              edit(undefined);
            }}
          >
            <label>
              Session name on this device
              <input
                value={title}
                maxLength={96}
                onChange={(e) => rename(e.target.value)}
              />
            </label>
            <div className="actions">
              {["stopped", "interrupted"].includes(editing.status) && (
                <CleanupButton sid={editing.id} done={() => edit(undefined)} />
              )}
              <Button type="submit">Save name</Button>
            </div>
          </form>
        </Modal>
      )}
    </Modal>
  );
}
