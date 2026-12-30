import {
  AgentIcon,
  Refresh,
  CopyButton,
  StatusIndicator,
  clientName,
} from "./ui";
import type { Found } from "./Agents";
import { Choice } from "./ui";
import { lazy, Suspense, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Network, Plus, Trash2, Settings2 } from "lucide-react";
import {
  Button,
  Header,
  Status,
  Modal,
  Json,
  Row,
  Toggle,
  act,
  cache,
  call,
  date,
  error,
  useData,
  usePrefs,
  type PageProps,
} from "./ui";
import type { Tool } from "./Analytics";
const Topology = lazy(() => import("./Topology"));
type Server = {
  id: string;
  display_name: string;
  timeout_ms: number;
  transport: string;
  enabled: boolean;
  permissions: Record<string, boolean>;
};
type Health = {
  id: string;
  pending: number;
  last_status: string | null;
  concurrency: number;
  discovery_retries: number;
};
type Request = {
  id: string;
  server: string;
  tool: string;
  client: string | null;
  status: string;
  at: number;
  ms: number | null;
  sent: number;
  received: number | null;
};
type Data = {
  servers: Server[];
  health: {
    servers: Health[];
    observed_connections: {
      last_observation: string;
      at_ms: number;
      metadata: { server: string };
    }[];
  };
  calls: Request[];
  stats: { tools: Tool[] };
  listener: {
    sid: string;
    server: string;
    port: number;
    payloads: boolean;
  } | null;
};
export default function MCP({ session: s, home, root }: PageProps) {
  const sid = s?.id ?? "",
    q = useData<Data>("servers", { sid }, true, 5000),
    nav = useNavigate();
  const [id, pick] = useState(""),
    [tools, discover] = useState<string[]>([]),
    [modal, show] = useState(""),
    [mock, preview] = useState<unknown>(),
    [busy, work] = useState(false);
  const scan = useData<Found[]>("scanConfigs", { root: root || null });
  const [adding, register] = useState(false);
  const [inspect, view] = useState<Found>();
  const [section, setSection] = useState<"registered" | "discovered">("registered");
  const [detailTab, setDetailTab] = useState<
    "overview" | "tools" | "permissions" | "traffic" | "config"
  >("overview");
  const [clientFilter, setClientFilter] = useState("");
  const [transportFilter, setTransportFilter] = useState("");
  const [search, setSearch] = useState("");
  const [confirmRemove, setConfirmRemove] = useState<string>("");
  const [configDetail, setConfigDetail] = useState<unknown>();
  const payloads = usePrefs((p) => p.payloads);
  const d = q.data,
    server = d?.servers.find((v) => v.id === id) ?? d?.servers[0],
    health = d?.health.servers.find((h) => h.id === server?.id);
  const activeSection =
    d && !server && (scan.data?.length ?? 0) > 0 && section === "registered"
      ? "discovered"
      : section;
  const foundClients = Array.from(
    new Set((scan.data ?? []).map((x) => x.client)),
  ).sort();
  const foundTransports = Array.from(
    new Set((scan.data ?? []).map((x) => x.transport)),
  ).sort();
  const projectFound = (scan.data ?? []).filter(
    (x) =>
      x.scope.toLowerCase().includes("project") &&
      (!clientFilter || x.client === clientFilter) &&
      (!transportFilter || x.transport === transportFilter) &&
      (x.id + " " + x.client + " " + x.transport)
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  const globalFound = (scan.data ?? []).filter(
    (x) =>
      !x.scope.toLowerCase().includes("project") &&
      (!clientFilter || x.client === clientFilter) &&
      (!transportFilter || x.transport === transportFilter) &&
      (x.id + " " + x.client + " " + x.transport)
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  const requests = d?.calls.filter((c) => c.server === server?.id) ?? [];
  const clients = Array.from(
    new Set(requests.flatMap((c) => (c.client ? [c.client] : []))),
  );
  const stats = d?.stats.tools.filter((t) => t.server === server?.id) ?? [];
  const names = Array.from(new Set([...tools, ...stats.map((t) => t.tool)]));
  const live = s?.status === "running" && server?.enabled;
  const close = () => show("");
  async function run() {
    work(true);
    try {
      const v = await call<{ name: string }[]>("discover", {
        id: server!.id,
        sid,
      });
      discover(v.map((t) => t.name.replace(server!.id + "__", "")));
      show("catalog");
      void cache.invalidateQueries();
    } catch (e) {
      error(e);
    } finally {
      work(false);
    }
  }
  return (
    <>
      <Header
        title="MCP Manager"
        sub="Manage registered servers, tool discovery, permissions, and gateway traffic."
      >
        <div className="segments">
          <button
            aria-pressed={activeSection === "registered"}
            onClick={() => setSection("registered")}
          >
            Registered ({d?.servers.length ?? 0})
          </button>
          <button
            aria-pressed={activeSection === "discovered"}
            onClick={() => setSection("discovered")}
          >
            Discovered ({scan.data?.length ?? 0})
          </button>
        </div>
        <Refresh run={() => Promise.all([q.refetch(), scan.refetch()])} />
        <Button variant="primary" onClick={() => register(true)}>
          <Plus />
          Register server
        </Button>
      </Header>
      {adding && (
        <Registration
          root={root}
          close={() => register(false)}
          done={(id) => {
            pick(id);
            discover([]);
            setSection("registered");
          }}
        />
      )}
      <Status query={q} />
      <Status query={scan} />
      <div className="bar wrap mb-3" style={{ gap: 8 }}>
        <input
          type="search"
          className="grow"
          style={{ minWidth: 220 }}
          aria-label="Search MCP servers"
          placeholder={
            activeSection === "discovered"
              ? "Search discovered configurations by ID, client, or transport…"
              : "Search registered servers…"
          }
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {activeSection === "discovered" && foundClients.length > 1 && (
          <Choice
            aria-label="Filter by client"
            value={clientFilter}
            onChange={(e) => setClientFilter(e.target.value)}
          >
            <option value="">All clients</option>
            {foundClients.map((c) => (
              <option key={c} value={c}>
                {clientName(c)}
              </option>
            ))}
          </Choice>
        )}
        {activeSection === "discovered" && foundTransports.length > 1 && (
          <Choice
            aria-label="Filter by transport"
            value={transportFilter}
            onChange={(e) => setTransportFilter(e.target.value)}
          >
            <option value="">All transports</option>
            {foundTransports.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Choice>
        )}
      </div>
      {activeSection === "discovered" && (
        <div className="stack">
          {scan.data?.length === 0 && (
            <div className="panel pad">
              <h2>No client MCP configurations found</h2>
              <p>
                Supported global and project config files were scanned in
                read-only mode. Use Register server to add a trusted server
                directly.
              </p>
            </div>
          )}
          {[
            ["Project configurations", projectFound],
            ["Global configurations", globalFound],
          ].map(
            ([label, items]) =>
              (items as Found[]).length > 0 && (
                <section className="panel" key={label as string}>
                  <div className="sectionHeader">
                    <Network />
                    <span>{label as string}</span>
                    <small>{(items as Found[]).length}</small>
                  </div>
                  {(items as Found[]).map((x, i) => {
                    const registered = d?.servers.find((a) => a.id === x.id);
                    return (
                      <button key={i} className="row" onClick={() => view(x)}>
                        <AgentIcon client={x.client} />
                        <div className="grow min-w-0 text-left">
                          <strong className="block truncate">{x.id}</strong>
                          <p className="truncate">
                            {clientName(x.client)} · {x.scope} · {x.transport}
                          </p>
                        </div>
                        <StatusIndicator
                          tone={
                            registered
                              ? "good"
                              : x.supported
                                ? "neutral"
                                : "na"
                          }
                          label={
                            registered
                              ? "Registered"
                              : x.supported
                                ? "Ready to register"
                                : "Inspect only"
                          }
                          icon={!!registered}
                        />
                        <Button className="sm" variant="ghost" asChild>
                          <span>Inspect</span>
                        </Button>
                      </button>
                    );
                  })}
                </section>
              ),
          )}
        </div>
      )}
      {inspect && (
        <Modal title={inspect.id} close={() => view(undefined)}>
          <Row
            label={clientName(inspect.client) + " · " + inspect.scope}
            hint={inspect.source}
          />
          <Row
            label={inspect.transport}
            hint="Read-only discovery. A matching ID alone cannot verify an endpoint or a connection."
          />
          {d?.servers.some((a) => a.id === inspect.id) ? (
            <Button
              onClick={() => {
                pick(inspect.id);
                discover([]);
                view(undefined);
              }}
            >
              Inspect registered ID
            </Button>
          ) : inspect.supported ? (
            <Button
              variant="primary"
              disabled={busy}
              onClick={async () => {
                work(true);
                try {
                  await act(
                    "registerFound",
                    {
                      root: root || null,
                      source: inspect.source,
                      id: inspect.id,
                    },
                    "Server registered",
                    () => {
                      pick(inspect.id);
                      discover([]);
                      view(undefined);
                    },
                  );
                } finally {
                  work(false);
                }
              }}
            >
              Review and register…
            </Button>
          ) : (
            <p className="warn">
              Automatic translation is unavailable. Use a trusted BBR JSON file
              for custom arguments, environment references or other supported
              local endpoints.
            </p>
          )}
        </Modal>
      )}
      {activeSection === "registered" && server && (
        <div className="bar wrap mb-3">
          <h2 className="grow mb-0">Registered servers</h2>

          <span className="badge">
            {d?.health.observed_connections
              .filter((x) => x.metadata.server === server.id)
              .at(-1)
              ?.last_observation.replace("mcp.", "Last observed · ")
              .replaceAll("_", " ") ?? "Connection unknown"}
          </span>
        </div>
      )}
      {activeSection === "registered" && d?.listener && (
        <div className="panel mb-4">
          <Row
            label={
              "Gateway · " +
              d.listener.server +
              " · " +
              d.listener.sid.slice(0, 8)
            }
            hint={
              "http://127.0.0.1:" +
              d.listener.port +
              "/mcp · Payloads " +
              (d.listener.payloads ? "on" : "off")
            }
          >
            <Button onClick={() => act("disconnect", {}, "Stopping gateway")}>
              Stop gateway
            </Button>
          </Row>
        </div>
      )}
      {activeSection === "registered" && d && !server && (
        <div className="panel pad">
          <h2>No registered MCP servers</h2>
          <p className="mb-3">
            Register a trusted native program or loopback HTTP endpoint, or
            inspect discovered client configurations to import one.
          </p>
          <div className="bar wrap">
            <Button variant="primary" onClick={() => register(true)}>
              <Plus />
              Register server
            </Button>
            {(scan.data?.length ?? 0) > 0 && (
              <Button onClick={() => setSection("discovered")}>
                View discovered ({scan.data?.length})
              </Button>
            )}
          </div>
        </div>
      )}
      {activeSection === "registered" && server && health && (
        <>
          <div className="bar flex-wrap">
            <Choice
              value={server.id}
              disabled={busy}
              aria-label="Server"
              onChange={(e) => {
                pick(e.target.value);
                discover([]);
              }}
            >
              {d?.servers.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.display_name} · {x.id}
                </option>
              ))}
            </Choice>
            <span className="grow" />
            <Toggle
              label="Enable server"
              value={server.enabled}
              set={(enabled) =>
                act("enable", { id: server.id, enabled }, "Server updated")
              }
            />
            {server.enabled ? "Enabled" : "Disabled"}
            <Button disabled={!live || busy} onClick={run}>
              {busy ? "Working…" : "Discover tools"}
            </Button>
            <Button
              disabled={!live || !!d?.listener}
              onClick={() => show("listen")}
            >
              <Network />
              Start gateway
            </Button>
            <Button
              onClick={() =>
                act("serverDetail", { id: server.id }, undefined, (v) =>
                  setConfigDetail(v),
                )
              }
            >
              <Settings2 />
              Inspect config
            </Button>
            <Button
              variant="danger"
              onClick={() => setConfirmRemove(server.id)}
            >
              <Trash2 />
              Remove
            </Button>
          </div>
          {configDetail != null && (
            <Modal
              title={"Configuration · " + server.display_name}
              close={() => setConfigDetail(undefined)}
            >
              <p className="mb-2">
                Secret environment variable values are never stored or displayed.
              </p>
              <Json value={configDetail} />
            </Modal>
          )}
          {confirmRemove && (
            <Modal
              title={"Remove " + confirmRemove + "?"}
              close={() => setConfirmRemove("")}
            >
              <p>
                Unregisters this MCP server and removes its tool permission
                rules from BlackBox Recorder. Historical session events and
                external client configurations stay untouched.
              </p>
              <div className="actions">
                <Button onClick={() => setConfirmRemove("")}>Cancel</Button>
                <Button
                  variant="danger"
                  onClick={() => {
                    const target = confirmRemove;
                    setConfirmRemove("");
                    void act("removeServer", { id: target }, "Server removed", () => {
                      pick("");
                      discover([]);
                    });
                  }}
                >
                  Remove server
                </Button>
              </div>
            </Modal>
          )}
          <div className="segments mb-3 mt-3" role="tablist">
            {(
              [
                ["overview", "Overview"],
                ["tools", `Tools (${names.length})`],
                ["permissions", "Permissions"],
                ["traffic", `Traffic (${requests.length})`],
                ["config", "Configuration"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                role="tab"
                aria-selected={detailTab === k}
                aria-pressed={detailTab === k}
                onClick={() => setDetailTab(k)}
              >
                {label}
              </button>
            ))}
          </div>

          {detailTab === "overview" && (
            <>
              <p className="mb-3">
                {server.transport} · Last result{" "}
                {health.last_status ?? "unobserved"} · {health.pending} pending
                across sessions.{" "}
                {s?.status !== "running" && "Start recording to connect."}
              </p>
              <Suspense fallback={<p>Loading relationships…</p>}>
                <Topology
                  server={server.id}
                  clients={clients}
                  tools={names}
                  active={
                    live
                      ? requests
                          .filter((r) => r.status === "pending")
                          .map((r) => r.tool)
                      : []
                  }
                  listener={
                    d?.listener?.server === server.id && d.listener.sid === sid
                  }
                  transport={server.transport}
                  linked={
                    !!clients.length ||
                    !!stats.length ||
                    !!tools.length ||
                    (d?.listener?.server === server.id && d.listener.sid === sid)
                  }
                />
              </Suspense>
              <div className="signals mt-3">
                {[
                  ["Tools", names.length],
                  ["Calls", stats.reduce((n, x) => n + x.calls, 0)],
                  ["Errors", stats.reduce((n, x) => n + x.errors, 0)],
                  [
                    "Last latency",
                    requests[0]?.ms == null ? "—" : requests[0].ms + " ms",
                  ],
                ].map(([k, v]) => (
                  <div key={k}>
                    <small>{k}</small>
                    <b className="tabular-nums">{v}</b>
                  </div>
                ))}
              </div>
            </>
          )}

          {detailTab === "tools" && (
            <div className="panel">
              {names.length ? (
                names.map((t) => {
                  const st = stats.find((x) => x.tool === t);
                  const allowed = server.permissions[t] ?? true;
                  return (
                    <Row
                      key={t}
                      label={t}
                      hint={
                        st
                          ? `${st.calls} calls · ${st.errors} errors`
                          : "No calls recorded yet"
                      }
                    >
                      <Toggle
                        label={`Allow ${t}`}
                        value={allowed}
                        set={(enabled) =>
                          act(
                            "permission",
                            { id: server.id, tool: t, enabled, client: null },
                            "Permission updated",
                          )
                        }
                      />
                    </Row>
                  );
                })
              ) : (
                <p className="pad muted">
                  No tools discovered yet. Start a recording and click Discover
                  tools.
                </p>
              )}
            </div>
          )}

          {detailTab === "permissions" && (
            <div className="panel">
              <Row
                label="Routing limits"
                hint={
                  server.timeout_ms +
                  " ms timeout · " +
                  health.concurrency +
                  " concurrent · " +
                  health.discovery_retries +
                  " discovery retries"
                }
              >
                <Button className="sm" onClick={() => show("limits")}>
                  Edit limits
                </Button>
              </Row>
              <Row
                label="Tool rules"
                hint="Default allow unless restricted. Client names are self-reported."
              >
                <Button className="sm" onClick={() => show("permissions")}>
                  Set rule
                </Button>
              </Row>
              {Object.entries(server.permissions).map(([tool, allowed]) => (
                <Row
                  key={tool}
                  label={tool}
                  hint={allowed ? "Allowed" : "Denied"}
                >
                  <Toggle
                    label={"Allow " + tool}
                    value={allowed}
                    set={(enabled) =>
                      act(
                        "permission",
                        { id: server.id, tool, enabled, client: null },
                        "Permission updated",
                      )
                    }
                  />
                </Row>
              ))}
            </div>
          )}

          {detailTab === "traffic" && (
            <>
              <div className="bar mb-3">
                <h2 className="grow mb-0">Request history</h2>
                <Button className="sm" onClick={() => nav("/analytics")}>
                  Traffic &amp; latency
                </Button>
              </div>
              <div className="panel">
                {requests.length === 0 ? (
                  <p className="pad muted">
                    No recent requests for this server.
                  </p>
                ) : (
                  requests.map((r) => (
                    <div className="row wrap" key={r.id}>
                      <div className="grow min-w-0">
                        <strong className="mono" style={{ fontSize: 12 }}>
                          {r.tool}
                        </strong>
                        <p className="tabular-nums">
                          {r.client ?? "Unidentified client"} · {date(r.at)} ·{" "}
                          {r.ms ?? "—"} ms · {r.sent} B sent ·{" "}
                          {r.received ?? "—"} B received
                        </p>
                      </div>
                      <StatusIndicator
                        tone={
                          /error|timeout/.test(r.status)
                            ? "bad"
                            : r.status === "pending"
                              ? "amber"
                              : "good"
                        }
                        label={
                          r.status[0].toUpperCase() +
                          r.status.slice(1).replaceAll("_", " ")
                        }
                        icon
                      />
                      <Button
                        className="sm"
                        onClick={() =>
                          act("mock", { sid, id: r.id }, undefined, (v) => {
                            preview(v);
                            show(r.id);
                          })
                        }
                      >
                        Preview mock
                      </Button>
                    </div>
                  ))
                )}
              </div>
            </>
          )}

          {detailTab === "config" && (
            <div className="panel pad">
              <div className="bar mb-2">
                <strong className="grow">Server configuration</strong>
                <Button
                  className="sm"
                  onClick={() =>
                    act("serverDetail", { id: server.id }, undefined, (v) =>
                      setConfigDetail(v),
                    )
                  }
                >
                  <Settings2 />
                  Inspect full JSON
                </Button>
              </div>
              <p className="mb-3">
                Transport: <code className="mono">{server.transport}</code> ·
                Timeout: <span className="tabular-nums">{server.timeout_ms} ms</span>{" "}
                · Concurrency:{" "}
                <span className="tabular-nums">{health.concurrency}</span>
              </p>
              <p className="infoNote">
                Secret environment variable values are never stored or displayed.
              </p>
            </div>
          )}
          {modal && (
            <Modal
              title={
                (
                  {
                    listen: "Start loopback gateway",
                    limits: "Routing limits",
                    permissions: "Tool permission",
                    catalog: "Discovered tools",
                  } as Record<string, string>
                )[modal] ?? "Offline mock preview"
              }
              close={close}
            >
              <p className="mb-3">
                {server.display_name} · {server.transport} · {server.id}
              </p>
              {modal === "catalog" ? (
                <>
                  {tools.length ? (
                    tools.map((t) => <Row label={t} key={t} />)
                  ) : (
                    <p>No tools returned.</p>
                  )}
                </>
              ) : ["listen", "limits", "permissions"].includes(modal) ? (
                <form
                  className="serverForm"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const form = new FormData(e.currentTarget),
                      id = server.id;
                    if (modal === "listen")
                      void act(
                        "listen",
                        {
                          id,
                          sid,
                          port: Number(form.get("port")),
                          token: form.get("token"),
                          payloads,
                        },
                        "Gateway started",
                        close,
                      );
                    if (modal === "limits")
                      void act(
                        "configure",
                        {
                          id,
                          concurrency: Number(form.get("concurrency")),
                          retries: Number(form.get("retries")),
                          timeout: Number(form.get("timeout")),
                        },
                        "Limits updated",
                        close,
                      );
                    if (modal === "permissions")
                      void act(
                        "permission",
                        {
                          id,
                          client: form.get("client") || null,
                          tool: form.get("tool"),
                          enabled: form.get("policy") === "allow",
                        },
                        "Permission updated",
                        close,
                      );
                  }}
                >
                  {modal === "listen" ? (
                    <>
                      <p>
                        Only on 127.0.0.1. Configure your client with this same
                        bearer token and the /mcp endpoint. Payload capture is{" "}
                        {payloads ? "on" : "off"}. Closing the app stops the
                        listener.
                      </p>
                      <label>
                        Port
                        <input
                          name="port"
                          type="number"
                          min={1024}
                          max={65535}
                          defaultValue={8181}
                          required
                        />
                      </label>
                      <label>
                        Random bearer token
                        <input
                          name="token"
                          type="password"
                          autoComplete="off"
                          minLength={32}
                          required
                        />
                      </label>
                    </>
                  ) : modal === "limits" ? (
                    <>
                      <label>
                        Timeout in ms · reconnect after saving
                        <input
                          name="timeout"
                          type="number"
                          min={50}
                          max={300000}
                          defaultValue={server.timeout_ms}
                          required
                        />
                      </label>
                      <label>
                        Concurrency
                        <input
                          name="concurrency"
                          type="number"
                          min={1}
                          max={64}
                          defaultValue={health.concurrency}
                          required
                        />
                      </label>
                      <label>
                        Discovery retries
                        <input
                          name="retries"
                          type="number"
                          min={0}
                          max={2}
                          defaultValue={health.discovery_retries}
                          required
                        />
                      </label>
                    </>
                  ) : (
                    <>
                      <label>
                        Original tool or *
                        <input
                          name="tool"
                          required
                          placeholder={names[0] ?? "*"}
                        />
                      </label>
                      <label>
                        Client name · leave blank for server rules
                        <input name="client" />
                      </label>
                      <label>
                        Access
                        <Choice name="policy">
                          <option value="deny">Deny</option>
                          <option value="allow">Allow</option>
                        </Choice>
                      </label>
                    </>
                  )}
                  <div className="actions">
                    <Button variant="primary">
                      {modal === "listen" ? "Start" : "Save"}
                    </Button>
                  </div>
                </form>
              ) : (
                <>
                  <p>
                    Simulated response. No upstream will be contacted by the
                    mock server.
                  </p>
                  <Json value={mock} />
                  <CopyButton
                    value={
                      'bbr --data-dir "' +
                      home.directory +
                      '" mcp mock ' +
                      sid +
                      " " +
                      modal +
                      " --serve"
                    }
                    label="Copy stdio replay command"
                  />
                </>
              )}
            </Modal>
          )}
        </>
      )}
    </>
  );
}
function Registration({
  root,
  close,
  done,
}: {
  root: string;
  close: () => void;
  done: (id: string) => void;
}) {
  const [type, mode] = useState("stdio"),
    [issue, fail] = useState(""),
    [busy, work] = useState(false);
  return (
    <Modal title="Register MCP server" close={() => !busy && close()}>
      <form
        className="serverForm"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget),
            field = (k: string) => String(f.get(k) ?? "").trim();
          const id = field("id"),
            transport =
              type === "stdio"
                ? {
                    type,
                    executable: field("exe"),
                    cwd: field("cwd"),
                    args: field("args").split(/\r?\n/).filter(Boolean),
                    env: field("env")
                      .split(",")
                      .map((x) => x.trim())
                      .filter(Boolean),
                  }
                : {
                    type,
                    url: field("url"),
                    bearer_env: field("bearer") || null,
                  };
          work(true);
          fail("");
          try {
            await call("addServer", {
              server: { id, display_name: field("title") || id, transport },
            });
            await cache.invalidateQueries({ queryKey: ["servers"] });
            done(id);
            close();
          } catch (e) {
            fail(String(e));
          } finally {
            work(false);
          }
        }}
      >
        <div className="segments">
          {["stdio", "http"].map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={type === t}
              onClick={() => mode(t)}
            >
              {t === "stdio" ? "Native program" : "Loopback HTTP"}
            </button>
          ))}
        </div>
        <div className="formPair">
          <label>
            Server ID
            <input
              name="id"
              placeholder="local-tools"
              required
              pattern={"[a-z0-9\\-]{1,24}"}
              title="1–24 lowercase letters, digits or hyphens"
            />
          </label>
          <label>
            Display name
            <input name="title" maxLength={128} />
          </label>
        </div>
        {type === "stdio" ? (
          <>
            <label>
              Executable path
              <div className="bar" style={{ gap: 6 }}>
                <input
                  className="grow"
                  required
                  id="mcp-exe"
                  name="exe"
                  placeholder="Absolute path to .exe"
                />
                <Button
                  type="button"
                  onClick={async () => {
                    try {
                      const path = await call<string | null>("pickPath", {
                        folder: false,
                      });
                      const el = document.getElementById(
                        "mcp-exe",
                      ) as HTMLInputElement | null;
                      if (path && el) el.value = path;
                    } catch (e) {
                      fail(String(e));
                    }
                  }}
                >
                  Browse…
                </Button>
              </div>
            </label>
            <label>
              Working directory
              <div className="bar" style={{ gap: 6 }}>
                <input
                  className="grow"
                  id="mcp-cwd"
                  name="cwd"
                  defaultValue={root}
                  required
                />
                <Button
                  type="button"
                  onClick={async () => {
                    try {
                      const path = await call<string | null>("pickPath", {
                        folder: true,
                      });
                      const el = document.getElementById(
                        "mcp-cwd",
                      ) as HTMLInputElement | null;
                      if (path && el) el.value = path;
                    } catch (e) {
                      fail(String(e));
                    }
                  }}
                >
                  Browse…
                </Button>
              </div>
            </label>
            <label>
              Arguments
              <textarea name="args" placeholder="One argument per line" />
            </label>
            <label>
              Environment variable names
              <input name="env" placeholder="Comma-separated names only" />
            </label>
          </>
        ) : (
          <>
            <label>
              Numeric loopback URL
              <input
                type="url"
                required
                name="url"
                placeholder="http://127.0.0.1:8181/mcp"
              />
            </label>
            <label>
              Bearer token environment variable
              <input name="bearer" placeholder="Variable name only" />
            </label>
          </>
        )}
        <p>
          Keep secrets out of arguments. Registration requires review and starts
          no process.
        </p>
        {issue && (
          <p className="warn" role="alert">
            {issue}
          </p>
        )}
        <div className="actions">
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={async () => {
              work(true);
              try {
                const r = await call<{ id: string } | null>("register");
                if (r) {
                  await cache.invalidateQueries();
                  done(r.id);
                  close();
                }
              } catch (e) {
                fail(String(e));
              } finally {
                work(false);
              }
            }}
          >
            Advanced · JSON…
          </Button>
          <Button disabled={busy} variant="primary">
            {busy ? "Reviewing…" : "Review registration"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
