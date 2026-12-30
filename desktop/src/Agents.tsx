import { useState } from "react";
import {
  Plug,
  ChevronRight,
  Activity,
  Check,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import {
  AgentIcon,
  Button,
  Header,
  Status,
  StatusIndicator,
  Row,
  Refresh,
  CopyButton,
  Modal,
  Choice,
  call,
  cache,
  clientName,
  date,
  error,
  useData,
  usePrefs,
  useSummary,
  type PageProps,
} from "./ui";
import { info, projectKey, projectName } from "./Projects";
type Profile = {
  adapter: string;
  launcher?: boolean;
  path?: string;
  version?: string;
  source: string;
  cli: string;
  desktop: string;
  reported: string[];
  pre_action: string;
  gateway: string;
};
export type Found = {
  id: string;
  source: string;
  client: string;
  scope: string;
  transport: string;
  supported: boolean;
};
export default function Agents({ home, root, session: s, record }: PageProps) {
  const q = useData<Profile[]>("clients"),
    summary = useSummary(s),
    configs = useData<Found[]>("scanConfigs", { root: root || null }),
    p = usePrefs(),
    nav = useNavigate();
  const [selected, pick] = useState(s?.client ?? "generic"),
    [result, show] = useState(""),
    [setup, open] = useState(false),
    [busy, work] = useState(false);
  const c = q.data?.find((c) => c.adapter === selected) ?? q.data?.[0];
  const generic = c?.adapter === "generic",
    live = s?.status === "running";
  const code =
    c && s
      ? 'bbr --data-dir "' +
        home.directory +
        '" client ' +
        (generic ? "import" : "hook") +
        " " +
        s.id +
        " " +
        c.adapter
      : "";
  const reports =
      summary.data?.agents.filter((a) => a.source === c?.source) ?? [],
    last = reports[0];
  const activity = useData<{ rows: import("./ui").EventRow[] }>(
    "timeline",
    { sid: s?.id, search: "", category: c?.source, before: 0, limit: 6 },
    !!s && !!c,
    live ? 5000 : false,
  );
  const found = configs.data?.filter((x) => x.client === c?.adapter) ?? [];
  const project = info(home, root),
    label = project?.client ?? p.client;
  function configure(client: string) {
    p.set({
      projects: {
        ...p.projects,
        [projectKey(home, root)]: {
          name: projectName(home, root),
          icon: "Folder",
          exclude: p.exclude,
          ...project,
          client,
        },
      },
    });
  }
  async function test() {
    if (!s || !c) return;
    work(true);
    try {
      const fresh = await summary.refetch({ throwOnError: true }),
        obs = fresh.data?.agents.filter((a) => a.source === c.source);
      show(
        obs?.length
          ? "Latest " +
              clientName(c.adapter) +
              " report · " +
              date(obs[0].last_ms) +
              ". A report does not establish a persistent connection."
          : "No matching reports for this session. Check the hook adapter, recording ID and data directory.",
      );
    } catch (e) {
      error(e);
    } finally {
      work(false);
    }
  }
  async function append() {
    if (!s || !c) return;
    work(true);
    try {
      const r = await call<{ recorded: number; skipped: number } | null>(
        "importEvents",
        { sid: s.id, adapter: c.adapter },
      );
      if (r) {
        show(r.recorded + " reports appended · " + r.skipped + " skipped");
        await cache.invalidateQueries();
      }
    } catch (e) {
      error(e);
    } finally {
      work(false);
    }
  }
  return (
    <>
      <Header title="AI Agents">
        <Refresh
          run={() =>
            Promise.all([
              q.refetch(),
              configs.refetch(),
              ...(s && c ? [summary.refetch(), activity.refetch()] : []),
            ])
          }
        />
      </Header>
      <Status query={q} />
      <Status query={configs} />
      {c && (
        <div className="settings">
          <div className="tabs agentTabs">
            {q.data?.map((a) => (
              <button
                key={a.adapter}
                className={c === a ? "selected" : ""}
                onClick={() => {
                  pick(a.adapter);
                  show("");
                }}
              >
                <AgentIcon client={a.adapter} />
                <span className="truncate">{clientName(a.adapter)}</span>
                {a.launcher && <Check className="ml-auto good" />}
              </button>
            ))}
          </div>
          <section className="min-w-0 grow stack self-start">
            <div className="bar wrap">
              <AgentIcon client={c.adapter} />
              <h2 className="grow mb-0" style={{ fontSize: 16 }}>
                {clientName(c.adapter)}
              </h2>
              <StatusIndicator
                tone={c.launcher || generic ? "good" : "neutral"}
                label={
                  generic
                    ? "Built in"
                    : c.launcher
                      ? "Installed"
                      : "Not detected"
                }
                icon={!!c.launcher || generic}
              />
              <Button variant="primary" onClick={() => open(true)}>
                <Plug />
                Configure
              </Button>
            </div>
            <div className="panel">
              <Row
                label={
                  generic
                    ? "JSONL bridge"
                    : (c.path ?? "No launcher in checked locations")
                }
                hint={
                  generic
                    ? "Import selected local events without installing a client."
                    : c.version
                      ? "File version " + c.version
                      : "File version unavailable"
                }
              >
                {c.path && <CopyButton icon value={c.path} />}
              </Row>
              <Row
                label={generic ? "On-demand import" : "Connection unverified"}
                hint={
                  last
                    ? "Last observed · " +
                      date(last.last_ms) +
                      " · " +
                      reports.reduce((n, a) => n + a.observations, 0) +
                      " reports"
                    : "No reports observed for the selected session."
                }
              >
                <Button disabled={!s || busy} onClick={test}>
                  <Activity />
                  {busy ? "Checking…" : "Test connection evidence"}
                </Button>
              </Row>
              {!generic && (
                <Row
                  label={
                    found.length
                      ? found.length + " MCP configuration entries"
                      : "No MCP entries detected"
                  }
                  hint="Hook configuration is external and unverified."
                >
                  <Button onClick={() => nav("/mcp")}>
                    Inspect MCP
                    <ChevronRight />
                  </Button>
                </Row>
              )}
              {Array.from(new Set(found.map((x) => x.source))).map((path) => (
                <Row
                  label={
                    found.find((x) => x.source === path)!.scope + " MCP source"
                  }
                  hint={path}
                  key={path}
                >
                  <CopyButton value={path} icon />
                </Row>
              ))}
              {root && (
                <Row
                  label={"Project label · " + projectName(home, root)}
                  hint="Applies to future recordings. External clients are unchanged."
                >
                  <Button
                    disabled={label === c.adapter}
                    onClick={() => configure(c.adapter)}
                  >
                    {label === c.adapter ? "Selected" : "Use label"}
                  </Button>
                  <Button
                    disabled={label === p.client}
                    onClick={() => configure(p.client)}
                  >
                    Reset to default
                  </Button>
                </Row>
              )}
            </div>
            {result && (
              <p role="status" className="warn">
                {result}
              </p>
            )}
            <div>
              <h2>Capabilities</h2>
              <div className="panel">
                <Row
                  label="Integration"
                  hint={"CLI · " + c.cli + " / Desktop · " + c.desktop}
                />
                <Row
                  label="Pre-action hooks"
                  hint={c.pre_action.replaceAll("_", " ") + " · " + c.gateway}
                />
                <div className="row flex-wrap">
                  {c.reported.map((x) => (
                    <span className="badge" key={x}>
                      {x}
                    </span>
                  ))}
                </div>
              </div>
            </div>
            {s && (
              <>
                <div className="bar wrap">
                  <h2 className="grow">Recorded activity</h2>
                  <Choice
                    aria-label="Activity session"
                    value={s.id}
                    onChange={(e) => {
                      show("");
                      p.set({ sid: e.target.value });
                    }}
                  >
                    {home.sessions
                      .filter((x) => x.root === root)
                      .map((x) => (
                        <option key={x.id} value={x.id}>
                          {date(x.started_ms)} · {x.id.slice(0, 8)}
                        </option>
                      ))}
                  </Choice>
                </div>
                <Status query={summary} />
                <Status query={activity} />
                {activity.data?.rows.length === 0 && (
                  <p>
                    No {clientName(c.adapter)} reports in this session. Check
                    the adapter and recording ID in Set up.
                  </p>
                )}
                {!!activity.data?.rows.length && (
                  <div className="panel">
                    {activity.data.rows.map((e) => (
                      <button
                        className="row"
                        key={e.id}
                        onClick={() => nav("/flight?search=%23" + e.id)}
                      >
                        <Activity />
                        <div className="grow">
                          <strong>{e.kind.replace(/[._]/g, " ")}</strong>
                          <p>
                            {String(
                              e.metadata?.tool ??
                                e.metadata?.status ??
                                "Client reported",
                            )}
                          </p>
                        </div>
                        <small>{date(e.at_ms)}</small>
                        <ChevronRight />
                      </button>
                    ))}
                  </div>
                )}
                {last && (
                  <Button onClick={() => nav("/flight?category=" + c.source)}>
                    View reported events
                  </Button>
                )}
              </>
            )}
          </section>
        </div>
      )}
      {setup && c && (
        <Modal
          title={"Set up " + clientName(c.adapter)}
          close={() => !busy && open(false)}
        >
          {live ? (
            <>
              <p>
                {generic
                  ? "Pipe JSONL to this command or choose a local file. Supported types include start, tool, command, error and end."
                  : "Back up the client configuration. Use this command with a compatible project hook and the full path to bbr.exe. Check evidence after a harmless action. Remove the hook when done."}
              </p>
              <pre className="my-3">{code}</pre>
              <div className="bar wrap">
                <CopyButton value={code} label="Copy command" />
                {["codex", "claude", "generic"].includes(c.adapter) && (
                  <Button disabled={busy} onClick={append}>
                    {busy ? "Reading…" : "Append JSONL…"}
                  </Button>
                )}
              </div>
              {generic && (
                <pre className="mt-3">
                  {'{"type":"tool","tool":"build","failed":false}'}
                </pre>
              )}
              {result && <p role="status">{result}</p>}
            </>
          ) : (
            <>
              <p>Start a recording to generate a command for that session.</p>
              <Button
                className="mt-3"
                onClick={() => {
                  open(false);
                  record();
                }}
              >
                {root ? "Start recording" : "Add project"}
              </Button>
            </>
          )}
        </Modal>
      )}
    </>
  );
}
