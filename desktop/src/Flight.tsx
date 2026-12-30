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
  SlidersHorizontal,
  X,
  Columns3,
  ArrowUpDown,
} from "lucide-react";
import {
  AgentIcon,
  CopyButton,
  Pagination,
  Refresh,
  StatusIndicator,
  clientName,
} from "./ui";
import { useState, useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { ContextMenu as Context, Popover } from "radix-ui";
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
  if (source === "filesystem") return "Filesystem";
  if (source === "mcp_gateway") return "MCP gateway";
  if (source === "verification") return "Verification";
  if (source === "guardian") return "Guardian";
  if (source === "recorder") return "Recorder";
  return source.replaceAll("_", " ");
}

function sourceTooltip(source: string) {
  if (source === "filesystem")
    return "Observed on disk. Writer identity is unavailable — not attributed to the selected agent.";
  if (source.endsWith("_reported"))
    return "Reported by client integration. Writer identity is self-reported.";
  if (source === "mcp_gateway")
    return "Observed directly on the routed MCP transport.";
  return attribution(source);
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
type FilterState = {
  categories: string[];
  sources: string[];
  statuses: string[];
  severities: string[];
  path: string;
  failures_only: boolean;
  has_snapshot: boolean;
};

const emptyFilters: FilterState = {
  categories: [],
  sources: [],
  statuses: [],
  severities: [],
  path: "",
  failures_only: false,
  has_snapshot: false,
};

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

const categoryOptions = [
  ["file", "Files"],
  ["checkpoint", "Checkpoints"],
  ["verification", "Checks"],
  ["guardian", "Guardian"],
  ["mcp", "MCP"],
  ["agent", "Agents"],
  ["git", "Git"],
  ["recovery", "Recovery"],
] as const;

const statusOptions = ["passed", "failed", "ok", "timeout", "denied", "stopped"] as const;
const severityOptions = ["high", "error", "warning", "info"] as const;
const sourceOptions = [
  ["filesystem", "Filesystem"],
  ["verification", "Verification"],
  ["guardian", "Guardian"],
  ["mcp_gateway", "MCP gateway"],
  ["recorder", "Recorder"],
  ["claude_reported", "Claude Code"],
  ["codex_reported", "Codex"],
  ["cursor_reported", "Cursor"],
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

function eventResult(
  e: EventRow,
): { label: string; tone: "good" | "bad" | "amber" | "neutral" | "na"; icon: boolean } | null {
  const m = e.metadata ?? {};
  if (typeof m.status === "string") {
    const s = m.status;
    if (s === "passed" || s === "ok")
      return { label: s === "passed" ? "Passed" : "OK", tone: "good", icon: true };
    if (/fail|error|timeout|denied/.test(s)) {
      const label = s.replaceAll("_", " ");
      return { label: label[0].toUpperCase() + label.slice(1), tone: "bad", icon: true };
    }
    if (s === "stopped") return { label: "Stopped", tone: "neutral", icon: false };
    return { label: s[0].toUpperCase() + s.slice(1), tone: "neutral", icon: false };
  }
  if (typeof m.severity === "string") {
    const sev = m.severity;
    if (sev === "error") return { label: "Error", tone: "bad", icon: true };
    if (sev === "high" || sev === "warning")
      return {
        label: sev === "high" ? "High warning" : "Warning",
        tone: "amber",
        icon: true,
      };
    return { label: "Info", tone: "neutral", icon: false };
  }
  if (e.kind === "checkpoint.created")
    return {
      label: m.snapshot ? "Snapshot" : "Hashes only",
      tone: m.snapshot ? "good" : "neutral",
      icon: false,
    };
  if (e.kind === "session.started")
    return { label: "Recorded", tone: "neutral", icon: false };
  if (e.kind === "session.ended")
    return { label: "Stopped", tone: "neutral", icon: false };
  return null;
}

function toggleItem(list: string[], val: string) {
  return list.includes(val) ? list.filter((x) => x !== val) : [...list, val];
}

export default function Flight({ session }: PageProps) {
  const s = session!,
    sid = s.id;
  const [params] = useSearchParams();
  const initialCat = params.get("category") ?? "";
  const [range, windowFilter] = useState(
    params.has("from")
      ? [Number(params.get("from")), Number(params.get("through"))]
      : undefined,
  );
  const [text, searchText] = useState(params.get("search") ?? ""),
    [search, find] = useState(text);
  const [applied, setApplied] = useState<FilterState>(() => ({
    ...emptyFilters,
    ...(initialCat && categoryOptions.some(([k]) => k === initialCat)
      ? { categories: [initialCat] }
      : {}),
    ...(initialCat === "failure" ? { failures_only: true } : {}),
  }));
  const [customCategory, setCustomCategory] = useState(
    initialCat &&
      initialCat !== "failure" &&
      !categoryOptions.some(([k]) => k === initialCat)
      ? initialCat
      : "",
  );
  const [draft, setDraft] = useState<FilterState>(applied);
  const [filterOpen, setFilterOpen] = useState(false);
  const [sort, setSort] = useState<"desc" | "asc">("desc");
  const [paused, pause] = useState(false);
  const [pageNum, setPageNum] = useState(1);
  const [picked, pick] = useState<EventRow>();
  const nav = useNavigate();
  const [exporting, showExport] = useState(false);
  const {
    auto,
    pageSize: limit,
    flightDensity,
    flightColumns,
    set,
  } = usePrefs();
  const [anchor, setAnchor] = useState(0);

  const offset = (pageNum - 1) * limit;
  const args = {
    sid,
    before: 0,
    range,
    search,
    category: customCategory,
    limit,
    anchor: pageNum > 1 || !auto ? anchor : 0,
    filters: {
      ...applied,
      offset,
      sort,
    },
  };

  const live =
    auto &&
    pageNum === 1 &&
    sort === "desc" &&
    !paused &&
    !picked &&
    !exporting &&
    s.status === "running";

  const query = useData<EventPage>("timeline", args, !paused);
  const events = query.data?.rows ?? noEvents;
  const ref = useRef<HTMLDivElement>(null);
  const rowHeight = flightDensity === "compact" ? 34 : 44;
  const rows = useVirtualizer({
    count: events.length,
    getScrollElement: () => ref.current,
    estimateSize: () => rowHeight,
    overscan: 12,
  });

  useEffect(() => {
    const t = setTimeout(() => {
      find(text);
      setPageNum(1);
    }, 200);
    return () => clearTimeout(t);
  }, [text]);

  useEffect(() => {
    if (live) return subscribe(sid);
  }, [sid, live]);

  useEffect(() => {
    pick(undefined);
  }, [search, applied, customCategory, pageNum, range, sort]);

  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
  }, [pageNum, sort, applied]);

  const activeChips: { label: string; remove: () => void }[] = [];
  if (customCategory) {
    activeChips.push({
      label: `Source: ${customCategory.replaceAll("_", " ")}`,
      remove: () => {
        setCustomCategory("");
        setPageNum(1);
      },
    });
  }
  for (const c of applied.categories) {
    activeChips.push({
      label: `Category: ${c}`,
      remove: () => {
        setApplied((prev) => ({ ...prev, categories: toggleItem(prev.categories, c) }));
        setPageNum(1);
      },
    });
  }
  for (const src of applied.sources) {
    activeChips.push({
      label: `Source: ${sourceDisplay(src)}`,
      remove: () => {
        setApplied((prev) => ({ ...prev, sources: toggleItem(prev.sources, src) }));
        setPageNum(1);
      },
    });
  }
  for (const st of applied.statuses) {
    activeChips.push({
      label: `Status: ${st}`,
      remove: () => {
        setApplied((prev) => ({ ...prev, statuses: toggleItem(prev.statuses, st) }));
        setPageNum(1);
      },
    });
  }
  for (const sev of applied.severities) {
    activeChips.push({
      label: `Severity: ${sev}`,
      remove: () => {
        setApplied((prev) => ({ ...prev, severities: toggleItem(prev.severities, sev) }));
        setPageNum(1);
      },
    });
  }
  if (applied.path.trim()) {
    activeChips.push({
      label: `Path: ${applied.path.trim()}`,
      remove: () => {
        setApplied((prev) => ({ ...prev, path: "" }));
        setPageNum(1);
      },
    });
  }
  if (applied.failures_only) {
    activeChips.push({
      label: "Failures only",
      remove: () => {
        setApplied((prev) => ({ ...prev, failures_only: false }));
        setPageNum(1);
      },
    });
  }
  if (applied.has_snapshot) {
    activeChips.push({
      label: "Has snapshot",
      remove: () => {
        setApplied((prev) => ({ ...prev, has_snapshot: false }));
        setPageNum(1);
      },
    });
  }
  if (range) {
    activeChips.push({
      label: `${time(range[0])} – ${time(range[1])}`,
      remove: () => {
        windowFilter(undefined);
        setPageNum(1);
      },
    });
  }

  const colTemplate = [
    flightColumns.time ? "96px" : "",
    flightColumns.event ? "minmax(160px, 1.1fr)" : "",
    flightColumns.resource ? "minmax(140px, 1.4fr)" : "",
    flightColumns.source ? "148px" : "",
    flightColumns.result ? "118px" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const clearAllFilters = () => {
    searchText("");
    find("");
    setApplied(emptyFilters);
    setDraft(emptyFilters);
    setCustomCategory("");
    windowFilter(undefined);
    setPageNum(1);
  };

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
                ? "Viewing recorded events"
                : date(s.started_ms) + " · " + s.status
        }
      >
        {live && <StatusIndicator tone="good" label="Live" />}
        <Refresh
          busy={query.isFetching || paused}
          run={async () => {
            setPageNum(1);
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
                  if (auto) setPageNum(1);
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

      <div className="bar wrap mb-2" style={{ gap: 8 }}>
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

        <Popover.Root
          open={filterOpen}
          onOpenChange={(open) => {
            if (open) setDraft(applied);
            setFilterOpen(open);
          }}
        >
          <Popover.Trigger asChild>
            <Button disabled={paused}>
              <SlidersHorizontal />
              Filter
              {activeChips.length > 0 && (
                <span className="tabular-nums" style={{ color: "var(--orange)", fontWeight: 600 }}>
                  {activeChips.length}
                </span>
              )}
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              className="menu filterPopover"
              align="end"
              sideOffset={6}
              collisionPadding={12}
            >
              <div className="filterPopoverHead">
                <span>Filter events</span>
                <button
                  type="button"
                  className="icon"
                  style={{ width: 24, height: 24 }}
                  aria-label="Close filters"
                  onClick={() => setFilterOpen(false)}
                >
                  <X />
                </button>
              </div>
              <div className="filterPopoverBody">
                <div>
                  <div className="filterGroupTitle">Categories</div>
                  <div className="filterOptionGrid">
                    {categoryOptions.map(([key, label]) => (
                      <button
                        type="button"
                        key={key}
                        className="filterToggleChip"
                        aria-pressed={draft.categories.includes(key)}
                        onClick={() =>
                          setDraft((d) => ({
                            ...d,
                            categories: toggleItem(d.categories, key),
                          }))
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="filterGroupTitle">Agent / Source</div>
                  <div className="filterOptionGrid">
                    {sourceOptions.map(([key, label]) => (
                      <button
                        type="button"
                        key={key}
                        className="filterToggleChip"
                        aria-pressed={draft.sources.includes(key)}
                        onClick={() =>
                          setDraft((d) => ({
                            ...d,
                            sources: toggleItem(d.sources, key),
                          }))
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="filterGroupTitle">Result / Status</div>
                <div className="filterOptionGrid">
                  {statusOptions.map((st) => (
                    <button
                      type="button"
                      key={st}
                      className="filterToggleChip"
                      aria-pressed={draft.statuses.includes(st)}
                      onClick={() =>
                        setDraft((d) => ({
                          ...d,
                          statuses: toggleItem(d.statuses, st),
                        }))
                      }
                    >
                      {st === "ok" ? "OK" : st[0].toUpperCase() + st.slice(1)}
                    </button>
                  ))}
                </div>
                </div>

                <div>
                  <div className="filterGroupTitle">Severity</div>
                  <div className="filterOptionGrid">
                    {severityOptions.map((sev) => (
                      <button
                        type="button"
                        key={sev}
                        className="filterToggleChip capitalize"
                        aria-pressed={draft.severities.includes(sev)}
                        onClick={() =>
                          setDraft((d) => ({
                            ...d,
                            severities: toggleItem(d.severities, sev),
                          }))
                        }
                      >
                        {sev}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="filterGroupTitle">File path contains</div>
                  <input
                    type="text"
                    className="w-full"
                    placeholder="e.g. src/ or config.json"
                    value={draft.path}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, path: e.target.value }))
                    }
                  />
                </div>

                <div className="bar wrap" style={{ gap: 16 }}>
                  <label className="bar" style={{ gap: 6, margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={draft.failures_only}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          failures_only: e.target.checked,
                        }))
                      }
                    />
                    Failures only
                  </label>
                  <label className="bar" style={{ gap: 6, margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={draft.has_snapshot}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          has_snapshot: e.target.checked,
                        }))
                      }
                    />
                    Snapshots available
                  </label>
                </div>
              </div>
              <div className="filterPopoverFoot">
                <Button
                  variant="ghost"
                  className="sm"
                  onClick={() => {
                    setDraft(emptyFilters);
                    setApplied(emptyFilters);
                    setCustomCategory("");
                    windowFilter(undefined);
                    setPageNum(1);
                    setFilterOpen(false);
                  }}
                >
                  Clear filters
                </Button>
                <Button
                  variant="primary"
                  className="sm"
                  onClick={() => {
                    setApplied(draft);
                    setPageNum(1);
                    setAnchor(0);
                    setFilterOpen(false);
                  }}
                >
                  Apply filters
                </Button>
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>

        <Button
          disabled={paused}
          onClick={() => {
            setSort((prev) => (prev === "desc" ? "asc" : "desc"));
            setPageNum(1);
          }}
          title="Toggle sort order"
        >
          <ArrowUpDown />
          {sort === "desc" ? "Newest first" : "Oldest first"}
        </Button>

        <Popover.Root>
          <Popover.Trigger asChild>
            <Button>
              <Columns3 />
              View
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              className="menu"
              align="end"
              sideOffset={6}
              style={{ width: 220, padding: 10 }}
            >
              <div className="filterGroupTitle">Row density</div>
              <div className="segments mb-3 w-full">
                {(["comfortable", "compact"] as const).map((d) => (
                  <button
                    key={d}
                    className="grow"
                    aria-pressed={flightDensity === d}
                    onClick={() => set({ flightDensity: d })}
                  >
                    {d[0].toUpperCase() + d.slice(1)}
                  </button>
                ))}
              </div>
              <div className="filterGroupTitle">Columns</div>
              <div style={{ display: "grid", gap: 6 }}>
                {(
                  [
                    ["time", "Time"],
                    ["event", "Event"],
                    ["resource", "File / Resource"],
                    ["source", "Agent / Source"],
                    ["result", "Result"],
                  ] as const
                ).map(([k, label]) => (
                  <label key={k} className="bar" style={{ gap: 7, margin: 0, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={flightColumns[k]}
                      disabled={k === "event"}
                      onChange={(e) =>
                        set({
                          flightColumns: {
                            ...flightColumns,
                            [k]: e.target.checked,
                          },
                        })
                      }
                    />
                    {label}
                  </label>
                ))}
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>

      {activeChips.length > 0 && (
        <div className="bar wrap mb-2" style={{ gap: 6 }}>
          {activeChips.map((chip) => (
            <span className="activeChip" key={chip.label}>
              {chip.label}
              <button
                type="button"
                aria-label={`Remove ${chip.label}`}
                onClick={chip.remove}
              >
                <X style={{ width: 11, height: 11 }} />
              </button>
            </span>
          ))}
          <button
            type="button"
            className="link"
            style={{ height: 24, padding: "0 6px", fontSize: 11.5 }}
            onClick={clearAllFilters}
          >
            Clear all
          </button>
        </div>
      )}

      <Status query={query} skeletonRows={8} />

      {!events.length && !query.isPending && !query.error ? (
        <div className="panel">
          <Empty
            title={
              search || activeChips.length > 0
                ? "No matching events"
                : "No events recorded yet"
            }
            description={
              search || activeChips.length > 0
                ? "Try adjusting your search or clearing active filters to see all recorded events."
                : "File changes, checks, checkpoints, and routed MCP calls will appear here as they are recorded."
            }
          >
            {(search || activeChips.length > 0) && (
              <Button onClick={clearAllFilters}>Clear filters</Button>
            )}
          </Empty>
        </div>
      ) : events.length > 0 ? (
        <div className="panel">
          <div
            className="eventTableHead"
            style={{ gridTemplateColumns: colTemplate }}
          >
            {flightColumns.time && <span>Time</span>}
            {flightColumns.event && <span>Event</span>}
            {flightColumns.resource && <span>File / Resource</span>}
            {flightColumns.source && <span>Agent / Source</span>}
            {flightColumns.result && (
              <span style={{ textAlign: "right" }}>Result</span>
            )}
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
                        style={{
                          position: "absolute",
                          top: start,
                          gridTemplateColumns: colTemplate,
                          height: rowHeight,
                        }}
                        className={
                          "eventTableRow " +
                          tone(e) +
                          (flightDensity === "compact" ? " compact" : "")
                        }
                        data-active={picked?.id === e.id}
                        onClick={() => pick(e)}
                      >
                        {flightColumns.time && (
                          <span className="evTime" title={date(e.at_ms)}>
                            {time(e.at_ms)}
                          </span>
                        )}
                        {flightColumns.event && (
                          <span className="bar min-w-0" style={{ gap: 8 }}>
                            <span className="evIcon">
                              <Icon />
                            </span>
                            <strong className="truncate" title={e.kind}>
                              {eventTitle(e.kind)}
                              {m.inferred === true ? " · inferred" : ""}
                            </strong>
                          </span>
                        )}
                        {flightColumns.resource && (
                          <span className="evResource truncate" title={res}>
                            {res || "—"}
                          </span>
                        )}
                        {flightColumns.source && (
                          <span
                            className="evSource"
                            title={sourceTooltip(e.source)}
                          >
                            {isAgent ? (
                              <AgentIcon client={e.source} />
                            ) : e.source === "filesystem" ? (
                              <HardDrive style={{ width: 13, height: 13, flexShrink: 0 }} />
                            ) : null}
                            <span className="truncate">
                              {sourceDisplay(e.source)}
                            </span>
                          </span>
                        )}
                        {flightColumns.result && (
                          <span className="evResult">
                            {result ? (
                              <StatusIndicator
                                tone={result.tone}
                                label={result.label}
                                icon={result.icon}
                              />
                            ) : (
                              <StatusIndicator tone="na" label="—" />
                            )}
                          </span>
                        )}
                      </button>
                    </Context.Trigger>
                    <Context.Portal>
                      <Context.Content className="menu">
                        <Context.Item
                          className="option"
                          onSelect={() => pick(e)}
                        >
                          Inspect details
                        </Context.Item>
                        <Context.Item
                          className="option"
                          onSelect={() => copy(pretty(e))}
                        >
                          Copy event JSON
                        </Context.Item>
                      </Context.Content>
                    </Context.Portal>
                  </Context.Root>
                );
              })}
            </div>
          </div>
          <Pagination
            page={pageNum}
            pageSize={limit}
            total={query.data?.total ?? 0}
            disabled={paused}
            onPage={(next) => {
              if (next > 1 && query.data?.anchor) setAnchor(query.data.anchor);
              setPageNum(next);
            }}
            onPageSize={(sz) => {
              setPageNum(1);
              set({ pageSize: sz });
            }}
          />
        </div>
      ) : null}

      {picked && (
        <Modal
          title={eventTitle(picked.kind) + " · #" + picked.id}
          close={() => pick(undefined)}
          wide
          expandable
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
  const isGuardian = e.kind.startsWith("guardian.");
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
          <div className="bar wrap" style={{ gap: 10 }}>
            <strong style={{ fontSize: 15 }}>{eventTitle(e.kind)}</strong>
            {result && (
              <StatusIndicator
                tone={result.tone}
                label={result.label}
                icon={result.icon}
              />
            )}
          </div>
          <p className="tabular-nums">
            {new Date(e.at_ms).toLocaleDateString()} · {time(e.at_ms)}
          </p>
        </div>
        <CopyButton value={pretty(e)} label="Copy JSON" />
      </div>

      <div className="attributionCard">
        <div className="min-w-0">
          <div className="bar wrap" style={{ gap: 8 }}>
            <strong>{sourceDisplay(e.source)}</strong>
            <StatusIndicator tone="neutral" label={attribution(e.source)} />
          </div>
          <p>{sourceTooltip(e.source)}</p>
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
        {isGuardian && (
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

      {/* For Guardian events, prioritize finding evidence before any diff */}
      {isGuardian && (
        <div className="panel mb-3">
          <div className="sectionHeader">
            <ShieldCheck />
            <span>Guardian finding</span>
          </div>
          <div className="pad">
            <p style={{ color: "var(--text)", fontSize: 13 }}>
              {String(
                m.explanation ??
                  m.message ??
                  m.code ??
                  "Policy condition recorded by Guardian.",
              )}
            </p>
            {typeof m.path === "string" && (
              <p className="path mt-2">Affected path: {m.path}</p>
            )}
            <p className="infoNote mt-3">
              Note: Earlier checkpoint differences on the same file do not imply
              this Guardian event caused those edits.
            </p>
          </div>
        </div>
      )}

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
                <dd className="tabular-nums">{m.duration_ms} ms</dd>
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
                <dd className="tabular-nums">{m.duration_ms} ms</dd>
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

      {e.kind.startsWith("file.") && (before || after) && (
        <div className="panel mb-3">
          <div className="sectionHeader">
            <FileCode2 />
            <span>File summary</span>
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
                <dt>Size</dt>
                <dd className="tabular-nums">
                  {before?.size != null ? bytes(before.size) : "—"} →{" "}
                  {after?.size != null ? bytes(after.size) : "deleted"}
                </dd>
              </div>
            )}
          </dl>
        </div>
      )}

      <Related
        event={e}
        sid={sid}
        inspect={inspect}
        close={close}
        collapseDiff={isGuardian}
      />

      <details className="panel mt-2">
        <summary>Advanced details</summary>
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
  collapseDiff = false,
}: {
  sid: string;
  event: EventRow;
  inspect: (e: EventRow) => void;
  close: () => void;
  collapseDiff?: boolean;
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

  const diffBlock = first ? (
    <div className="mb-3">
      <SourceView
        id={first[0]}
        path={from && a ? from : path}
        otherPath={path}
        other={a ? b?.[0] : undefined}
      />
      <p className="infoNote mt-2">
        {historyOnly && a && b
          ? `Compares two earlier checkpoints (${time(a[1])} → ${time(b[1])}). No snapshot captured after this event.`
          : a && b
            ? `Compares surrounding checkpoints (${time(a[1])} → ${time(b[1])}) and may include other edits.`
            : `Single stored snapshot captured at ${time(first[1])}.`}
      </p>
      <div className="bar wrap mt-2" style={{ gap: 8 }}>
        {[a, b].map(
          (x, i) =>
            x && (
              <Button
                className="sm"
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
                    ? "Latest prior snapshot"
                    : "Earlier prior snapshot"
                  : i
                    ? "After snapshot"
                    : "Before snapshot"}{" "}
                · {time(x[1])}
                <ArrowRight style={{ width: 12, height: 12 }} />
              </Button>
            ),
        )}
      </div>
    </div>
  ) : null;

  return (
    <>
      {path && (
        <>
          <Status query={files} />
          {first ? (
            collapseDiff ? (
              <details className="panel mb-3">
                <summary>Historical checkpoint diff for {path}</summary>
                <div className="pad">{diffBlock}</div>
              </details>
            ) : (
              diffBlock
            )
          ) : (
            files.data && (
              <p className="infoNote mb-3">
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
              <span className="grow text-left">{eventTitle(x.kind)}</span>
              <small className="tabular-nums">{date(x.at_ms)}</small>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
