import { useState } from "react";
import { FileCode2, X } from "lucide-react";
import { projectName } from "./Projects";
import { sessionName } from "./Switchers";
import {
  ComposedChart,
  Area,
  Line,
  CartesianGrid,
  XAxis,
  YAxis,
  Bar,
  ResponsiveContainer,
  Tooltip,
} from "recharts";
import {
  AgentIcon,
  Tip,
  Button,
  Refresh,
  Choice,
  Header,
  Status,
  Empty,
  Virtual,
  date,
  duration,
  bytes,
  clientName,
  useData,
  type PageProps,
} from "./ui";
export type Tool = {
  server: string;
  tool: string;
  calls: number;
  errors: number;
  error_rate_pct?: number;
  mean_ms: number | null;
  request_bytes: number;
  response_bytes: number;
  estimated_traffic_tokens: number;
};
type BreakdownItem = {
  key: string;
  label: string;
  count: number;
  pct: number;
  color: string;
};
type AnalyticsInsights = {
  total_events: number;
  total_file_changes: number;
  total_findings: number;
  checks_passed: number;
  checks_failed: number;
  total_checkpoints: number;
  total_restored: number;
  total_mcp_calls: number;
  total_mcp_errors: number;
  checks_pass_rate: string;
  checks_fail_rate: string;
  mcp_error_rate: string;
  active_hour_buckets: number;
  peak_hour_events: number;
  change_breakdown: BreakdownItem[];
  top_file_types: BreakdownItem[];
  agent_reports: BreakdownItem[];
};
type Report = {
  comparison: [string, number, number, number, number][];
  breakdown: Record<string, [string, number][]>;
  sessions: number;
  duration: number;
  series: number[][];
  tools: Tool[];
  insights?: AnalyticsInsights;
};
export function Tools({ data }: { data: Tool[] }) {
  return (
    <div className="panel overflow-x-auto">
      <div style={{ minWidth: 680 }}>
        <div className="toolHead">
          <span>Server</span>
          <span>Tool</span>
          <span className="num">Calls</span>
          <span className="num">Mean</span>
          <span className="num">Errors</span>
          <span className="num">Sent</span>
          <span className="num">Received</span>
        </div>
        {data.length ? (
          <Virtual
            height={Math.min(data.length * 40, 320)}
            size={40}
            count={data.length}
            item={(i) => {
              const t = data[i];
              const pct =
                t.error_rate_pct ?? (t.calls ? (100 * t.errors) / t.calls : 0);
              return (
                <div className="toolRow">
                  <code className="mono truncate" title={t.server}>
                    {t.server}
                  </code>
                  <code className="mono truncate" title={t.tool}>
                    {t.tool}
                  </code>
                  <span className="num">{t.calls.toLocaleString()}</span>
                  <span className="num muted">
                    {t.mean_ms == null ? "—" : `${Math.round(t.mean_ms)} ms`}
                  </span>
                  <span className={"num " + (t.errors > 0 ? "bad" : "muted")}>
                    {t.errors} · {pct.toFixed(1)}%
                  </span>
                  <span className="num muted">{bytes(t.request_bytes)}</span>
                  <span className="num muted">{bytes(t.response_bytes)}</span>
                </div>
              );
            }}
          />
        ) : (
          <p className="pad muted">No routed calls match these filters.</p>
        )}
      </div>
    </div>
  );
}
const day = 86400000;
const metrics = [
  "Events",
  "File changes",
  "Guardian findings",
  "Checks passed",
  "Checks failed",
  "Checkpoints",
  "Restored files",
  "MCP calls",
];
function windowFor(
  p: string,
  now: number,
  earliest: number,
  from: string,
  to: string,
) {
  const end = to ? new Date(to + "T00:00:00Z").getTime() + day : now + 1;
  const start = from
    ? new Date(from + "T00:00:00Z").getTime()
    : p === "Lifetime"
      ? earliest
      : end - ({ Hour: 1 / 24, Day: 1, Week: 7, Month: 30 }[p] ?? 7) * day;
  const step =
    end - start <= 3600000
      ? Math.max(60000, Math.ceil((end - start) / 48))
      : end - start <= day
        ? 3600000
        : Math.max(1, Math.ceil((end - start) / (day * 60))) * day;
  return { start, end, step };
}
export default function Analytics({ home, root: project, select }: PageProps) {
  const [period, pick] = useState("Week"),
    [from, since] = useState(""),
    [to, until] = useState(""),
    [root, projectFilter] = useState(project),
    [sid, sessionFilter] = useState(""),
    [client, clientFilter] = useState(""),
    [server, serverFilter] = useState(""),
    [tool, toolFilter] = useState(""),
    [metric, metricFilter] = useState(0);
  const [now, refresh] = useState(Date.now);
  const { start, end, step } = windowFor(
    period,
    now,
    home.sessions.at(-1)?.started_ms ?? now,
    from,
    to,
  );
  const [bucket, drill] = useState<number>();
  const q = useData<Report>(
    "analytics",
    { filters: { start, end, step, root, sid, client, server: "", tool: "" } },
    end > start,
  );
  const d = q.data;
  const first =
    bucket !== undefined && bucket >= start && bucket < end
      ? bucket
      : undefined;
  function go(search = "") {
    const s = home.sessions.find((x) => x.id === sid);
    if (s)
      select(
        s,
        "/flight?search=" +
          encodeURIComponent(search) +
          "&from=" +
          (first ?? start) +
          "&through=" +
          ((first ? Math.min(end, first + step) : end) - 1),
      );
  }
  const bins = new Map(d?.series.map((r) => [r[0], r.slice(1)]));
  const data = Array.from(
    { length: Math.min(1000, Math.ceil((end - start) / step)) },
    (_, i) => ({
      at: start + i * step,
      count: bins.get(i)?.[metric] ?? 0,
      changes: bins.get(i)?.[1] ?? 0,
      mcp: bins.get(i)?.[7] ?? 0,
    }),
  );
  const total = (i: number) => d?.series.reduce((a, r) => a + r[i + 1], 0) ?? 0;
  return (
    <>
      <Header title="Analytics" sub="Rolling periods · Custom dates use UTC">
        <Refresh
          busy={q.isFetching}
          run={async () => {
            refresh(Date.now());
            await q.refetch();
          }}
        />
        <div className="segments">
          {["Hour", "Day", "Week", "Month", "Lifetime"].map((p) => (
            <button
              key={p}
              aria-pressed={!from && !to && period === p}
              onClick={() => {
                drill(undefined);
                pick(p);
                since("");
                until("");
                refresh(Date.now());
              }}
            >
              {p}
            </button>
          ))}
        </div>
      </Header>
      <div className="bar flex-wrap filters mb-4">
        <Choice
          aria-label="Project"
          value={root}
          onChange={(e) => {
            projectFilter(e.target.value);
            sessionFilter("");
          }}
        >
          <option value="">All projects</option>
          {Array.from(new Set(home.sessions.map((s) => s.root))).map((r) => (
            <option key={r} value={r} title={r}>
              {projectName(home, r)}
            </option>
          ))}
        </Choice>
        <Choice
          aria-label="Filter session"
          value={sid}
          onChange={(e) => sessionFilter(e.target.value)}
        >
          <option value="">All sessions</option>
          {home.sessions
            .filter(
              (s) =>
                (!root || s.root === root) &&
                (!client || (s.client ?? "generic") === client),
            )
            .map((s) => (
              <option key={s.id} value={s.id}>
                {sessionName(home, s)} · {s.id.slice(0, 6)}
              </option>
            ))}
        </Choice>
        <Choice
          aria-label="Client"
          value={client}
          onChange={(e) => {
            clientFilter(e.target.value);
            sessionFilter("");
          }}
        >
          <option value="">All clients</option>
          {Array.from(
            new Set(home.sessions.map((s) => s.client ?? "generic")),
          ).map((c) => (
            <option value={c} key={c}>
              {clientName(c)}
            </option>
          ))}
        </Choice>
        <input
          aria-label="From"
          type="date"
          value={from}
          onChange={(e) => {
            drill(undefined);
            since(e.target.value);
          }}
        />
        <input
          aria-label="Through"
          type="date"
          value={to}
          onChange={(e) => {
            drill(undefined);
            until(e.target.value);
          }}
        />
      </div>
      {end <= start ? (
        <p>Choose an end date after the start.</p>
      ) : (
        <Status query={q} />
      )}
      {d &&
        (!d.sessions && !d.series.length && !d.tools.length ? (
          <Empty title="No recordings in this range" />
        ) : (
          <>
            <div className="panel">
              <div className="pad">
                <div className="bar mb-4">
                  <div className="grow">
                    <h2 className="mb-0">
                      {total(metric).toLocaleString()}{" "}
                      {metrics[metric].toLowerCase()}
                    </h2>
                    <p>
                      {d.sessions} sessions · {duration(d.duration)} recorded
                    </p>
                  </div>
                  <Choice
                    aria-label="Chart metric"
                    value={metric}
                    onChange={(e) => metricFilter(Number(e.target.value))}
                  >
                    {metrics.map((m, i) => (
                      <option key={m} value={i}>
                        {m}
                      </option>
                    ))}
                  </Choice>
                </div>
                <div
                  role="img"
                  aria-label={metrics[metric] + " by time interval"}
                >
                  <ResponsiveContainer height={190} width="100%">
                    <ComposedChart
                      data={data}
                      onClick={(e) => {
                        if (e.activeLabel != null) drill(Number(e.activeLabel));
                      }}
                    >
                      <defs>
                        <linearGradient
                          id="activityFill"
                          x1="0"
                          y1="0"
                          x2="0"
                          y2="1"
                        >
                          <stop
                            offset="0%"
                            stopColor="var(--orange)"
                            stopOpacity={0.2}
                          />
                          <stop
                            offset="100%"
                            stopColor="var(--orange)"
                            stopOpacity={0.01}
                          />
                        </linearGradient>
                      </defs>
                      <CartesianGrid
                        vertical={false}
                        stroke="var(--line)"
                        strokeDasharray="3 3"
                      />
                      <XAxis
                        dataKey="at"
                        tickFormatter={(n) =>
                          new Date(n).toLocaleString(
                            undefined,
                            step < 3600000
                              ? { hour: "numeric", minute: "2-digit" }
                              : step < day
                                ? { hour: "numeric" }
                                : { month: "short", day: "numeric" },
                          )
                        }
                        tickLine={false}
                        tick={{ fontSize: 11, fill: "var(--muted)", fontFamily: "var(--sans)" }}
                        axisLine={false}
                        minTickGap={24}
                      />
                      <YAxis
                        allowDecimals={false}
                        width={38}
                        axisLine={false}
                        tickLine={false}
                        tick={{ fontSize: 11, fill: "var(--muted)", fontFamily: "var(--sans)" }}
                      />
                      <Tooltip
                        labelFormatter={(x) =>
                          date(Number(x)) +
                          " – " +
                          date(Math.min(end, Number(x) + step))
                        }
                        cursor={{ fill: "var(--hover)" }}
                        contentStyle={{
                          background: "var(--surface)",
                          border: "1px solid var(--line)",
                          borderRadius: 7,
                          fontFamily: "var(--sans)",
                          fontSize: 12,
                          color: "var(--text)",
                        }}
                        labelStyle={{
                          color: "var(--muted)",
                          fontSize: 11.5,
                          marginBottom: 4,
                        }}
                        itemStyle={{
                          color: "var(--text)",
                          fontSize: 12,
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="count"
                        name={metrics[metric]}
                        isAnimationActive={false}
                        strokeWidth={2}
                        stroke="var(--orange)"
                        fill="url(#activityFill)"
                      />
                      {metric === 0 && (
                        <Bar
                          dataKey="changes"
                          name="File changes"
                          fill="var(--muted)"
                          fillOpacity={0.55}
                          radius={[3, 3, 0, 0]}
                          isAnimationActive={false}
                          maxBarSize={24}
                        />
                      )}
                      {metric === 0 && (
                        <Line
                          type="linear"
                          dataKey="mcp"
                          name="MCP calls"
                          stroke="var(--text)"
                          strokeOpacity={0.75}
                          strokeWidth={1.5}
                          strokeDasharray="3 3"
                          dot={false}
                          isAnimationActive={false}
                        />
                      )}
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </div>
              <div className="bar px-5 pb-4 muted wrap">
                <i className="dot primary" />
                {metrics[metric]}
                {metric === 0 && (
                  <>
                    <i className="dot file" />
                    File changes
                    <i className="dot" style={{ background: "var(--text)" }} />
                    MCP calls
                  </>
                )}
                <small className="ml-auto">Select an interval to inspect</small>
              </div>
              <div className="metrics">
                {metrics.slice(1, 5).map((m, i) => (
                  <button key={m} onClick={() => metricFilter(i + 1)}>
                    <span>{m}</span>
                    <b>{total(i + 1)}</b>
                  </button>
                ))}
              </div>
            </div>
            {first !== undefined && (
              <div className="bar wrap my-4">
                <strong>
                  {date(first)} – {date(Math.min(first + step, end))}
                </strong>
                <span className="grow">
                  {bins.get(Math.floor((first - start) / step))?.[metric] ?? 0}{" "}
                  {metrics[metric].toLowerCase()}
                </span>
                {sid ? (
                  <Button onClick={() => go()}>Inspect interval</Button>
                ) : (
                  <small>Choose a session to inspect</small>
                )}
                <Button onClick={() => drill(undefined)}>Clear interval</Button>
              </div>
            )}
            <Insights d={d} total={total} setMetric={metricFilter} />
            <div className="columns">
              {[
                ["frequent", "Frequently modified"],
                ["agents", "Agent reports"],
              ].map(([key, title]) => (
                <section key={key}>
                  <h2 style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 10 }}>
                    {title}
                  </h2>
                  <div className="panel">
                    {d.breakdown[key].length ? (
                      d.breakdown[key].slice(0, 5).map(([k, v]) => (
                        <button
                          className="row"
                          key={k}
                          disabled={!sid}
                          onClick={() => go(k)}
                        >
                          {key === "agents" ? (
                            <>
                              <AgentIcon client={k} />
                              <span className="grow truncate text-left" style={{ fontWeight: 500 }}>
                                {clientName(k)}
                              </span>
                            </>
                          ) : (
                            <>
                              <FileCode2 style={{ width: 14, height: 14, color: "var(--muted)", flexShrink: 0 }} />
                              <code className="grow truncate text-left">{k}</code>
                            </>
                          )}
                          <strong className="tabular-nums">{v}</strong>
                        </button>
                      ))
                    ) : (
                      <p className="pad muted">
                        {key === "agents"
                          ? "No client reports observed."
                          : "No recorded modifications."}
                      </p>
                    )}
                  </div>
                </section>
              ))}
            </div>
            <h2 className="sectionBlockTitle">Session comparison · Latest 50</h2>
            <div className="panel comparisons">
              <div className="compare tableHead">
                <span>Session</span>
                <span>Agent</span>
                <span style={{ textAlign: "right" }}>Events</span>
                <span style={{ textAlign: "right" }}>Changes</span>
                <span style={{ textAlign: "right" }}>Findings</span>
                <span style={{ textAlign: "right" }}>Passed</span>
              </div>
              {d.comparison.map(([id, n, files, warnings, passed]) => {
                const s = home.sessions.find((s) => s.id === id);
                return (
                  s && (
                    <button
                      key={id}
                      onClick={() =>
                        select(
                          s,
                          "/flight?from=" +
                            (first ?? start) +
                            "&through=" +
                            ((first ? Math.min(end, first + step) : end) - 1),
                        )
                      }
                      className="compare"
                    >
                      <div className="min-w-0">
                        <strong
                          className="block truncate"
                          title={sessionName(home, s)}
                        >
                          {sessionName(home, s)}
                        </strong>
                        <p className="tabular-nums">
                          {date(s.started_ms)} · {id.slice(0, 6)}
                        </p>
                      </div>
                      <span className="bar" style={{ gap: 6 }}>
                        <AgentIcon client={s.client} />
                        <span className="truncate">{clientName(s.client)}</span>
                      </span>
                      <span className="tabular-nums" style={{ textAlign: "right" }}>{n}</span>
                      <span className="tabular-nums" style={{ textAlign: "right" }}>{files}</span>
                      <span className="tabular-nums" style={{ textAlign: "right" }}>{warnings}</span>
                      <span className="tabular-nums" style={{ textAlign: "right" }}>{passed}</span>
                    </button>
                  )
                );
              })}
            </div>
            {(() => {
              const servers = Array.from(new Set(d.tools.map((t) => t.server))).sort();
              const q = tool.trim().toLowerCase();
              const filteredTools = d.tools.filter(
                (t) =>
                  (!server || t.server === server) &&
                  (!q ||
                    t.tool.toLowerCase().includes(q) ||
                    t.server.toLowerCase().includes(q)),
              );
              const totalCalls = filteredTools.reduce((n, x) => n + x.calls, 0);
              return (
                <>
                  <h2 className="sectionBlockTitle">
                    <span>MCP traffic</span>
                    <small className="muted tabular-nums" style={{ fontWeight: 400 }}>
                      · {totalCalls.toLocaleString()} {totalCalls === 1 ? "call" : "calls"}
                    </small>
                  </h2>
                  <div className="bar wrap" style={{ gap: 8, marginBottom: 10 }}>
                    <input
                      type="search"
                      className="grow"
                      style={{ minWidth: 220 }}
                      aria-label="Search MCP tools"
                      placeholder="Search tools or servers…"
                      value={tool}
                      onChange={(e) => toolFilter(e.target.value)}
                    />
                    {servers.length > 0 && (
                      <Choice
                        aria-label="Filter by server"
                        value={server}
                        onChange={(e) => serverFilter(e.target.value)}
                      >
                        <option value="">All servers</option>
                        {servers.map((sv) => (
                          <option key={sv} value={sv}>
                            {sv}
                          </option>
                        ))}
                      </Choice>
                    )}
                    {(server || tool) && (
                      <Button
                        className="sm"
                        variant="ghost"
                        onClick={() => {
                          serverFilter("");
                          toolFilter("");
                        }}
                      >
                        <X />
                        Clear
                      </Button>
                    )}
                  </div>
                  <Tools data={filteredTools} />
                </>
              );
            })()}
          </>
        ))}
    </>
  );
}
function Insights({
  d,
  total,
  setMetric,
}: {
  d: Report;
  total: (i: number) => number;
  setMetric: (i: number) => void;
}) {
  const hours = new Map(d.breakdown.hours);
  const ins = d.insights;
  const peak = Math.max(1, ins?.peak_hour_events ?? 1);
  const cards: [string, string | number, number][] = [
    ["Snapshots & hashes", ins?.total_checkpoints ?? total(5), 5],
    ["Restored files", ins?.total_restored ?? total(6), 6],
    ["Checks passed", ins?.checks_pass_rate ?? "—", 3],
    ["Checks failed", ins?.checks_fail_rate ?? "—", 4],
    ["MCP error rate", ins?.mcp_error_rate ?? "—", 7],
  ];
  const panels: { key: "changes" | "types"; title: string; items: BreakdownItem[] }[] = [
    {
      key: "changes",
      title: "Change breakdown",
      items: ins?.change_breakdown ?? [],
    },
    {
      key: "types",
      title: "Top file types",
      items: ins?.top_file_types ?? [],
    },
  ];
  return (
    <>
      <div className="insightGrid">
        {cards.map(([k, v, i]) => (
          <button key={k} onClick={() => setMetric(Number(i))}>
            <small>{k}</small>
            <strong>{v}</strong>
          </button>
        ))}
      </div>
      <div className="analysisGrid">
        <section className="analyticsPanel">
          <h2>Activity by local hour</h2>
          <div className="heat">
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((day, i) => (
              <div key={day}>
                <small>{day}</small>
                {Array.from({ length: 24 }, (_, h) => {
                  const n =
                    hours.get(
                      ((i + 1) % 7) + "-" + String(h).padStart(2, "0"),
                    ) ?? 0;
                  const label = day + " " + h + ":00 · " + n + " events";
                  return (
                    <Tip key={h} label={label}>
                      <span
                        tabIndex={n ? 0 : -1}
                        aria-label={label}
                        style={{
                          background: n
                            ? "color-mix(in srgb,var(--orange) " +
                              (22 + 72 * Math.sqrt(n / peak)) +
                              "%,var(--soft))"
                            : "var(--soft)",
                        }}
                      />
                    </Tip>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="bar justify-between mt-2">
            <small>00:00</small>
            <small>06:00</small>
            <small>12:00</small>
            <small>18:00</small>
            <small>23:00</small>
          </div>
          <p>
            {ins?.active_hour_buckets ?? hours.size} active weekday / hour combinations · Peak{" "}
            {ins?.peak_hour_events ?? 0} events
          </p>
        </section>
        {panels.map(({ key, title, items }) => (
          <section className="analyticsPanel" key={key}>
            <h2>{title}</h2>
            {!items.length && <p className="muted">No file activity</p>}
            {items.map((item) => (
              <div className="distribution" key={item.key}>
                <span
                  className={"truncate" + (key === "types" ? " mono" : "")}
                  style={{ fontWeight: key === "changes" ? 500 : 400 }}
                >
                  {item.label}
                </span>
                <span className="meter">
                  <i
                    style={{
                      width: item.pct + "%",
                      background: item.color,
                    }}
                  />
                </span>
                <b>{item.count}</b>
              </div>
            ))}
          </section>
        ))}
      </div>
    </>
  );
}
