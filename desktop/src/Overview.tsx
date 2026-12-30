import { useState } from "react";
import {
  ScanLine,
  FolderOpen,
  AudioLines,
  FileCode2,
  Workflow,
  ShieldCheck,
  ListChecks,
  Camera,
  ChevronRight,
  History,
  ArrowRight,
  Clock3,
  GitBranch,
} from "lucide-react";
import { sessionName } from "./Switchers";
import { Tip, StatusIndicator, AgentIcon } from "./ui";
import { projectName } from "./Projects";
import { useNavigate } from "react-router-dom";
import {
  Button,
  Header,
  Elapsed,
  Status,
  clientName,
  date,
  usePoints,
  useSummary,
  type PageProps,
  time,
  type Summary,
} from "./ui";

function Signal({ stats }: { stats: Summary }) {
  const nav = useNavigate();
  const [selected, setSelected] = useState<[number, number, number] | null>(
    null,
  );
  const entries = new Map(stats.minutes);
  const top = Math.max(1, ...entries.values());
  return (
    <div>
      <div
        className="bars"
        role="group"
        aria-label="Event counts over the most recent session activity"
      >
        {Array.from({ length: 60 }, (_, i) => {
          const minute = stats.end - (59 - i) * stats.step,
            from = minute - stats.step + 1,
            n = entries.get(59 - i) ?? 0;
          const isActive = selected?.[0] === from;
          return (
            <Tip
              key={minute}
              label={
                time(from) +
                " – " +
                time(minute) +
                " · " +
                n +
                " events (click to inspect)"
              }
            >
              <button
                disabled={!n}
                aria-label={n + " events through " + time(minute)}
                aria-pressed={isActive}
                onClick={() => setSelected([from, minute, n])}
              >
                <span
                  style={{
                    height: n ? (n / top) * 100 + "%" : "0%",
                    opacity: selected && !isActive ? 0.45 : 1,
                  }}
                />
              </button>
            </Tip>
          );
        })}
      </div>
      {selected && (
        <div className="bar mt-2" style={{ fontSize: 11.5 }}>
          <span className="mono muted">
            {time(selected[0])} – {time(selected[1])}
          </span>
          <strong className="tabular-nums">{selected[2]} events</strong>
          <button
            type="button"
            className="link"
            style={{ height: 22, padding: "0 6px", fontSize: 11.5 }}
            onClick={() =>
              nav(`/flight?from=${selected[0]}&through=${selected[1]}`)
            }
          >
            Inspect in Flight Recorder <ArrowRight style={{ width: 11, height: 11 }} />
          </button>
          <span className="grow" />
          <button
            type="button"
            className="link"
            style={{ height: 22, padding: "0 4px", fontSize: 11.5 }}
            onClick={() => setSelected(null)}
          >
            Clear
          </button>
        </div>
      )}
    </div>
  );
}

const changeLegend = [
  ["file.created", "Created", "var(--positive)"],
  ["file.modified", "Modified", "var(--muted)"],
  ["file.deleted", "Deleted", "var(--red)"],
  ["file.renamed", "Renamed", "var(--orange)"],
] as const;

