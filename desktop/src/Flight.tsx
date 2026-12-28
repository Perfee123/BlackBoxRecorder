import { SourceView } from "./SourceView";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  GitBranch,
  FileMinus2,
  FilePlus2,
  FilePenLine,
  FileSymlink,
  RotateCcw,
  ArrowRight,
  Download,
  Pause,
  Play,
  FileCode2,
  ShieldCheck,
  AudioLines,
  Workflow,
  Terminal,
  Camera,
  Bot,
  HardDrive,
} from "lucide-react";
import { CopyButton, Refresh, Choice, clientName } from "./ui";
import { useState, useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { ContextMenu as Context } from "radix-ui";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Button,
  Header,
  Status,
  Json,
  Empty,
  Toggle,
  Modal,
  cache,
  call,
  copy,
  error,
  pretty,
  time,
  date,
  bytes,
  useData,
  usePrefs,
  type EventRow,
  type PageProps,
} from "./ui";
import { toast } from "sonner";

export function attribution(source: string) {
  if (source.endsWith("_reported")) return "Client reported";
  if (source === "filesystem") return "Filesystem observed";
  if (source === "mcp_gateway") return "Gateway observed";
  return [
    "checkpoint",
    "recorder",
    "session",
    "recovery",
    "git",
    "verification",
    "guardian",
  ].includes(source)
    ? "Recorder observed"
    : "Unattributed";
}

function sourceDisplay(source: string) {
  if (source.endsWith("_reported")) {
    const adapter = source.replace(/_reported$/, "");
    return clientName(adapter);
  }
  if (source === "filesystem") return "Filesystem (unknown writer)";
  if (source === "mcp_gateway") return "MCP gateway";
  return source.replaceAll("_", " ");
}

function eventTitle(kind: string) {
  const words =
    (
      {
        "session.started": "Recording started",
        "session.ended": "Recording stopped",
      } as Record<string, string>
    )[kind] ?? kind.replace(/[._]/g, " ");
  return (words.charAt(0).toUpperCase() + words.slice(1)).replace(
    /^Mcp /,
    "MCP ",
  );
}

type EventPage = { rows: EventRow[]; total: number; anchor: number };
const noEvents: EventRow[] = [];
const icons = {
  recovery: RotateCcw,
  git: GitBranch,
  file: FileCode2,
  guardian: ShieldCheck,
  mcp: Workflow,
  verification: Terminal,
  checkpoint: Camera,
  agent: Bot,
};

const filterChips = [
  ["", "All"],
  ["file", "Files"],
  ["checkpoint", "Checkpoints"],
  ["verification", "Checks"],
  ["guardian", "Guardian"],
  ["mcp", "MCP"],
  ["agent", "Agents"],
  ["failure", "Failures"],
] as const;

export function subscribe(sid: string) {
  const key = crypto.randomUUID();
  let disposed = false;
  const ready = listen<string>("timeline-changed", (e) => {
    if (e.payload === sid && !disposed)
      void cache.invalidateQueries({ queryKey: ["timeline"] });
  });
  const started = ready
    .then(() => (!disposed ? call("watch", { sid, key }) : undefined))
    .catch(error);
  return () => {
    disposed = true;
    void ready.then(
      (off) => off(),
      () => {},
    );
    void started.then(() => call("unwatch", { key })).catch(error);
  };
}

function eventResource(e: EventRow) {
  const m = e.metadata ?? {};
  if (typeof m.from === "string" && typeof m.path === "string")
    return m.from + " → " + m.path;
  if (typeof m.path === "string") return m.path;
  if (typeof m.tool === "string")
    return typeof m.server === "string" ? m.server + " / " + m.tool : m.tool;
  if (typeof m.command === "string") return m.command;
  if (typeof m.id === "string") return m.id.slice(0, 8);
  return "";
}

function eventResult(e: EventRow): { label: string; cls: string } | null {
  const m = e.metadata ?? {};
  if (typeof m.status === "string") {
    const s = m.status;
    if (s === "passed" || s === "ok") return { label: s, cls: "good" };
    if (/fail|error|timeout|denied/.test(s)) return { label: s, cls: "bad" };
    return { label: s, cls: "" };
  }
  if (typeof m.severity === "string") {
    const sev = m.severity;
    if (sev === "error") return { label: sev, cls: "bad" };
    if (sev === "high" || sev === "warning") return { label: sev, cls: "amber" };
    return { label: sev, cls: "" };
  }
  if (e.kind === "checkpoint.created")
    return {
      label: m.snapshot ? "snapshot" : "hashes",
      cls: m.snapshot ? "good" : "",
    };
  return null;
}

