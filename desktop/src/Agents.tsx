import { useState } from "react";
import { Plug, ChevronRight, Activity, Check } from "lucide-react";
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
type Integration = {
  bridge: string;
  ready: boolean;
  path?: string;
  configured?: boolean;
  can_create?: boolean;
  problem?: string;
  preview?: string;
  activity?: {
    connected: boolean;
    last?: number;
    hook?: number;
    stream?: number;
    mcp?: number;
    error?: number;
    interrupted: boolean;
  };
};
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
  const gatewayOnly = c?.adapter === "claude-desktop";
  const params = {
    root,
    adapter: c?.adapter,
    sid: s?.id ?? null,
    install: false,
  };
  const health = useData<Integration>(
    "integration",
    params,
    !!root && !!c,
    live ? 3000 : false,
  );
  const h = health.data,
    a = h?.activity;
  const native = !!(a?.hook || a?.stream);
  const mode = !a
    ? "Checking activity"
    : native
      ? a?.mcp
        ? "Native + MCP"
        : "Native recording"
      : a?.mcp
        ? "MCP recording"
        : a?.last
          ? "Imported reports"
          : "Filesystem only";
  const connection = !live
    ? "Historical"
    : a?.connected
      ? "Stream connected"
      : a?.interrupted
        ? "Stream interrupted"
        : a?.hook
          ? "Hook received · on demand"
          : a?.mcp
            ? "MCP activity observed"
            : a?.stream
              ? "Stream closed"
              : "No live evidence";
  const code =
    c && s && h
      ? '& "' +
        h.bridge +
        '" --data-dir "' +
        home.directory +
        '" client ' +
        (generic ? "import " + s.id : "hook auto") +
        " " +
        c.adapter
      : "";
  const stream =
    c && s && h && ["codex", "claude", "generic"].includes(c.adapter)
      ? (c.adapter === "codex"
          ? 'codex exec --json "YOUR TASK"'
          : c.adapter === "claude"
            ? 'claude -p "YOUR TASK" --verbose --output-format stream-json'
            : "YOUR_JSONL_COMMAND") +
        ' | & "' +
        h.bridge +
        '" --data-dir "' +
        home.directory +
        '" client stream ' +
        s.id +
        " " +
        c.adapter
      : "";
  const reports = gatewayOnly
      ? []
      : (summary.data?.agents.filter((a) => a.source === c?.source) ?? []),
    last = reports[0];
  const activity = useData<{ rows: import("./ui").EventRow[] }>(
    "timeline",
    { sid: s?.id, search: "", category: c?.source, before: 0, limit: 6 },
    !!s && !!c && !gatewayOnly,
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
      const [fresh, inventory] = await Promise.all([
        health.refetch({ throwOnError: true }),
        q.refetch({ throwOnError: true }),
        configs.refetch({ throwOnError: true }),
        ...(gatewayOnly ? [] : [activity.refetch({ throwOnError: true })]),
      ]);
      const state = fresh.data,
        evidence = state?.activity;
      const detected = inventory.data?.some(
        (x) => x.adapter === c.adapter && x.launcher,
      );
      show(
        [
          generic
            ? "Built-in bridge"
            : detected
              ? "Launcher detected"
              : "Launcher not detected",
          gatewayOnly
            ? "MCP gateway only"
            : state?.problem ||
              (generic
                ? "JSONL input"
                : state?.configured
                  ? "Project hook matches"
                  : "No matching managed hook"),
          evidence?.last
            ? "Last evidence " + date(evidence.last)
            : "No reports yet. Run a harmless client action and check again.",
          evidence?.connected
            ? "Live stream lease verified"
            : evidence?.hook
              ? "Hook delivery verified"
              : "No live stream lease",
        ].join(" · "),
      );
    } catch (e) {
      error(e);
    } finally {
      work(false);
    }
  }
  async function install() {
    work(true);
    try {
      await call("integration", { ...params, install: true });
      await health.refetch();
      show(
        "Hook created. Review the client trust prompt, then run a harmless action and test the integration.",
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
              ...(root && c ? [health.refetch()] : []),
              ...(s && c && !gatewayOnly
                ? [summary.refetch(), activity.refetch()]
                : []),
            ])
          }
        />
      </Header>
      <Status query={q} />
      <Status query={configs} />
      {root && c && <Status query={health} />}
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
                Set up / repair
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
                label={s ? mode + " · " + connection : "No recording selected"}
                hint={
                  a?.last && s
                    ? "Session " +
                      s.id.slice(0, 8) +
                      " · Last event " +
                      date(a.last)
                    : "No reports observed for this client in the selected session."
                }
              >
                <Button disabled={!s || busy} onClick={test}>
                  <Activity />
                  {busy ? "Checking…" : "Test integration"}
                </Button>
              </Row>
              <Row
                label={
                  gatewayOnly
                    ? "Gateway only"
                    : generic
                      ? "JSONL bridge"
                      : h?.configured
                        ? "Project hook configured"
                        : h?.path
                          ? "No matching project hook"
                          : "Manual configuration"
                }
                hint={
                  h?.problem ??
                  h?.path ??
                  "Use the setup instructions for this client."
                }
              />
              {(a?.error || a?.interrupted) && (
                <p className="warn pad">
                  {a.error
                    ? "Last integration error " + date(a.error)
                    : "Stream ended without closing. Restart the bridge."}
                </p>
              )}
              {!generic && (
                <Row
                  label={
                    found.length
                      ? found.length + " MCP configuration entries"
                      : "No MCP entries detected"
                  }
                  hint="Only calls routed through BBR can be recorded. Client names on MCP calls are self-reported."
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
            {s && !gatewayOnly && (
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
          {gatewayOnly ? (
            <>
              <p>
                Route tools through the MCP gateway. Claude Desktop conversation
                and local file activity are unavailable through this adapter.
              </p>
              <Button onClick={() => nav("/mcp")}>Open MCP Gateway</Button>
            </>
          ) : live ? (
            <>
              {h?.preview ? (
                <>
                  <p>Project configuration · {h.path}</p>
                  <p>
                    Review before enabling. The hook routes events to the only
                    running recording for this project. Trust the hook in your
                    client and start a new conversation.
                  </p>
                  <pre className="my-3">{h.preview}</pre>
                  <div className="bar wrap">
                    <CopyButton value={h.preview} label="Copy configuration" />
                    {h.can_create && (
                      <Button disabled={busy} onClick={install}>
                        Review and create hook…
                      </Button>
                    )}
                  </div>
                  {h.problem && <p className="warn">{h.problem}</p>}
                </>
              ) : (
                <>
                  <p>
                    {generic
                      ? "Pipe JSONL to this command or select a file."
                      : "Use a compatible hook that supplies the workspace and event name. Review settings in your client."}
                  </p>
                  <pre className="my-3">{code}</pre>
                  <CopyButton value={code} label="Copy command" />
                </>
              )}
              {stream && (
                <>
                  <p className="mt-3">
                    Live PowerShell stream · run from the project root. Choose
                    one input route to avoid duplicate evidence.
                  </p>
                  <pre className="my-3">{stream}</pre>
                  <div className="bar wrap">
                    <CopyButton value={stream} label="Copy stream command" />
                    <Button disabled={busy} onClick={append}>
                      {busy ? "Reading…" : "Append JSONL…"}
                    </Button>
                  </div>
                </>
              )}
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