export default function Overview({
  home,
  root,
  session: s,
  open,
  record,
  select,
}: PageProps) {
  const stats = useSummary(s),
    points = usePoints(s),
    nav = useNavigate();
  const d = stats.data;
  if (!s)
    return (
      <div className="welcome">
        <img className="brandHero" src="/bbr.png" alt="BlackBox Recorder" />
        <h1>{root ? projectName(home, root) : "BlackBox Recorder"}</h1>
        <p>
          {root
            ? "Start a recording to capture file changes, checks, and evidence for this project."
            : "The local flight recorder for AI-assisted development."}
        </p>
        <div className="welcomeActions">
          <Button variant="primary" onClick={root ? record : open}>
            {root ? <AudioLines /> : <FolderOpen />}
            {root ? "Start recording" : "Add a project"}
          </Button>
          <div className="welcomeSecondary">
            <Button variant="ghost" onClick={() => nav("/help")}>
              Getting started
            </Button>
            <Button variant="ghost" onClick={() => nav("/agents")}>
              AI agent setup
            </Button>
            <Button variant="ghost" onClick={() => nav("/settings")}>
              Settings
            </Button>
          </div>
        </div>
        <div className="panel intro">
          <div>
            <div className="introHeading">
              <AudioLines /> Record changes
            </div>
            <p>Track edits, checks, and routed MCP calls in one timeline.</p>
          </div>
          <div>
            <div className="introHeading">
              <ShieldCheck /> Review evidence
            </div>
            <p>Trace findings and verification outcomes back to events.</p>
          </div>
          <div>
            <div className="introHeading">
              <History /> Recover files
            </div>
            <p>Capture content snapshots to compare and restore safely.</p>
          </div>
        </div>
      </div>
    );

  const totalFileChanges = (d?.change_types ?? []).reduce(
    (n, x) => n + x[1],
    0,
  );
  const recentSessions = home.sessions.filter((x) => x.root === root).slice(0, 4);
  const recentPoints = points.data?.slice(-4).reverse() ?? [];

  return (
    <>
      <Header
        title="Overview"
        sub={
          projectName(home, root) +
          " · " +
          clientName(s.client) +
          (s.branch ? " · " + s.branch : "") +
          " · " +
          s.status
        }
      >
        {s.branch && (
          <Button variant="ghost" className="sm" onClick={() => nav("/git")}>
            <GitBranch />
            <span className="mono">{s.branch}</span>
          </Button>
        )}
        <Button onClick={() => nav("/flight")}>
          Inspect timeline
          <ArrowRight />
        </Button>
      </Header>

      <Status query={stats} skeletonRows={4} />

      {d && (
        <div className="panel summary">
          <div className="overviewTop">
            <div style={{ minWidth: 184 }}>
              <p className="bar" style={{ gap: 6, fontSize: 12 }}>
                <Clock3 style={{ width: 14, height: 14 }} />
                Session duration
              </p>
              <div className="timer tabular-nums">
                <Elapsed session={s} />
              </div>
              <div className="bar wrap mt-1" style={{ gap: 8 }}>
                <StatusIndicator
                  tone={s.status === "running" ? "good" : s.status === "interrupted" ? "amber" : "neutral"}
                  label={s.status[0].toUpperCase() + s.status.slice(1)}
                />
                <small className="tabular-nums">{date(s.started_ms)}</small>
              </div>
            </div>
            <div className="grow min-w-0">
              <div className="bar mb-1">
                <strong style={{ fontSize: 12.5 }}>Activity timeline</strong>
                <span className="grow" />
                <small className="tabular-nums">
                  {d.total.toLocaleString()} events
                </small>
              </div>
              <Signal stats={d} />
              <div className="bar mt-1">
                <small className="mono">{time(d.end - 60 * d.step)}</small>
                <span className="grow" />
                <small className="mono">{time(d.end)}</small>
              </div>
            </div>
          </div>
          <div className="metrics six">
            {(
              [
                ["Files changed", d.files, FileCode2, "/flight?category=file"],
                ["Recorded events", d.total, AudioLines, "/flight"],
                ["Guardian findings", d.warnings, ShieldCheck, "/guardian"],
                [
                  "Checks passed",
                  d.passed,
                  ListChecks,
                  "/flight?category=verification",
                ],
                [
                  "Checkpoints",
                  points.data?.length ?? 0,
                  Camera,
                  "/recovery",
                ],
                ["MCP calls", d.calls, Workflow, "/mcp"],
              ] as const
            ).map(([k, v, I, to]) => (
              <button key={k} onClick={() => nav(to)}>
                <span>
                  <I />
                  {k}
                </span>
                <b className="tabular-nums">{v.toLocaleString()}</b>
                {k === "Checks passed" && d.failed > 0 && (
                  <small className="bad tabular-nums">{d.failed} failed</small>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {d && (
        <div className="overviewSections">
          <section className="panel">
            <div className="sectionHeader">
              <FileCode2 />
              <span>File activity</span>
              <small className="tabular-nums">· {totalFileChanges} changes</small>
              <button
                type="button"
                className="link"
                onClick={() => nav("/flight?category=file")}
              >
                View all
              </button>
            </div>
            <div className="breakdown">
              {changeLegend.map(([kind, label, color]) => {
                const n = d.change_types?.find(([k]) => k === kind)?.[1] ?? 0;
                return (
                  <button
                    key={kind}
                    onClick={() => nav("/flight?search=" + kind)}
                  >
                    <b className="tabular-nums">{n}</b>
                    <span>
                      <i
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: 2,
                          background: color,
                          flexShrink: 0,
                          display: "inline-block",
                        }}
                      />
                      {label}
                    </span>
                  </button>
                );
              })}
            </div>
            {totalFileChanges > 0 && (
              <div className="ratio">
                {changeLegend.map(([kind, , color]) => {
                  const n = d.change_types?.find(([k]) => k === kind)?.[1] ?? 0;
                  return n ? (
                    <span key={kind} style={{ flex: n, background: color }} />
                  ) : null;
                })}
              </div>
            )}
            {d.frequent?.length ? (
              <div style={{ borderTop: "1px solid var(--hair)" }}>
                <div
                  className="eyebrow"
                  style={{ padding: "10px 16px 4px", fontSize: 10.5 }}
                >
                  Most modified files
                </div>
                {d.frequent.slice(0, 5).map(([path, count]) => (
                  <button
                    className="row"
                    key={path}
                    onClick={() =>
                      nav("/flight?search=" + encodeURIComponent(path))
                    }
                  >
                    <code className="truncate grow text-left">{path}</code>
                    <span className="meter">
                      <i
                        style={{
                          width: (100 * count) / d.frequent[0][1] + "%",
                        }}
                      />
                    </span>
                    <small className="tabular-nums" style={{ minWidth: 22, textAlign: "right" }}>
                      {count}
                    </small>
                  </button>
                ))}
              </div>
            ) : (
              <p className="pad muted" style={{ borderTop: "1px solid var(--hair)" }}>
                No file modifications recorded in this session yet.
              </p>
            )}
          </section>

          <section className="panel">
            <div className="sectionHeader">
              <ScanLine />
              <span>Recording coverage</span>
              <button
                type="button"
                className="link"
                onClick={() => nav("/agents")}
              >
                Manage agents
              </button>
            </div>
            <button className="row" onClick={() => nav("/recovery")}>
              <Camera style={{ color: "var(--muted)" }} />
              <div className="grow min-w-0 text-left">
                <strong>Content snapshots</strong>
                <p>Recovery-ready captures</p>
              </div>
              <span className="tabular-nums" style={{ fontSize: 12.5, fontWeight: 500 }}>
                {points.data?.filter((x) => x.snapshot).length ?? 0} of{" "}
                {points.data?.length ?? 0}
              </span>
            </button>
            <button
              className="row"
              onClick={() => nav("/flight?category=verification")}
            >
              <ListChecks style={{ color: "var(--muted)" }} />
              <div className="grow min-w-0 text-left">
                <strong>Verification outcomes</strong>
                <p>Recorded command checks</p>
              </div>
              <div className="bar" style={{ gap: 10 }}>
                <StatusIndicator
                  tone={d.passed ? "good" : "neutral"}
                  label={`${d.passed} passed`}
                />
                <StatusIndicator
                  tone={d.failed ? "bad" : "neutral"}
                  label={`${d.failed} failed`}
                />
              </div>
            </button>
            <button
              className="row"
              onClick={() => nav("/guardian")}
            >
              <ShieldCheck style={{ color: "var(--muted)" }} />
              <div className="grow min-w-0 text-left">
                <strong>Guardian findings</strong>
                <p>Violations, signals &amp; errors</p>
              </div>
              <span className="tabular-nums" style={{ fontSize: 12.5, fontWeight: 500 }}>
                {d.warnings}
              </span>
            </button>
            {d.agents.length ? (
              d.agents.slice(0, 3).map((a, i) => (
                <button key={i} className="row" onClick={() => nav("/agents")}>
                  <AgentIcon client={a.source} />
                  <div className="grow min-w-0 text-left">
                    <strong>{clientName(a.source.replace(/_reported$/, ""))}</strong>
                    <p className="truncate">
                      {a.attribution} · {date(a.last_ms)}
                    </p>
                  </div>
                  <small className="tabular-nums muted" style={{ whiteSpace: "nowrap" }}>
                    {a.observations} {a.observations === 1 ? "report" : "reports"}
                  </small>
                </button>
              ))
            ) : (
              <div className="row">
                <AudioLines style={{ color: "var(--muted)" }} />
                <div className="grow min-w-0">
                  <strong className="muted">Agent activity</strong>
                  <p>No external agent reports recorded in this session.</p>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      <div className="overviewBottom">
        {d && (
          <section className="panel">
            <div className="sectionHeader">
              <AudioLines />
              <span>Recent evidence</span>
              <button
                type="button"
                className="link"
                onClick={() => nav("/flight")}
              >
                View all
              </button>
            </div>
            {d.highlights?.length ? (
              d.highlights.slice(0, 4).map(([id, at, kind, source]) => (
                <button
                  key={id}
                  className="row"
                  onClick={() => nav("/flight?search=%23" + id)}
                >
                  <i className={"dot " + kind.split(".")[0]} />
                  <div className="grow min-w-0 text-left">
                    <strong className="block truncate">
                      {kind
                        .replace(/[._]/g, " ")
                        .replace(/^mcp /, "MCP ")
                        .replace(/^./, (c) => c.toUpperCase())}
                    </strong>
                    <p className="truncate">
                      {source.replaceAll("_", " ")}
                    </p>
                  </div>
                  <small className="tabular-nums">{date(at)}</small>
                </button>
              ))
            ) : (
              <p className="pad muted">
                No checks, findings, agent or tool events yet.
              </p>
            )}
          </section>
        )}

        <section className="panel">
          <div className="sectionHeader">
            <Camera />
            <span>Recent checkpoints</span>
            <button
              type="button"
              className="link"
              onClick={() => nav("/recovery")}
            >
              View all
            </button>
          </div>
          <Status query={points} />
          {recentPoints.length ? (
            recentPoints.map((x) => (
              <button
                key={x.id}
                onClick={() => nav("/recovery?point=" + x.id)}
                className="row"
              >
                <Camera style={{ color: x.snapshot ? "var(--positive)" : "var(--muted)" }} />
                <div className="grow min-w-0 text-left">
                  <strong>
                    {x.snapshot ? "Content snapshot" : "Hashes only"}
                  </strong>
                  <p className="tabular-nums">{date(x.at_ms)}</p>
                </div>
                <code className="muted">{x.id.slice(0, 8)}</code>
                <ChevronRight />
              </button>
            ))
          ) : (
            <p className="pad muted">No checkpoints in this session.</p>
          )}
        </section>

        <section className="panel">
          <div className="sectionHeader">
            <History />
            <span>Recent sessions</span>
            <button
              type="button"
              className="link"
              onClick={() => nav("/projects")}
            >
              View all
            </button>
          </div>
          {recentSessions.length ? (
            recentSessions.map((x) => (
              <button className="row" key={x.id} onClick={() => select(x)}>
                <AgentIcon client={x.client} />
                <div className="grow min-w-0 text-left">
                  <strong className="block truncate">
                    {sessionName(home, x)}
                  </strong>
                  <p className="truncate">
                    {clientName(x.client)}
                    {x.branch ? " · " + x.branch : ""}
                  </p>
                </div>
                <small className="tabular-nums">
                  <Elapsed session={x} />
                </small>
                <ChevronRight />
              </button>
            ))
          ) : (
            <p className="pad muted">No sessions recorded yet.</p>
          )}
        </section>
      </div>
    </>
  );
}
