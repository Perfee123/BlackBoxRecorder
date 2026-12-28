import { CopyButton, error } from "./ui";
import {
  FileCode2,
  ListChecks,
  ShieldAlert,
  Camera,
  Download,
} from "lucide-react";
import { Choice, Refresh, usePrefs, Toggle, date, duration } from "./ui";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ShieldCheck,
  FilePenLine,
  FolderPlus,
  FilePlus,
  ScrollText,
} from "lucide-react";
import {
  Button,
  Header,
  Status,
  Json,
  Empty,
  Modal,
  Row,
  call,
  cache,
  pretty,
  useData,
  type PageProps,
} from "./ui";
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
  evidence?: { event?: number; path?: string };
  events?: number[];
  failing_event?: number;
  kind?: string;
  code?: string;
  severity?: string;
  explanation?: string;
};
type Report = Record<string, Finding[]> & {
  duration_ms: number;
  as_of_ms: number;
  distinct_paths: number;
  status: string;
  newly_recorded: number;
  through_event: number;
};
function findingName(key: string) {
  const names: Record<string, string> = {
    "verification.finished": "Verification failed",
    "mcp.tool.failed": "MCP tool failed",
    error_after_change: "Error after a file change",
    protected: "Protected path",
    deletion: "File deletion",
  };
  return (
    names[key] ?? key[0]?.toUpperCase() + key.slice(1).replace(/[._]/g, " ")
  );
}
export default function Guardian({ session }: PageProps) {
  const sid = session!.id,
    nav = useNavigate();
  const q = useData<{ rules: Rules; bound: boolean }>("contract", { sid });
  const [rules, change] = useState<Rules>(),
    [draft, edit] = useState<Rules>(),
    [proof, show] = useState(false),
    [issue, fail] = useState(""),
    [severity, filter] = useState(usePrefs.getState().severity),
    [busy, working] = useState(false);
  const policy = rules ?? q.data?.rules;
  const report = useData<Report>(
    "report",
    { sid, rules: policy, persist: false },
    !!policy,
  );
  const [updated, stamp] = useState<number>();
  const [detail, inspect] = useState<Finding>();
  const groups = [
    "violations",
    "signals",
    "possible_loops",
    "errors",
    "decisions",
    "prior_violations",
  ];
  const all = groups.flatMap((group) =>
    (report.data?.[group] ?? []).map((item) => ({
      group,
      item: item.finding?.violation ?? item,
    })),
  );
  const rows = all.filter(
    ({ item }) => !severity || severity === (item.severity ?? "unrated"),
  );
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
  const id =
    detail?.event ??
    detail?.evidence?.event ??
    detail?.events?.[0] ??
    detail?.failing_event;
  return (
    <>
      <Header title="Guardian">
        {updated && (
          <small role="status">
            Updated {new Date(updated).toLocaleTimeString()}
          </small>
        )}
        <Refresh
          busy={q.isFetching || report.isFetching}
          run={async () => {
            await q.refetch({ throwOnError: true });
            await report.refetch({ throwOnError: true });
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
      <Status query={q} />
      <div className="panel mb-4">
        <Row
          label={
            q.data?.bound
              ? q.data.rules.mode === "enforce"
                ? "Active contract · Enforce mode (" + q.data.rules.response + ")"
                : "Bound contract · Observe mode (detection only)"
              : "No active contract · Detection only"
          }
          hint="Live enforcement applies only to recognized pre-action hooks and routed MCP tools. Retrospective reports detect issues — they never block external processes."
        >
          {rules && (
            <Button onClick={() => change(undefined)}>Use session rules</Button>
          )}
          <span
            className={
              "badge " +
              (q.data?.bound
                ? q.data.rules.mode === "enforce"
                  ? "good"
                  : "amber"
                : "")
            }
          >
            <ShieldCheck style={{ width: 13, height: 13 }} />
            {q.data?.bound
              ? q.data.rules.mode === "enforce"
                ? "Enforcing"
                : "Observing"
              : "Inactive"}
          </span>
        </Row>
        {policy && (
          <div className="row wrap" style={{ gap: 10 }}>
            <small className="muted" style={{ fontWeight: 560 }}>
              Protected:
            </small>
            {policy.protected.length ? (
              policy.protected.map((x) => (
                <span className="badge amber" key={"p-" + x}>
                  {x}
                </span>
              ))
            ) : (
              <small className="muted">None</small>
            )}
            <small className="muted ml-3" style={{ fontWeight: 560 }}>
              Restricted:
            </small>
            {policy.restricted.length ? (
              policy.restricted.map((x) => (
                <span className="badge" key={"r-" + x}>
                  {x}
                </span>
              ))
            ) : (
              <small className="muted">None</small>
            )}
            <small className="muted ml-3" style={{ fontWeight: 560 }}>
              Allowed:
            </small>
            {policy.allowed.length ? (
              policy.allowed.map((x) => (
                <span className="badge good" key={"a-" + x}>
                  {x}
                </span>
              ))
            ) : (
              <small className="muted">Entire project</small>
            )}
          </div>
        )}
      </div>
      {report.data && (
        <div className="signals">
          {[
            ["Violations", "violations"],
            ["Previous findings", "prior_violations"],
            ["Signals", "signals"],
            ["Errors", "errors"],
          ].map(([label, key]) => (
            <div key={key}>
              <small>{label}</small>
              <b>{report.data?.[key]?.length ?? 0}</b>
            </div>
          ))}
        </div>
      )}
      <div className="bar mb-3">
        <h2 className="grow mb-0">Findings and signals · {rows.length}</h2>
        <Choice
          value={severity}
          aria-label="Severity"
          onChange={(e) => filter(e.target.value)}
        >
          <option value="">All severities</option>
          {["high", "error", "warning", "info", "unrated"].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </Choice>
      </div>
      <Status query={report} />
      {report.data && (
        <>
          <div className="panel">
            {!rows.length ? (
              <Empty title="No matching findings">
                <p>
                  Evidence reviewed through event #{report.data.through_event}.
                </p>
              </Empty>
            ) : (
              rows.slice(0, 200).map(({ group, item }, i) => (
                <button className="row" key={i} onClick={() => inspect(item)}>
                  <ShieldAlert
                    className={
                      item.severity === "error" || group === "errors"
                        ? "bad"
                        : item.severity === "high" ||
                            item.severity === "warning" ||
                            group === "violations"
                          ? "amber"
                          : ""
                    }
                  />
                  <div className="grow">
                    <strong>
                      {findingName(item.code ?? item.kind ?? group)}
                    </strong>
                    <p>
                      {item.explanation ??
                        item.evidence?.path ??
                        (item.event || item.failing_event || item.events?.[0]
                          ? "Inspect event #" +
                            (item.event ||
                              item.failing_event ||
                              item.events?.[0])
                          : "Inspect supporting evidence")}
                    </p>
                  </div>
                  <span
                    className={
                      "badge " +
                      (item.severity === "error" || group === "errors"
                        ? "bad"
                        : item.severity === "high" ||
                            item.severity === "warning" ||
                            group === "violations"
                          ? "amber"
                          : "")
                    }
                  >
                    {item.severity ?? group.replaceAll("_", " ")}
                  </span>
                </button>
              ))
            )}
          </div>
          {rows.length > 200 && (
            <p>Showing 200 findings. See the full report below.</p>
          )}
          {proof && <Proof report={report.data} close={() => show(false)} />}
        </>
      )}
      {detail && (
        <Modal title="Finding evidence" close={() => inspect(undefined)}>
          <p>
            Compare the related edits and repeat the same trusted check before
            assigning cause.
          </p>
          <h2>{detail.explanation ?? detail.code ?? detail.kind}</h2>
          <p>
            {detail.severity} · {detail.evidence?.path}
          </p>
          <details>
            <summary>Technical evidence</summary>
            <Json value={detail} />
          </details>
          {id && (
            <Button onClick={() => nav("/flight?search=%23" + id)}>
              Open timeline · #{id}
            </Button>
          )}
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
function Proof({ report: r, close }: { report: Report; close: () => void }) {
  const [ask, confirm] = useState(false),
    [saving, work] = useState(false);
  const files = (r.files ?? []) as unknown[];
  const verification = (r.independent_verification ?? []) as {
    status?: string;
    command?: string;
    duration_ms?: number;
  }[];
  const checkpoints = (r.checkpoints ?? []) as {
    id?: string;
    snapshot?: boolean;
    at_ms?: number;
  }[];
  const agentEvents = (r.agent_reported ?? []) as unknown[];
  const mcpEvents = (r.mcp ?? []) as unknown[];
  const violations = (r.violations ?? []) as Finding[];
  const errors = (r.errors ?? []) as Finding[];
  const signals = (r.signals ?? []) as Finding[];
  const summary =
    "Proof of work · " +
    r.status +
    " · " +
    duration(r.duration_ms) +
    "\n" +
    r.distinct_paths +
    " paths · " +
    violations.length +
    " current violations · " +
    errors.length +
    " errors through event #" +
    r.through_event;
  return (
    <Modal xl title="Proof of work" close={close}>
      <div className="bar wrap mb-3">
        <div className="grow">
          <div className="bar" style={{ gap: 8 }}>
            <strong style={{ fontSize: 15 }}>Session report</strong>
            <span className={"badge " + (r.status === "stopped" ? "" : "good")}>
              {r.status}
            </span>
          </div>
          <p>
            {date(r.as_of_ms)} · {duration(r.duration_ms)} · Evidence reviewed
            through event #{r.through_event}
          </p>
        </div>
        <CopyButton value={summary} label="Copy summary" />
        <Button variant="primary" onClick={() => confirm(true)}>
          <Download />
          Export report…
        </Button>
      </div>

      <div className="signals">
        {[
          ["Files changed", r.distinct_paths, ""],
          ["Violations", violations.length, violations.length ? "amber" : ""],
          ["Signals", signals.length, ""],
          ["Errors", errors.length, errors.length ? "bad" : ""],
        ].map(([k, n, cls]) => (
          <div key={k as string}>
            <small>{k}</small>
            <b className={cls as string}>{n}</b>
          </div>
        ))}
      </div>

      <div className="stack">
        <div className="reportSection">
          <div className="reportSectionHead">
            <FileCode2 />
            <span>Changed files</span>
            <span className="badge ml-auto">{files.length}</span>
          </div>
          {files.length ? (
            files.slice(0, 12).map((f, i) => (
              <div className="reportRow" key={i}>
                <code className="grow truncate">
                  {typeof f === "string"
                    ? f
                    : String(
                        (f as { path?: string }).path ?? JSON.stringify(f),
                      )}
                </code>
              </div>
            ))
          ) : (
            <p className="pad muted">No file changes recorded.</p>
          )}
        </div>

        <div className="reportSection">
          <div className="reportSectionHead">
            <ListChecks />
            <span>Verification results</span>
            <span className="badge ml-auto">{verification.length}</span>
          </div>
          {verification.length ? (
            verification.slice(0, 10).map((v, i) => (
              <div className="reportRow" key={i}>
                <code className="grow truncate">
                  {typeof v.command === "string" ? v.command : "Check #" + (i + 1)}
                </code>
                {v.duration_ms != null && (
                  <small className="tabular-nums">{v.duration_ms} ms</small>
                )}
                <span
                  className={
                    "badge " + (v.status === "passed" ? "good" : "bad")
                  }
                >
                  {v.status ?? "recorded"}
                </span>
              </div>
            ))
          ) : (
            <p className="pad muted">No independent verification checks recorded.</p>
          )}
        </div>

        <div className="reportSection">
          <div className="reportSectionHead">
            <ShieldAlert />
            <span>Guardian findings &amp; errors</span>
            <span className="badge ml-auto">
              {violations.length + errors.length}
            </span>
          </div>
          {violations.length || errors.length ? (
            [...violations, ...errors].slice(0, 10).map((item, i) => (
              <div className="reportRow" key={i}>
                <strong className="grow truncate">
                  {findingName(item.code ?? item.kind ?? "finding")}
                </strong>
                <span className="badge amber">
                  {item.severity ?? "reported"}
                </span>
              </div>
            ))
          ) : (
            <p className="pad muted">
              No violations or errors detected through event #{r.through_event}.
            </p>
          )}
        </div>

        <div className="reportSection">
          <div className="reportSectionHead">
            <Camera />
            <span>Supporting evidence</span>
          </div>
          <div className="reportRow">
            <span className="grow">Checkpoints captured</span>
            <strong className="tabular-nums">{checkpoints.length}</strong>
          </div>
          <div className="reportRow">
            <span className="grow">Client-reported agent events</span>
            <strong className="tabular-nums">{agentEvents.length}</strong>
          </div>
          <div className="reportRow">
            <span className="grow">Routed MCP gateway entries</span>
            <strong className="tabular-nums">{mcpEvents.length}</strong>
          </div>
        </div>
      </div>

      <details className="panel mt-3">
        <summary>Technical JSON</summary>
        <div className="pad" style={{ paddingTop: 0 }}>
          <Json value={r} />
        </div>
      </details>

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
              <Button onClick={() => pick(false)}>
                <FilePlus />
                File
              </Button>
              <Button onClick={() => pick(true)}>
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
    <Modal wide title="Development contract" close={close}>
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
              Use / between components. Leave allowed paths empty for the whole
              project. No wildcards or trailing slashes.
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
            <p>
              Enforcement requires a supported pre-action hook or routed tool.
              Filesystem observations only detect changes.
            </p>
            {(
              [
                "allow_create",
                "allow_delete",
                "allow_dependencies",
                "allow_git_ref_change",
                "block_destructive",
              ] as const
            ).map((k) => (
              <Row key={k} label={k.replaceAll("_", " ")}>
                <Toggle
                  label={k.replaceAll("_", " ")}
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
                "max_files",
                "repeats",
                "tool_limit",
                "window_seconds",
                "cooldown_seconds",
              ] as const
            ).map((k) => (
              <Row key={k} label={k.replaceAll("_", " ")}>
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
              Match recorded checks by exact arguments. Each line is one
              argument, starting with the program. Checks are never executed or
              bound to live policy.
            </p>
            {v.required.map((argv, i) => (
              <div key={i}>
                <label>
                  Check {i + 1}
                  <textarea
                    className="path"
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
        <p className="warn" role="alert">
          {message || issue}
        </p>
      )}
      <p className="mt-4">
        Evaluation records retrospective findings. Binding replaces live rules
        for this session. Bind observe mode to disable enforcement.
      </p>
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