export default function Flight({ session }: PageProps) {
  const s = session!,
    sid = s.id;
  const [params] = useSearchParams();
  const [range, windowFilter] = useState(
    params.has("from")
      ? [Number(params.get("from")), Number(params.get("through"))]
      : undefined,
  );
  const [category, filter] = useState(params.get("category") ?? "");
  const [text, searchText] = useState(params.get("search") ?? ""),
    [search, find] = useState(text);
  const [paused, pause] = useState(false),
    [stack, page] = useState<number[]>([]);
  const [picked, pick] = useState<EventRow>();
  const nav = useNavigate();
  const [exporting, showExport] = useState(false);
  const { auto, pageSize: limit, set } = usePrefs();
  const [anchor, setAnchor] = useState(0);
  const before = stack.at(-1) ?? 0;
  const args = {
    sid,
    before,
    range,
    search,
    category,
    limit,
    anchor: before || !auto ? anchor : 0,
  };
  const live =
    auto &&
    !before &&
    !paused &&
    !picked &&
    !exporting &&
    s.status === "running";
  const query = useData<EventPage>("timeline", args, !paused);
  const events = query.data?.rows ?? noEvents;
  const ref = useRef<HTMLDivElement>(null);
  const rows = useVirtualizer({
    count: events.length,
    getScrollElement: () => ref.current,
    estimateSize: () => 44,
    overscan: 12,
  });

  useEffect(() => {
    const t = setTimeout(() => {
      find(text);
      page([]);
    }, 200);
    return () => clearTimeout(t);
  }, [text]);

  useEffect(() => {
    if (live) return subscribe(sid);
  }, [sid, live]);

  useEffect(() => {
    pick(undefined);
  }, [search, category, before, range]);

  const last = useRef(0);
  useEffect(() => {
    const el = ref.current;
    if (el && events[0]) {
      const offset = events.findIndex((e) => e.id === last.current);
      if (auto || offset < 0) el.scrollTop = 0;
      else if (offset > 0) el.scrollTop += offset * 44;
      last.current = events[0].id;
    }
  }, [events, auto]);

  const customSource =
    category && !filterChips.some(([k]) => k === category);

  return (
    <>
      <Header
        title="Flight Recorder"
        sub={
          live
            ? "Following live events"
            : paused
              ? "Display paused — recorder keeps running"
              : s.status === "running"
                ? "Viewing earlier events"
                : date(s.started_ms) + " · " + s.status
        }
      >
        {live && (
          <span className="badge good">
            <span className="sessionDot live" />
            Live
          </span>
        )}
        <Refresh
          busy={query.isFetching || paused}
          run={async () => {
            page([]);
            setAnchor(0);
            await cache.invalidateQueries({ queryKey: ["timeline"] });
          }}
        />
        {s.status === "running" && (
          <>
            <label className="bar" style={{ gap: 6, fontSize: 12 }}>
              <Toggle
                label="Follow latest"
                value={auto}
                set={(auto) => {
                  setAnchor(query.data?.anchor ?? 0);
                  if (auto) page([]);
                  set({ auto });
                }}
              />
              <span className="muted">Follow</span>
            </label>
            <Button onClick={() => pause(!paused)}>
              {paused ? <Play /> : <Pause />}
              {paused ? "Resume" : "Pause"}
            </Button>
          </>
        )}
        <Button disabled={!events.length} onClick={() => showExport(true)}>
          <Download />
          Export
        </Button>
      </Header>

      <div className="bar wrap mb-2">
        <input
          className="grow"
          style={{ minWidth: 220 }}
          disabled={paused}
          type="search"
          aria-label="Search timeline"
          placeholder="Search paths, tools, commands, metadata, or #event ID…"
          value={text}
          onChange={(e) => searchText(e.target.value)}
        />
        {customSource && (
          <Button
            className="sm"
            onClick={() => {
              page([]);
              filter("");
            }}
          >
            {category.replaceAll("_", " ")} ×
          </Button>
        )}
        {range && (
          <Button
            className="sm"
            onClick={() => {
              page([]);
              windowFilter(undefined);
            }}
          >
            {time(range[0])} – {time(range[1])} · Clear ×
          </Button>
        )}
      </div>

      <div className="filterChips" role="group" aria-label="Filter by category">
        {filterChips.map(([key, label]) => (
          <button
            key={key || "all"}
            className="filterChip"
            disabled={paused}
            aria-pressed={category === key}
            onClick={() => {
              page([]);
              filter(key);
            }}
          >
            {label}
          </button>
        ))}
        <span className="grow" />
        <small className="muted tabular-nums">
          {query.data
            ? query.data.total.toLocaleString() +
              " " +
              (query.data.total === 1 ? "event" : "events")
            : ""}
        </small>
      </div>

      <Status query={query} />

      {!events.length && !query.isPending && !query.error ? (
        <div className="panel">
          <Empty
            title={
              search || category || range
                ? "No matching events"
                : "No events recorded yet"
            }
            description={
              search || category || range
                ? "Try clearing your search or category filter to view all session events."
                : "File changes, checks, checkpoints, and routed MCP calls will appear here as they are recorded."
            }
          >
            {(search || category || range) && (
              <Button
                onClick={() => {
                  searchText("");
                  find("");
                  filter("");
                  windowFilter(undefined);
                }}
              >
                Clear filters
              </Button>
            )}
          </Empty>
        </div>
      ) : (
        <div className="panel">
          <div className="eventTableHead">
            <span>Time</span>
            <span>Event</span>
            <span>File / Resource</span>
            <span>Agent / Source</span>
            <span style={{ textAlign: "right" }}>Result</span>
          </div>
          <div
            ref={ref}
            style={{
              height: "max(280px, calc(100dvh - 332px))",
              overflow: "auto",
            }}
          >
            <div style={{ height: rows.getTotalSize(), position: "relative" }}>
              {rows.getVirtualItems().map(({ index, start }) => {
                const e = events[index],
                  m = e.metadata ?? {};
                const Icon = eventIcon(e);
                const res = eventResource(e);
                const result = eventResult(e);
                const isAgent = e.source.endsWith("_reported");
                return (
                  <Context.Root key={e.id}>
                    <Context.Trigger asChild>
                      <button
                        style={{ position: "absolute", top: start }}
                        className={"eventTableRow " + tone(e)}
                        data-active={picked?.id === e.id}
                        onClick={() => pick(e)}
                      >
                        <span className="evTime" title={date(e.at_ms)}>
                          {time(e.at_ms)}
                        </span>
                        <span className="bar min-w-0" style={{ gap: 8 }}>
                          <span className="evIcon">
                            <Icon />
                          </span>
                          <strong className="truncate" title={e.kind}>
                            {eventTitle(e.kind)}
                            {m.inferred === true ? " · inferred" : ""}
                          </strong>
                        </span>
                        <span className="evResource truncate" title={res}>
                          {res || "—"}
                        </span>
                        <span className="evSource" title={attribution(e.source)}>
                          {isAgent ? (
                            <Bot style={{ width: 13, height: 13 }} />
                          ) : e.source === "filesystem" ? (
                            <HardDrive style={{ width: 13, height: 13 }} />
                          ) : null}
                          <span className="truncate">
                            {sourceDisplay(e.source)}
                          </span>
                        </span>
                        <span className="evResult">
                          {result ? (
                            <span className={"badge " + result.cls}>
                              {result.label}
                            </span>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </span>
                      </button>
                    </Context.Trigger>
                    <Context.Portal>
                      <Context.Content className="menu">
                        <Context.Item onSelect={() => pick(e)}>
                          Inspect details
                        </Context.Item>
                        <Context.Item onSelect={() => copy(pretty(e))}>
                          Copy event JSON
                        </Context.Item>
                      </Context.Content>
                    </Context.Portal>
                  </Context.Root>
                );
              })}
            </div>
          </div>
          <div className="bar pager">
            <small className="grow ml-1 tabular-nums">
              {query.data
                ? String(stack.length * limit + 1) +
                  "–" +
                  (stack.length * limit + events.length) +
                  " of " +
                  query.data.total.toLocaleString()
                : ""}
            </small>
            <Choice
              aria-label="Events per page"
              value={limit}
              disabled={paused}
              onChange={(e) => {
                page([]);
                set({ pageSize: Number(e.target.value) });
              }}
            >
              {[25, 50, 100, 200].map((n) => (
                <option key={n} value={n}>
                  {n} / page
                </option>
              ))}
            </Choice>
            <Button
              disabled={paused || !stack.length}
              onClick={() => page(stack.slice(0, -1))}
            >
              Newer
            </Button>
            <Button
              disabled={
                paused ||
                !events.length ||
                (stack.length + 1) * limit >= (query.data?.total ?? 0)
              }
              onClick={() => {
                setAnchor(query.data!.anchor);
                page([...stack, events.at(-1)!.id]);
              }}
            >
              Older
            </Button>
          </div>
        </div>
      )}

      {picked && (
        <Modal
          title={eventTitle(picked.kind) + " · #" + picked.id}
          close={() => pick(undefined)}
          wide
        >
          <EventDetail
            detail={picked}
            sid={sid}
            inspect={(e) => pick(e)}
            nav={nav}
            close={() => pick(undefined)}
          />
        </Modal>
      )}

      {exporting && (
        <Modal
          title="Export matching events?"
          close={() => showExport(false)}
        >
          <p>
            Saves up to {limit} matching events in plaintext, including any
            captured sensitive payloads. Choose a new private file.
          </p>
          <div className="actions">
            <Button onClick={() => showExport(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                showExport(false);
                void call<number | null>("exportEvents", args).then((n) => {
                  if (n !== null) toast.success(n + " events exported");
                }, error);
              }}
            >
              Choose destination
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}

function eventIcon(e: EventRow) {
  return (
    (
      {
        "file.created": FilePlus2,
        "file.modified": FilePenLine,
        "file.deleted": FileMinus2,
        "file.renamed": FileSymlink,
      } as Record<string, typeof Bot>
    )[e.kind] ??
    icons[e.kind.split(".")[0] as keyof typeof icons] ??
    (e.source.endsWith("_reported") ? Bot : AudioLines)
  );
}

function tone(e: EventRow) {
  if (/fail|error|deleted|violation/.test(e.kind + " " + e.metadata?.status))
    return "negative";
  if (e.kind === "file.created" || e.metadata?.status === "passed")
    return "positive";
  if (e.kind.startsWith("guardian.")) return "warning";
  return "";
}

function EventDetail({
  detail: e,
  sid,
  inspect,
  nav,
  close,
}: {
  detail: EventRow;
  sid: string;
  inspect: (e: EventRow) => void;
  nav: ReturnType<typeof useNavigate>;
  close: () => void;
}) {
  const Icon = eventIcon(e),
    m = e.metadata ?? {},
    result = eventResult(e);
  const before =
    typeof m.before === "object" && m.before !== null
      ? (m.before as { size?: number; hash?: string })
      : null;
  const after =
    typeof m.after === "object" && m.after !== null
      ? (m.after as { size?: number; hash?: string })
      : null;

  return (
    <>
      <div className="eventDetailHeader">
        <div className={"evIconBox " + tone(e)}>
          <Icon />
        </div>
        <div className="grow min-w-0">
          <div className="bar wrap" style={{ gap: 8 }}>
            <strong style={{ fontSize: 15 }}>{eventTitle(e.kind)}</strong>
            {result && (
              <span className={"badge " + result.cls}>{result.label}</span>
            )}
          </div>
          <p className="tabular-nums">
            {new Date(e.at_ms).toLocaleDateString()} · {time(e.at_ms)} · Event #
            {e.id}
          </p>
        </div>
        <CopyButton value={pretty(e)} label="Copy JSON" />
      </div>

      <div className="attributionCard">
        <div className="min-w-0">
          <div className="bar wrap" style={{ gap: 6 }}>
            <strong>{attribution(e.source)}</strong>
            <span className="badge">{sourceDisplay(e.source)}</span>
          </div>
          <p>
            {e.source === "filesystem"
              ? "Observed on disk. Writer identity is unknown — not attributed to the session's selected agent."
              : e.source === "mcp_gateway"
                ? "Confirmed directly on the routed MCP transport."
                : e.source.endsWith("_reported")
                  ? "Reported by the client integration. Writer identity is unverified."
                  : "Recorded directly by BlackBox Recorder."}
          </p>
        </div>
        {e.kind.startsWith("checkpoint.") && typeof m.id === "string" && (
          <Button
            className="sm"
            onClick={() => {
              close();
              nav("/recovery?point=" + m.id);
            }}
          >
            Open checkpoint <ArrowRight />
          </Button>
        )}
        {e.kind.startsWith("guardian.") && (
          <Button
            className="sm"
            onClick={() => {
              close();
              nav("/guardian");
            }}
          >
            Review in Guardian <ArrowRight />
          </Button>
        )}
      </div>

      {/* Event-specific summary */}
      {e.kind.startsWith("verification.") && (
        <div className="panel mb-3">
          <div className="sectionHeader">
            <Terminal />
            <span>Verification check</span>
          </div>
          <dl className="facts" style={{ margin: 0, borderTop: 0, padding: "0 12px" }}>
            {typeof m.command === "string" && (
              <div>
                <dt>Command</dt>
                <dd>{m.command}</dd>
              </div>
            )}
            {m.exit_code != null && (
              <div>
                <dt>Exit code</dt>
                <dd>{String(m.exit_code)}</dd>
              </div>
            )}
            {typeof m.duration_ms === "number" && (
              <div>
                <dt>Duration</dt>
                <dd>{m.duration_ms} ms</dd>
              </div>
            )}
          </dl>
        </div>
      )}

      {e.kind.startsWith("mcp.") && (
        <div className="panel mb-3">
          <div className="sectionHeader">
            <Workflow />
            <span>MCP tool call</span>
          </div>
          <dl className="facts" style={{ margin: 0, borderTop: 0, padding: "0 12px" }}>
            {typeof m.server === "string" && (
              <div>
                <dt>Server</dt>
                <dd>{m.server}</dd>
              </div>
            )}
            {typeof m.tool === "string" && (
              <div>
                <dt>Tool</dt>
                <dd>{m.tool}</dd>
              </div>
            )}
            {typeof m.duration_ms === "number" && (
              <div>
                <dt>Latency</dt>
                <dd>{m.duration_ms} ms</dd>
              </div>
            )}
            {typeof m.client === "string" && (
              <div>
                <dt>Client</dt>
                <dd>{clientName(m.client)}</dd>
              </div>
            )}
          </dl>
        </div>
      )}

      {e.kind.startsWith("guardian.") && (
        <div className="panel mb-3">
          <div className="sectionHeader">
            <ShieldCheck />
            <span>Guardian finding</span>
          </div>
          <div className="pad">
            <p style={{ color: "var(--text)", fontSize: 13 }}>
              {String(m.explanation ?? m.code ?? "Policy rule triggered")}
            </p>
            {typeof m.path === "string" && (
              <p className="path mt-2">Affected path: {m.path}</p>
            )}
          </div>
        </div>
      )}

      {e.kind.startsWith("file.") && (before || after) && (
        <div className="panel mb-3">
          <div className="sectionHeader">
            <FileCode2 />
            <span>File metadata</span>
          </div>
          <dl className="facts" style={{ margin: 0, borderTop: 0, padding: "0 12px" }}>
            {typeof m.from === "string" && (
              <div>
                <dt>Previous path</dt>
                <dd>{m.from}</dd>
              </div>
            )}
            {typeof m.path === "string" && (
              <div>
                <dt>Path</dt>
                <dd>{m.path}</dd>
              </div>
            )}
            {(before?.size != null || after?.size != null) && (
              <div>
                <dt>Size change</dt>
                <dd>
                  {before?.size != null ? bytes(before.size) : "—"} →{" "}
                  {after?.size != null ? bytes(after.size) : "deleted"}
                </dd>
              </div>
            )}
          </dl>
        </div>
      )}

      <Related event={e} sid={sid} inspect={inspect} close={close} />

      <details className="panel mt-2">
        <summary>Technical JSON &amp; raw identifiers</summary>
        <div className="pad" style={{ paddingTop: 0 }}>
          <dl className="facts" style={{ borderTop: 0, marginTop: 4 }}>
            <div>
              <dt>Event ID</dt>
              <dd>{e.id}</dd>
            </div>
            <div>
              <dt>Session ID</dt>
              <dd>{sid}</dd>
            </div>
            {e.request_id && (
              <div>
                <dt>Request ID</dt>
                <dd>{e.request_id}</dd>
              </div>
            )}
            <div>
              <dt>Source key</dt>
              <dd>{e.source}</dd>
            </div>
          </dl>
          <Json value={e} />
        </div>
      </details>
    </>
  );
}

function Related({
  sid,
  event: e,
  inspect,
  close,
}: {
  sid: string;
  event: EventRow;
  inspect: (e: EventRow) => void;
  close: () => void;
}) {
  const path = typeof e.metadata?.path === "string" ? e.metadata.path : "";
  const search = e.request_id || path;
  const related = useData<EventPage>(
    "timeline",
    { sid, search, before: 0, category: "", limit: 8 },
    !!search,
  );
  const files = useData<[string, number][]>(
    "fileHistory",
    { sid, path, at: e.at_ms },
    !!path,
  );
  const nav = useNavigate();
  const from = typeof e.metadata?.from === "string" ? e.metadata.from : "";
  const prior = useData<[string, number][]>(
    "fileHistory",
    { sid, path: from, at: e.at_ms },
    !!from,
  );
  const before =
    (from ? prior : files).data?.filter(([, at]) => at <= e.at_ms) ?? [];
  const next = files.data?.find(([, at]) => at > e.at_ms);
  const historyOnly = !from && !next && before.length > 1;
  const a = before[historyOnly ? 1 : 0],
    b = historyOnly ? before[0] : next,
    first = a ?? b;
  const list = related.data?.rows.filter(
    (x) =>
      x.id !== e.id &&
      (e.request_id
        ? x.request_id === e.request_id
        : x.metadata?.path === path),
  );
  return (
    <>
      {path && (
        <>
          <Status query={files} />
          {first ? (
            <div className="mb-3">
              <SourceView
                id={first[0]}
                path={from && a ? from : path}
                otherPath={path}
                other={a ? b?.[0] : undefined}
              />
              <p className="mt-2" style={{ fontSize: 11.5 }}>
                {historyOnly && a && b
                  ? `Comparison interval: ${time(a[1])} → ${time(b[1])} (two earlier captures · no snapshot after this event)`
                  : a && b
                    ? `Comparison interval: ${time(a[1])} → ${time(b[1])} (stored checkpoints · may include other edits)`
                    : `Single stored snapshot captured at ${time(first[1])}`}
              </p>
              <div className="bar wrap mt-1">
                {[a, b].map(
                  (x, i) =>
                    x && (
                      <button
                        className="link"
                        style={{ height: 24, padding: "0 4px", fontSize: 11.5 }}
                        key={x[0]}
                        onClick={() => {
                          close();
                          nav(
                            "/recovery?point=" +
                              x[0] +
                              "&path=" +
                              encodeURIComponent(from && !i ? from : path),
                          );
                        }}
                      >
                        {historyOnly
                          ? i
                            ? "Latest prior"
                            : "Earlier prior"
                          : i
                            ? "After"
                            : "Before"}{" "}
                        · {time(x[1])}
                        <ArrowRight style={{ width: 12, height: 12 }} />
                      </button>
                    ),
                )}
              </div>
            </div>
          ) : (
            files.data && (
              <p className="muted mb-3">
                No stored content snapshots available for this path.
              </p>
            )
          )}
        </>
      )}
      {from && <Status query={prior} />}
      {search && <Status query={related} />}
      {!!list?.length && (
        <div className="panel mb-3">
          <div className="sectionHeader">
            <AudioLines />
            <span>
              Related events by {e.request_id ? "request ID" : "path"}
            </span>
          </div>
          {list.slice(0, 6).map((x) => (
            <button key={x.id} className="row" onClick={() => inspect(x)}>
              <code className="muted">#{x.id}</code>
              <span className="grow">{eventTitle(x.kind)}</span>
              <small>{date(x.at_ms)}</small>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
