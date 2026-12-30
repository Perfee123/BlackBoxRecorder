import { useState, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import {
  ShieldCheck,
  ShieldAlert,
  FileCode2,
  ListChecks,
  Camera,
  Download,
  FilePenLine,
  FolderPlus,
  FilePlus,
  ScrollText,
  ChevronDown,
  ChevronRight,
  Bot,
  Workflow,
  RotateCcw,
  Check,
  Eye,
  ArrowRight,
  Terminal,
} from "lucide-react";
import {
  CopyButton,
  Choice,
  Refresh,
  StatusIndicator,
  Toggle,
  Button,
  Header,
  Status,
  Json,
  Empty,
  Modal,
  Row,
  call,
  cache,
  error,
  pretty,
  date,
  duration,
  clientName,
  useData,
  usePrefs,
  type FindingState,
  type PageProps,
} from "./ui";
import { sessionName } from "./Switchers";
import { projectName } from "./Projects";
import { toast } from "sonner";

type Rules = {
  version: number;
  blocked_tools: string[];
  block_destructive: boolean;
  cooldown_seconds: number;
  loop_severity: string;
  max_files: number | null;
  allow_dependencies: boolean;
  allow_create: boolean;
  allow_delete: boolean;
  forbidden_git: string[];
  allow_git_ref_change: boolean;
  repeats: number;
  tool_limit: number;
  window_seconds: number;
  mode: string;
  response: string;
  protected: string[];
  restricted: string[];
  allowed: string[];
  required: string[][];
};

type Finding = {
  finding?: { violation?: Finding };
  event?: number;
  evidence?: { event?: number; path?: string; command?: string; output?: string };
  events?: number[];
  failing_event?: number;
  kind?: string;
  code?: string;
  severity?: string;
  explanation?: string;
  at_ms?: number;
};

type VerificationRec = {
  id: string;
  command: string[] | string;
  cwd: string;
  status: string;
  started_ms: number;
  ended_ms: number | null;
  duration_ms: number | null;
  exit_code: number | null;
  output?: { text?: string; truncated?: boolean } | null;
};

type Report = Record<string, Finding[]> & {
  duration_ms: number;
  as_of_ms: number;
  distinct_paths: number;
  status: string;
  newly_recorded: number;
  through_event: number;
};

function findingTitle(key: string) {
  const names: Record<string, string> = {
    "verification.finished": "Verification failed",
    "mcp.tool.failed": "MCP tool failed",
    error_after_change: "Error after a file change",
    protected: "Protected path modified",
    deletion: "File deletion detected",
    restricted: "Restricted path modified",
    outside_allowed: "Change outside allowed paths",
  };
  return (
    names[key] ??
    (key ? key[0].toUpperCase() + key.slice(1).replace(/[._]/g, " ") : "Finding")
  );
}

function findingGuidance(group: string, key: string) {
  if (key === "verification.finished")
    return {
      why: "A recorded verification check exited with a failure, timeout, or spawn error.",
      next: "Inspect the command output below and compare file changes before re-running the check.",
    };
  if (key === "error_after_change")
    return {
      why: "A failure followed recent file modifications inside this session.",
      next: "Compare the related edits and re-run the same verification command to confirm the cause.",
    };
  if (key === "protected" || key === "restricted")
    return {
      why: "A file listed under your development contract was changed.",
      next: "Verify the change was intentional or restore from the latest content checkpoint.",
    };
  if (group === "possible_loops")
    return {
      why: "Repeated modifications or tool calls exceeded the configured loop threshold.",
      next: "Review the timeline around this sequence to confirm progress wasn't stalled.",
    };
  if (group === "prior_violations")
    return {
      why: "A violation recorded under an earlier rule evaluation in this session.",
      next: "Review the historical event evidence. Acknowledging does not erase the record.",
    };
  return {
    why: "Guardian recorded a notable policy or safety condition during this session.",
    next: "Inspect the supporting timeline event and related checkpoint snapshots.",
  };
}

function findingKey(sid: string, group: string, item: Finding, idx: number) {
  const ev =
    item.event ?? item.evidence?.event ?? item.failing_event ?? item.events?.[0] ?? idx;
  return `${sid}:${group}:${item.code ?? item.kind ?? "x"}:${ev}`;
}

function severityTone(sev: string | undefined, group: string): "bad" | "amber" | "neutral" {
  if (sev === "error" || group === "errors") return "bad";
  if (sev === "high" || sev === "warning" || group === "violations") return "amber";
  return "neutral";
}

function groupLabel(group: string) {
  return (
    {
      violations: "Violation",
      prior_violations: "Prior violation",
      signals: "Regression signal",
      possible_loops: "Loop signal",
      errors: "Verification error",
      decisions: "Decision",
    }[group] ?? group.replaceAll("_", " ")
  );
}

export default function Guardian({ home, session }: PageProps) {
  const sid = session!.id,
    nav = useNavigate(),
    prefs = usePrefs();
  const q = useData<{ rules: Rules; bound: boolean }>("contract", { sid });
  const verifs = useData<VerificationRec[]>("verifications", { sid });
  const [rules, change] = useState<Rules>(),
    [draft, edit] = useState<Rules>(),
    [proof, show] = useState(false),
    [issue, fail] = useState(""),
    [severity, filter] = useState(prefs.severity),
    [typeFilter, setTypeFilter] = useState(""),
    [stateFilter, setStateFilter] = useState<"" | FindingState>(""),
    [busy, working] = useState(false);
  const policy = rules ?? q.data?.rules;
  const report = useData<Report>(
    "report",
    { sid, rules: policy, persist: false },
    !!policy,
  );
  const [updated, stamp] = useState<number>();
  const [detail, inspect] = useState<{
    group: string;
    item: Finding;
    fkey: string;
  }>();

  const groups = [
    "violations",
    "signals",
    "possible_loops",
    "errors",
    "decisions",
    "prior_violations",
  ];

  const all = groups.flatMap((group) =>
    (report.data?.[group] ?? []).map((raw, i) => {
      const item = raw.finding?.violation ?? raw;
      const fkey = findingKey(sid, group, item, i);
      const state: FindingState = prefs.findingStates[fkey] ?? "active";
      return { group, item, fkey, state };
    }),
  );

  const rows = all.filter(
    ({ item, group, state }) =>
      (!severity || severity === (item.severity ?? "unrated")) &&
      (!typeFilter || typeFilter === group) &&
      (!stateFilter || stateFilter === state),
  );

  const setFindingState = (fkey: string, next: FindingState) => {
    prefs.set({
      findingStates: { ...prefs.findingStates, [fkey]: next },
    });
    toast.success(
      next === "active"
        ? "Marked active"
        : next === "acknowledged"
          ? "Finding acknowledged (evidence preserved)"
          : "Marked reviewed (evidence preserved)",
    );
  };

  async function save(bind: boolean, raw: string) {
    working(true);
    try {
      const value = await call<Rules>("validateRules", {
        rules: JSON.parse(raw),
      });
      if (bind) {
        await call("bind", { sid, rules: value });
        toast.success("Session rules updated");
        void cache.invalidateQueries({ queryKey: ["contract"] });
      } else {
        const v = await call<Report>("report", {
          sid,
          rules: value,
          persist: true,
        });
        toast.success(v.newly_recorded + " new findings recorded");
      }
      change(bind ? undefined : value);
      edit(undefined);
      void cache.invalidateQueries({
        predicate: (q) =>
          ["summary", "report", "timeline"].includes(String(q.queryKey[0])),
      });
    } catch (e) {
      fail(String(e));
    } finally {
      working(false);
    }
  }

  const detailEventId =
    detail?.item.event ??
    detail?.item.evidence?.event ??
    detail?.item.events?.[0] ??
    detail?.item.failing_event;

  const matchedVerif = useMemo(() => {
    if (!detail || !verifs.data?.length) return undefined;
    const isVerif =
      detail.group === "errors" ||
      detail.item.code === "verification.finished" ||
      detail.item.kind === "verification.finished";
    if (!isVerif) return undefined;
    return (
      verifs.data.find((v) => v.status !== "passed") ?? verifs.data[0]
    );
  }, [detail, verifs.data]);

  return (
    <>
      <Header
        title="Guardian"
        sub="Development safety center · Contract status, findings, and proof of work"
      >
        {updated && (
          <small role="status" className="tabular-nums">
            Updated {new Date(updated).toLocaleTimeString()}
          </small>
        )}
        <Refresh
          busy={q.isFetching || report.isFetching}
          run={async () => {
            await q.refetch({ throwOnError: true });
            await report.refetch({ throwOnError: true });
            void verifs.refetch();
            stamp(Date.now());
          }}
        />
        <Button disabled={!report.data} onClick={() => show(true)}>
          <ScrollText />
          Proof of work
        </Button>
        <Button
          onClick={() => {
            fail("");
            edit(policy);
          }}
          disabled={!policy}
        >
          <FilePenLine />
          Edit contract
        </Button>
      </Header>

      <Status query={q} skeletonRows={2} />

      <div className="panel mb-4">
        <Row
          label={
            q.data?.bound
              ? q.data.rules.mode === "enforce"
                ? `Active contract · Enforce mode (${q.data.rules.response})`
                : "Bound contract · Observe mode (detection only)"
              : "No active contract · Detection only"
          }
          hint="Live enforcement applies only to recognized pre-action hooks and routed MCP tools. Retrospective reports detect issues — they never block external processes."
        >
          {rules && (
            <Button onClick={() => change(undefined)}>Use session rules</Button>
          )}
          <StatusIndicator
            tone={
              q.data?.bound
                ? q.data.rules.mode === "enforce"
                  ? "good"
                  : "amber"
                : "neutral"
            }
            label={
              q.data?.bound
                ? q.data.rules.mode === "enforce"
                  ? "Enforcing"
                  : "Observing"
                : "Inactive"
            }
            icon
          />
        </Row>
        {policy && (
          <div className="row wrap" style={{ gap: 12, fontSize: 12 }}>
            <span>
              <small className="muted">Protected:</small>{" "}
              <strong>
                {policy.protected.length ? policy.protected.join(", ") : "None"}
              </strong>
            </span>
            <span>
              <small className="muted">Restricted:</small>{" "}
              <strong>
                {policy.restricted.length
                  ? policy.restricted.join(", ")
                  : "None"}
              </strong>
            </span>
            <span>
              <small className="muted">Allowed:</small>{" "}
              <strong>
                {policy.allowed.length
                  ? policy.allowed.join(", ")
                  : "Entire project"}
              </strong>
            </span>
          </div>
        )}
      </div>

      {report.data && (
        <div className="signals mb-4">
          {[
            ["Active findings", all.filter((x) => x.state === "active").length, ""],
            ["Violations", report.data.violations?.length ?? 0, "amber"],
            ["Regression signals", report.data.signals?.length ?? 0, ""],
            ["Verification errors", report.data.errors?.length ?? 0, "bad"],
          ].map(([label, n, cls]) => (
            <div key={label as string}>
              <small>{label}</small>
              <b className={"tabular-nums " + ((n as number) > 0 ? cls : "")}>
                {n}
              </b>
            </div>
          ))}
        </div>
      )}

      <div className="bar wrap mb-3" style={{ gap: 8 }}>
        <h2 className="grow mb-0">
          Findings · {rows.length}
        </h2>
        <Choice
          value={typeFilter}
          aria-label="Finding type"
          onChange={(e) => setTypeFilter(e.target.value)}
        >
          <option value="">All types</option>
          {groups.map((g) => (
            <option key={g} value={g}>
              {groupLabel(g)}
            </option>
          ))}
        </Choice>
        <Choice
          value={severity}
          aria-label="Severity"
          onChange={(e) => filter(e.target.value)}
        >
          <option value="">All severities</option>
          {["high", "error", "warning", "info", "unrated"].map((s) => (
            <option key={s} value={s}>
              {s[0].toUpperCase() + s.slice(1)}
            </option>
          ))}
        </Choice>
        <Choice
          value={stateFilter}
          aria-label="Resolution state"
          onChange={(e) => setStateFilter(e.target.value as "" | FindingState)}
        >
          <option value="">All states</option>
          <option value="active">Active</option>
          <option value="acknowledged">Acknowledged</option>
          <option value="reviewed">Reviewed</option>
        </Choice>
      </div>

      <Status query={report} skeletonRows={4} />

      {report.data && (
        <>
          <div className="panel">
            {!rows.length ? (
              <Empty
                title="No matching findings"
                description={`Evidence reviewed through event #${report.data.through_event}.`}
                icon={ShieldCheck}
              />
            ) : (
              rows.slice(0, 200).map(({ group, item, fkey, state }) => {
                const key = item.code ?? item.kind ?? group;
                const sevTone = severityTone(item.severity, group);
                const ev =
                  item.event ??
                  item.evidence?.event ??
                  item.failing_event ??
                  item.events?.[0];
                const guide = findingGuidance(group, key);
                return (
                  <button
                    className="findingRow"
                    key={fkey}
                    onClick={() => inspect({ group, item, fkey })}
                  >
                    <ShieldAlert
                      className={
                        sevTone === "bad"
                          ? "bad"
                          : sevTone === "amber"
                            ? "amber"
                            : "muted"
                      }
                      style={{ marginTop: 2 }}
                    />
                    <div className="grow min-w-0">
                      <div className="bar wrap" style={{ gap: 8 }}>
                        <strong>{findingTitle(key)}</strong>
                        {state !== "active" && (
                          <StatusIndicator
                            tone="neutral"
                            label={
                              state === "acknowledged"
                                ? "Acknowledged"
                                : "Reviewed"
                            }
                          />
                        )}
                      </div>
                      <p style={{ marginTop: 2 }}>
                        {item.explanation ?? guide.why}
                      </p>
                      <div className="findingMeta">
                        <span>{groupLabel(group)}</span>
                        {item.evidence?.path && (
                          <code className="mono">{item.evidence.path}</code>
                        )}
                        {ev != null && (
                          <span className="tabular-nums">Event #{ev}</span>
                        )}
                        {item.at_ms && (
                          <span className="tabular-nums">{date(item.at_ms)}</span>
                        )}
                      </div>
                    </div>
                    <StatusIndicator
                      tone={sevTone}
                      label={
                        item.severity
                          ? item.severity[0].toUpperCase() + item.severity.slice(1)
                          : group === "errors"
                            ? "Error"
                            : "Info"
                      }
                      icon={sevTone !== "neutral"}
                    />
                  </button>
                );
              })
            )}
          </div>
          {rows.length > 200 && (
            <p className="mt-2">
              Showing 200 findings. Open Proof of work for the full report.
            </p>
          )}
          {proof && (
            <Proof
              home={home}
              session={session!}
              report={report.data}
              verifications={verifs.data ?? []}
              close={() => show(false)}
            />
          )}
        </>
      )}

      {detail && (
        <Modal
          title="Finding evidence"
          wide
          expandable
          close={() => inspect(undefined)}
        >
          {(() => {
            const key = detail.item.code ?? detail.item.kind ?? detail.group;
            const guide = findingGuidance(detail.group, key);
            const sevTone = severityTone(detail.item.severity, detail.group);
            const currentState: FindingState =
              prefs.findingStates[detail.fkey] ?? "active";
            const cmd = matchedVerif
              ? Array.isArray(matchedVerif.command)
                ? matchedVerif.command.join(" ")
                : String(matchedVerif.command)
              : detail.item.evidence?.command;
            const errOutput =
              matchedVerif?.output?.text || detail.item.evidence?.output;

            return (
              <>
                <div className="eventDetailHeader">
                  <div
                    className={
                      "evIconBox " +
                      (sevTone === "bad"
                        ? "negative"
                        : sevTone === "amber"
                          ? "warning"
                          : "")
                    }
                  >
                    <ShieldAlert />
                  </div>
                  <div className="grow min-w-0">
                    <div className="bar wrap" style={{ gap: 8 }}>
                      <strong style={{ fontSize: 15 }}>
                        {findingTitle(key)}
                      </strong>
                      <StatusIndicator
                        tone={sevTone}
                        label={detail.item.severity ?? groupLabel(detail.group)}
                        icon
                      />
                    </div>
                    <p className="tabular-nums">
                      {groupLabel(detail.group)}
                      {detailEventId != null ? ` · Event #${detailEventId}` : ""}
                      {detail.item.evidence?.path
                        ? ` · ${detail.item.evidence.path}`
                        : ""}
                    </p>
                  </div>
                </div>

                <div className="panel mb-3 pad" style={{ display: "grid", gap: 10 }}>
                  <div>
                    <small className="eyebrow">Explanation</small>
                    <p style={{ color: "var(--text)", fontSize: 13, marginTop: 3 }}>
                      {detail.item.explanation ?? guide.why}
                    </p>
                  </div>
                  <div>
                    <small className="eyebrow">Recommended next action</small>
                    <p style={{ color: "var(--text)", fontSize: 12.5, marginTop: 3 }}>
                      {guide.next}
                    </p>
                  </div>
                </div>

                {(cmd || errOutput) && (
                  <div className="panel mb-3">
                    <div className="sectionHeader">
                      <Terminal />
                      <span>Related verification check</span>
                      {matchedVerif && (
                        <StatusIndicator
                          tone={matchedVerif.status === "passed" ? "good" : "bad"}
                          label={matchedVerif.status}
                          icon
                        />
                      )}
                    </div>
                    <div className="pad" style={{ display: "grid", gap: 8 }}>
                      {cmd && (
                        <div className="bar wrap" style={{ gap: 8 }}>
                          <code className="grow">{cmd}</code>
                          {matchedVerif?.exit_code != null && (
                            <small className="mono muted">
                              exit {matchedVerif.exit_code}
                            </small>
                          )}
                          {matchedVerif?.duration_ms != null && (
                            <small className="tabular-nums muted">
                              {matchedVerif.duration_ms} ms
                            </small>
                          )}
                        </div>
                      )}
                      {errOutput ? (
                        <pre style={{ maxHeight: 220 }}>{errOutput}</pre>
                      ) : (
                        <p className="infoNote">
                          Command output was not recorded for this event.
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {!cmd && !errOutput && (
                  <p className="infoNote mb-3">
                    No verification command output is attached to this finding.
                  </p>
                )}

                <div className="panel mb-3">
                  <Row
                    label="Review status"
                    hint="Acknowledging or reviewing never deletes original evidence or claims an issue was fixed."
                  >
                    <Button
                      className="sm"
                      aria-pressed={currentState === "acknowledged"}
                      onClick={() =>
                        setFindingState(
                          detail.fkey,
                          currentState === "acknowledged"
                            ? "active"
                            : "acknowledged",
                        )
                      }
                    >
                      <Check className={currentState === "acknowledged" ? "confirmed" : ""} />
                      {currentState === "acknowledged"
                        ? "Acknowledged"
                        : "Acknowledge"}
                    </Button>
                    <Button
                      className="sm"
                      aria-pressed={currentState === "reviewed"}
                      onClick={() =>
                        setFindingState(
                          detail.fkey,
                          currentState === "reviewed" ? "active" : "reviewed",
                        )
                      }
                    >
                      <Eye className={currentState === "reviewed" ? "confirmed" : ""} />
                      {currentState === "reviewed" ? "Reviewed" : "Mark reviewed"}
                    </Button>
                  </Row>
                </div>

                <details className="panel mb-3">
                  <summary>Technical evidence</summary>
                  <div className="pad" style={{ paddingTop: 0 }}>
                    <Json value={detail.item} />
                  </div>
                </details>

                <div className="actions">
                  {detail.item.evidence?.path && (
                    <Button
                      onClick={() => {
                        inspect(undefined);
                        nav(
                          "/recovery?path=" +
                            encodeURIComponent(detail.item.evidence!.path!),
                        );
                      }}
                    >
                      <Camera />
                      Check snapshots
                    </Button>
                  )}
                  {detailEventId != null && (
                    <Button
                      variant="primary"
                      onClick={() => {
                        inspect(undefined);
                        nav("/flight?search=%23" + detailEventId);
                      }}
                    >
                      Open timeline · #{detailEventId}
                      <ArrowRight />
                    </Button>
                  )}
                </div>
              </>
            );
          })()}
        </Modal>
      )}

      {draft && (
        <Editor
          initial={draft}
          sid={sid}
          busy={busy}
          live={session?.status === "running"}
          issue={issue}
          save={save}
          close={() => !busy && edit(undefined)}
        />
      )}
    </>
  );
}

function Collapsible({
  title,
  count,
  icon: Icon,
  open,
  onToggle,
  children,
}: {
  title: string;
  count?: number;
  icon: typeof FileCode2;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="reportSection">
      <button
        type="button"
        className="collapsibleHead"
        aria-expanded={open}
        onClick={onToggle}
      >
        {open ? (
          <ChevronDown style={{ width: 14, height: 14 }} />
        ) : (
          <ChevronRight style={{ width: 14, height: 14 }} />
        )}
        <Icon />
        <span className="grow">{title}</span>
        {count != null && (
          <small className="tabular-nums muted">{count}</small>
        )}
      </button>
      {open && <div className="collapsibleBody">{children}</div>}
    </div>
  );
}

function Proof({
  home,
  session,
  report: r,
  verifications,
  close,
}: {
  home: PageProps["home"];
  session: NonNullable<PageProps["session"]>;
  report: Report;
  verifications: VerificationRec[];
  close: () => void;
}) {
  const [ask, confirm] = useState(false),
    [saving, work] = useState(false);
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({
    files: true,
    verification: true,
    findings: true,
    agent: false,
    mcp: false,
    recovery: false,
    evidence: false,
    technical: false,
  });

  const allOpen = Object.values(openMap).every(Boolean);
  const setAll = (val: boolean) =>
    setOpenMap({
      files: val,
      verification: val,
      findings: val,
      agent: val,
      mcp: val,
      recovery: val,
      evidence: val,
      technical: val,
    });
  const toggle = (k: string) =>
    setOpenMap((prev) => ({ ...prev, [k]: !prev[k] }));

  // Deduplicate changed files with change counts
  const fileCounts = useMemo(() => {
    const rawFiles = (r.files ?? []) as unknown[];
    const map = new Map<string, number>();
    for (const f of rawFiles) {
      const p =
        typeof f === "string"
          ? f
          : String((f as { path?: string }).path ?? "");
      if (p) map.set(p, (map.get(p) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [r.files]);

  const checkpoints = (r.checkpoints ?? []) as {
    id?: string;
    snapshot?: boolean;
    at_ms?: number;
  }[];
  const agentEvents = (r.agent_reported ?? []) as unknown[];
  const mcpEvents = (r.mcp ?? []) as unknown[];
  const recoveryOps = (r.recovery ?? []) as unknown[];
  const violations = (r.violations ?? []) as Finding[];
  const errors = (r.errors ?? []) as Finding[];
  const signals = (r.signals ?? []) as Finding[];

  const summaryText = [
    `Proof of work · ${sessionName(home, session)}`,
    `Project: ${projectName(home, session.root)}${session.branch ? ` (${session.branch})` : ""}`,
    `Agent: ${clientName(session.client)} · Duration: ${duration(r.duration_ms)}`,
    `${fileCounts.length} unique files changed · ${verifications.length} checks · ${violations.length} violations · ${errors.length} errors · ${checkpoints.length} checkpoints`,
    `Evidence reviewed through event #${r.through_event}`,
  ].join("\n");

  return (
    <Modal xl title="Proof of work" close={close}>
      <div className="bar wrap mb-3">
        <div className="grow min-w-0">
          <div className="bar wrap" style={{ gap: 8 }}>
            <strong style={{ fontSize: 15 }}>
              {sessionName(home, session)}
            </strong>
            <StatusIndicator
              tone={session.status === "running" ? "good" : "neutral"}
              label={session.status[0].toUpperCase() + session.status.slice(1)}
            />
          </div>
          <p className="tabular-nums">
            {projectName(home, session.root)}
            {session.branch ? ` · ${session.branch}` : ""} ·{" "}
            {clientName(session.client)} · {duration(r.duration_ms)} · Session
            started {date(session.started_ms)}
          </p>
          <p style={{ fontSize: 11.5 }}>
            Report generated {date(r.as_of_ms)} · Reviewed through event #
            {r.through_event}
          </p>
        </div>
        <Button className="sm" variant="ghost" onClick={() => setAll(!allOpen)}>
          {allOpen ? "Collapse all" : "Expand all"}
        </Button>
        <CopyButton value={summaryText} label="Copy summary" />
        <Button variant="primary" onClick={() => confirm(true)}>
          <Download />
          Export report
        </Button>
      </div>

      <div className="signals mb-3">
        {[
          ["Changed files", fileCounts.length, ""],
          ["Verifications", verifications.length, ""],
          ["Findings", violations.length + errors.length, errors.length ? "bad" : violations.length ? "amber" : ""],
          ["Checkpoints", checkpoints.length, ""],
        ].map(([k, n, cls]) => (
          <div key={k as string}>
            <small>{k}</small>
            <b className={"tabular-nums " + (cls as string)}>{n}</b>
          </div>
        ))}
      </div>

      <div className="stack">
        <Collapsible
          title="Changed files"
          count={fileCounts.length}
          icon={FileCode2}
          open={openMap.files}
          onToggle={() => toggle("files")}
        >
          {fileCounts.length ? (
            fileCounts.map(([path, count]) => (
              <div className="reportRow" key={path}>
                <code className="grow truncate">{path}</code>
                <small className="tabular-nums muted">
                  {count} {count === 1 ? "change" : "changes"}
                </small>
              </div>
            ))
          ) : (
            <p className="pad muted">No file changes recorded.</p>
          )}
        </Collapsible>

        <Collapsible
          title="Verification results"
          count={verifications.length}
          icon={ListChecks}
          open={openMap.verification}
          onToggle={() => toggle("verification")}
        >
          {verifications.length ? (
            verifications.map((v) => {
              const cmd = Array.isArray(v.command)
                ? v.command.join(" ")
                : String(v.command);
              return (
                <div className="reportRow" key={v.id}>
                  <code className="grow truncate">{cmd}</code>
                  {v.exit_code != null && (
                    <small className="mono muted">exit {v.exit_code}</small>
                  )}
                  {v.duration_ms != null && (
                    <small className="tabular-nums muted">
                      {v.duration_ms} ms
                    </small>
                  )}
                  <StatusIndicator
                    tone={v.status === "passed" ? "good" : "bad"}
                    label={v.status[0].toUpperCase() + v.status.slice(1)}
                    icon
                  />
                </div>
              );
            })
          ) : (
            <p className="pad muted">
              No independent verification checks recorded.
            </p>
          )}
        </Collapsible>

        <Collapsible
          title="Guardian findings"
          count={violations.length + errors.length + signals.length}
          icon={ShieldAlert}
          open={openMap.findings}
          onToggle={() => toggle("findings")}
        >
          {violations.length || errors.length || signals.length ? (
            [...violations, ...errors, ...signals].map((item, i) => (
              <div className="reportRow" key={i}>
                <strong className="grow truncate">
                  {findingTitle(item.code ?? item.kind ?? "finding")}
                </strong>
                <StatusIndicator
                  tone={
                    item.severity === "error"
                      ? "bad"
                      : item.severity === "high" || item.severity === "warning"
                        ? "amber"
                        : "neutral"
                  }
                  label={item.severity ?? "reported"}
                  icon
                />
              </div>
            ))
          ) : (
            <p className="pad muted">
              No findings or errors detected through event #{r.through_event}.
            </p>
          )}
        </Collapsible>

        <Collapsible
          title="Agent activity"
          count={agentEvents.length}
          icon={Bot}
          open={openMap.agent}
          onToggle={() => toggle("agent")}
        >
          <p className="pad muted">
            {agentEvents.length
              ? `${agentEvents.length} client-reported events captured.`
              : "No client-reported agent events in this session."}
          </p>
        </Collapsible>

        <Collapsible
          title="MCP activity"
          count={mcpEvents.length}
          icon={Workflow}
          open={openMap.mcp}
          onToggle={() => toggle("mcp")}
        >
          <p className="pad muted">
            {mcpEvents.length
              ? `${mcpEvents.length} routed MCP gateway records.`
              : "No routed MCP gateway calls in this session."}
          </p>
        </Collapsible>

        <Collapsible
          title="Recovery operations"
          count={recoveryOps.length}
          icon={RotateCcw}
          open={openMap.recovery}
          onToggle={() => toggle("recovery")}
        >
          <p className="pad muted">
            {recoveryOps.length
              ? `${recoveryOps.length} recovery operations recorded.`
              : "No recovery operations recorded in this session."}
          </p>
        </Collapsible>

        <Collapsible
          title="Supporting evidence"
          count={checkpoints.length}
          icon={Camera}
          open={openMap.evidence}
          onToggle={() => toggle("evidence")}
        >
          <div className="reportRow">
            <span className="grow">Checkpoints captured</span>
            <strong className="tabular-nums">{checkpoints.length}</strong>
          </div>
          <div className="reportRow">
            <span className="grow">Content-enabled snapshots</span>
            <strong className="tabular-nums">
              {checkpoints.filter((c) => c.snapshot).length}
            </strong>
          </div>
        </Collapsible>

        <Collapsible
          title="Technical metadata"
          icon={Terminal}
          open={openMap.technical}
          onToggle={() => toggle("technical")}
        >
          <div className="pad">
            <Json value={r} />
          </div>
        </Collapsible>
      </div>

      {ask && (
        <Modal
          title="Export proof of work?"
          close={() => !saving && confirm(false)}
        >
          <p>
            The plaintext report may contain file paths, commands and sensitive
            evidence. Choose a private location and a new JSON file.
          </p>
          <div className="actions">
            <Button disabled={saving} onClick={() => confirm(false)}>
              Cancel
            </Button>
            <Button
              disabled={saving}
              variant="primary"
              onClick={async () => {
                work(true);
                try {
                  if (await call<boolean>("saveReport", { report: r })) {
                    toast.success("Report saved");
                    confirm(false);
                  }
                } catch (e) {
                  error(e);
                } finally {
                  work(false);
                }
              }}
            >
              Choose destination
            </Button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}

function Editor({
  initial,
  sid,
  live,
  busy,
  close,
  save,
  issue,
}: {
  initial: Rules;
  sid: string;
  live: boolean;
  busy: boolean;
  close: () => void;
  save: (bind: boolean, raw: string) => void;
  issue: string;
}) {
  const [v, set] = useState(initial),
    [raw, source] = useState<string>(),
    [tab, choose] = useState("Paths"),
    [message, fail] = useState("");
  async function switchTo(t: string) {
    fail("");
    try {
      if (raw !== undefined && t !== "Advanced") {
        set(await call<Rules>("validateRules", { rules: JSON.parse(raw) }));
        source(undefined);
      }
      if (t === "Advanced" && raw === undefined) source(pretty(v));
      choose(t);
    } catch (e) {
      fail(String(e));
    }
  }
  const list = (
    key:
      | "allowed"
      | "restricted"
      | "protected"
      | "forbidden_git"
      | "blocked_tools",
    paths = false,
  ) => {
    async function pick(folder: boolean) {
      try {
        const path = await call<string | null>("rulePath", { sid, folder });
        if (path)
          set({
            ...v,
            [key]: Array.from(new Set([...v[key].filter(Boolean), path])),
          });
        fail("");
      } catch (e) {
        fail(String(e));
      }
    }
    return (
      <div key={key} className="mt-4">
        <div className="bar mb-2">
          <strong className="capitalize grow">
            {key.replaceAll("_", " ")}
            {paths ? " paths" : ""}
          </strong>
          {paths && (
            <>
              <Button className="sm" onClick={() => pick(false)}>
                <FilePlus />
                File
              </Button>
              <Button className="sm" onClick={() => pick(true)}>
                <FolderPlus />
                Folder
              </Button>
            </>
          )}
        </div>
        <textarea
          aria-label={key}
          style={{ height: 70 }}
          placeholder={
            paths ? "One relative path per line" : "One name per line"
          }
          value={v[key].join("\n")}
          onChange={(e) =>
            set({
              ...v,
              [key]: e.target.value ? e.target.value.split("\n") : [],
            })
          }
        />
      </div>
    );
  };
  const dropdown = (
    key: "mode" | "response" | "loop_severity",
    values: string[],
  ) => (
    <label className="grow capitalize">
      {key.replaceAll("_", " ")}
      <Choice
        value={v[key]}
        onChange={(e) => set({ ...v, [key]: e.target.value })}
      >
        {values.map((x) => (
          <option key={x} value={x}>
            {x.replaceAll("_", " ")}
          </option>
        ))}
      </Choice>
    </label>
  );
  return (
    <Modal wide expandable title="Development contract" close={close}>
      <div className="infoNote mb-3">
        <ShieldCheck />
        <span>
          <strong>Detection-only</strong> rules record retrospective findings.{" "}
          <strong>Enforcement</strong> applies only to supported pre-action
          hooks and routed MCP tools.
        </span>
      </div>
      <div className="segments mb-4">
        {["Paths", "Operations", "Verification", "Limits", "Advanced"].map(
          (t) => (
            <button
              key={t}
              aria-pressed={tab === t}
              onClick={() => switchTo(t)}
            >
              {t}
            </button>
          ),
        )}
      </div>
      <div className="editor">
        {tab === "Paths" && (
          <>
            <p>
              Use forward slashes between path segments. Leave allowed paths
              empty to allow the entire project.
            </p>
            {list("allowed", true)}
            {list("protected", true)}
            {list("restricted", true)}
          </>
        )}
        {tab === "Operations" && (
          <>
            <div className="bar">
              {dropdown("mode", ["observe", "enforce"])}
              {dropdown("response", [
                "allow",
                "warn",
                "require_approval",
                "deny",
              ])}
            </div>
            {(
              [
                ["allow_create", "Allow file creation"],
                ["allow_delete", "Allow file deletion"],
                ["allow_dependencies", "Allow dependency changes"],
                ["allow_git_ref_change", "Allow Git ref changes"],
                ["block_destructive", "Block destructive MCP actions"],
              ] as const
            ).map(([k, label]) => (
              <Row key={k} label={label}>
                <Toggle
                  label={label}
                  value={v[k]}
                  set={(x) => set({ ...v, [k]: x })}
                />
              </Row>
            ))}
            {list("forbidden_git")}
            {list("blocked_tools")}
          </>
        )}
        {tab === "Limits" && (
          <>
            {dropdown("loop_severity", ["info", "warning", "high"])}
            {(
              [
                ["max_files", "Max modified files", "Leave blank for no cap"],
                ["repeats", "Repeated file modifications", "Stuck-loop signal threshold"],
                ["tool_limit", "Repeated tool calls", "MCP loop detection limit"],
                ["window_seconds", "Window (seconds)", "Rolling detection interval"],
                ["cooldown_seconds", "Cooldown (seconds)", "Wait between repeated alerts"],
              ] as const
            ).map(([k, label, hint]) => (
              <Row key={k} label={label} hint={hint}>
                <input
                  aria-label={k}
                  type="number"
                  min={0}
                  placeholder="No cap"
                  value={v[k] ?? ""}
                  onChange={(e) =>
                    set({
                      ...v,
                      [k]:
                        e.target.value === "" && k === "max_files"
                          ? null
                          : Number(e.target.value),
                    })
                  }
                />
              </Row>
            ))}
          </>
        )}
        {tab === "Verification" && (
          <>
            <p>
              Match recorded checks by exact arguments (one argument per line,
              starting with the program). Checks are never executed automatically.
            </p>
            {v.required.map((argv, i) => (
              <div key={i} className="panel pad mt-3">
                <label style={{ marginTop: 0 }}>
                  Required check {i + 1}
                  <textarea
                    className="path"
                    style={{ height: 68 }}
                    value={argv.join("\n")}
                    onChange={(e) =>
                      set({
                        ...v,
                        required: v.required.map((a, j) =>
                          i === j ? e.target.value.split("\n") : a,
                        ),
                      })
                    }
                  />
                </label>
                <Button
                  className="sm"
                  variant="ghost"
                  onClick={() =>
                    set({
                      ...v,
                      required: v.required.filter((_, j) => j !== i),
                    })
                  }
                >
                  Remove check
                </Button>
              </div>
            ))}
            <Button
              className="mt-3"
              onClick={() => set({ ...v, required: [...v.required, [""]] })}
            >
              Add required check
            </Button>
          </>
        )}
        {tab === "Advanced" && (
          <label>
            Contract JSON
            <textarea
              className="path"
              style={{ height: "38vh" }}
              value={raw}
              onChange={(e) => source(e.target.value)}
            />
          </label>
        )}
      </div>
      {(message || issue) && (
        <p className="warn mt-3" role="alert">
          {message || issue}
        </p>
      )}
      <div className="actions">
        <Button
          onClick={() => {
            source(undefined);
            set(initial);
            choose("Paths");
            fail("");
          }}
        >
          Reset draft
        </Button>
        <Button
          disabled={busy || !live}
          onClick={() => save(true, raw ?? pretty(v))}
        >
          Bind live rules
        </Button>
        <Button
          variant="primary"
          disabled={busy}
          onClick={() => save(false, raw ?? pretty(v))}
        >
          {busy ? "Checking…" : "Evaluate & record"}
        </Button>
      </div>
    </Modal>
  );
}
