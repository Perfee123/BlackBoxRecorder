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
} from "lucide-react";
import { sessionName } from "./Switchers";
import { Tip } from "./ui";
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
  const entries = new Map(stats.minutes);
  const top = Math.max(1, ...entries.values());
  return (
    <div
      className="bars"
      role="group"
      aria-label="Event counts over the most recent session activity"
    >
      {Array.from({ length: 60 }, (_, i) => {
        const minute = stats.end - (59 - i) * stats.step,
          n = entries.get(59 - i) ?? 0;
        return (
          <Tip
            key={minute}
            label={
              time(minute - stats.step) +
              " – " +
              time(minute) +
              " · " +
              n +
              " events"
            }
          >
            <button
              disabled={!n}
              aria-label={n + " events through " + time(minute)}
              onClick={() =>
                nav(
                  "/flight?from=" +
                    (minute - stats.step + 1) +
                    "&through=" +
                    minute,
                )
              }
            >
              <span style={{ height: n ? (n / top) * 100 + "%" : "0%" }} />
            </button>
          </Tip>
        );
      })}
    </div>
  );
}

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
          " · " +
          s.status
        }
      >
        <Button onClick={() => nav("/flight")}>
          Inspect timeline
          <ArrowRight />
        </Button>
      </Header>
      <Status query={stats} />
      {d && (
        <div className="panel summary">
          <div className="overviewTop">
            <div style={{ minWidth: 168 }}>
              <p className="bar" style={{ gap: 6, fontSize: 12 }}>
                <Clock3 style={{ width: 14, height: 14 }} />
                Session duration
              </p>
              <div className="timer">
                <Elapsed session={s} />
              </div>
              <p style={{ fontSize: 12 }}>
                {date(s.started_ms)} · {s.status}
              </p>
            </div>
            <div className="grow min-w-0">
              <div className="bar">
                <strong style={{ fontSize: 12.5 }}>Recording activity</strong>
                <span className="grow" />
                <small>{d.total.toLocaleString()} session events</small>
              </div>
              <Signal stats={d} />
              <div className="bar">
                <small>{time(d.end - 60 * d.step)}</small>
                <span className="grow" />
                <small>{time(d.end)}</small>
              </div>
            </div>
          </div>
          <div className="metrics">
            {(
              [
                ["Files changed", d.files, FileCode2, "/flight?category=file"],
                ["MCP calls", d.calls, Workflow, "/mcp"],
                ["Guardian findings", d.warnings, ShieldCheck, "/guardian"],
                [
                  "Checks passed",
                  d.passed,
                  ListChecks,
                  "/flight?category=verification",
                ],
              ] as const
            ).map(([k, v, I, to]) => (
              <button key={k} onClick={() => nav(to)}>
                <span>
                  <I />
                  {k}
                </span>
                <b>{v.toLocaleString()}</b>
                {k === "Checks passed" && (
                  <small className={d.failed ? "bad" : ""}>
                    {d.failed} failed
                  </small>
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
              <small>{totalFileChanges} changes</small>
            </div>
            <div className="breakdown">
              {(["created", "modified", "deleted", "renamed"] as const).map(
                (kind) => {
                  const n =
                    d.change_types?.find(([k]) => k === "file." + kind)?.[1] ??
                    0;
                  return (
                    <button
                      key={kind}
                      onClick={() => nav("/flight?search=file." + kind)}
                    >
                      <b>{n}</b>
                      <span>{kind}</span>
                    </button>
                  );
                },
              )}
            </div>
            <div className="ratio">
              {d.change_types?.map(([kind, n]) => (
                <span
                  key={kind}
                  style={{
                    flex: n,
                    background: (
                      {
                        "file.created": "var(--positive)",
                        "file.modified": "var(--muted)",
                        "file.deleted": "var(--red)",
                        "file.renamed": "var(--orange)",
                      } as Record<string, string>
                    )[kind],
                  }}
                />
              ))}
            </div>
            {d.frequent?.length ? (
              <div style={{ borderTop: "1px solid var(--hair)" }}>
                {d.frequent.slice(0, 4).map(([path, count]) => (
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
                    <small className="tabular-nums">{count}</small>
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
            </div>
            <button className="row" onClick={() => nav("/recovery")}>
              <Camera />
              <span className="grow">Content snapshots</span>
              <span className="tabular-nums">
                {points.data?.filter((x) => x.snapshot).length ?? "…"}
              </span>
            </button>
            <button
              className="row"
              onClick={() => nav("/flight?category=verification")}
            >
              <ListChecks />
              <span className="grow">Verification results</span>
              <span className={d.passed ? "good tabular-nums" : "muted tabular-nums"}>
                {d.passed} passed
              </span>
              <span className={d.failed ? "bad tabular-nums" : "muted tabular-nums"}>
                {d.failed} failed
              </span>
            </button>
            {d.agents.length ? (
              d.agents.slice(0, 3).map((a, i) => (
                <button
                  key={i}
                  className="row"
                  onClick={() => nav("/agents")}
                >
                  <AudioLines />
                  <div className="grow min-w-0">
                    <strong>{a.source.replaceAll("_", " ")}</strong>
                    <p className="truncate">
                      {a.attribution} · {date(a.last_ms)}
                    </p>
                  </div>
                  <small className="tabular-nums">{a.observations}</small>
                </button>
              ))
            ) : (
              <div className="row">
                <AudioLines />
                <span className="muted">No agent activity observed yet.</span>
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
            </div>
            {d.highlights?.length ? (
              d.highlights.slice(0, 4).map(([id, at, kind, source]) => (
                <button
                  key={id}
                  className="row"
                  onClick={() => nav("/flight?search=%23" + id)}
                >
                  <i className={"dot " + kind.split(".")[0]} />
                  <div className="grow min-w-0">
                    <strong className="block truncate">
                      {kind
                        .replace(/[._]/g, " ")
                        .replace(/^mcp /, "MCP ")
                        .replace(/^./, (c) => c.toUpperCase())}
                    </strong>
                    <p className="truncate">
                      #{id} · {source.replaceAll("_", " ")}
                    </p>
                  </div>
                  <small>{date(at)}</small>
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
          </div>
          <Status query={points} />
          {recentPoints.length ? (
            recentPoints.map((x) => (
              <button
                key={x.id}
                onClick={() => nav("/recovery?point=" + x.id)}
                className="row"
              >
                <Camera />
                <div className="grow min-w-0">
                  <strong>
                    {x.snapshot ? "Content snapshot" : "Hashes only"}
                  </strong>
                  <p>{date(x.at_ms)}</p>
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
          </div>
          {recentSessions.length ? (
            recentSessions.map((x) => (
              <button className="row" key={x.id} onClick={() => select(x)}>
                <div className="grow min-w-0">
                  <strong className="block truncate">
                    {sessionName(home, x)}
                  </strong>
                  <p className="truncate">
                    {clientName(x.client)} · {x.status}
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
