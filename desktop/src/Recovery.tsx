import { Choice, Refresh, Empty, usePrefs } from "./ui";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Code, SourceView } from "./SourceView";
import {
  Folder,
  FolderOpen,
  Camera,
  ChevronRight,
  ChevronDown,
  Files,
} from "lucide-react";
import { Undo2, FileText } from "lucide-react";
import {
  Button,
  Header,
  Status,
  Json,
  Modal,
  Virtual,
  call,
  error,
  cache,
  date,
  time,
  bytes,
  useData,
  usePoints,
  type PageProps,
} from "./ui";
export type Manifest = {
  files: Record<string, { stored: boolean; hash?: string; size: number }>;
  issues: Record<string, string>;
};
type Sample = { text: string | null; bytes: number; truncated: boolean };
type Review = {
  path: string;
  action: string;
  conflict: boolean;
  needs_parents: boolean;
  current: Sample | null;
  snapshot: Sample;
  current_hash: string;
  snapshot_hash: string;
};
type Plan = { token: string; files: Review[] };
type Point = { id: string; type: string; path: string | null; at_ms: number };
export function FilePicker({
  manifest,
  selected,
  toggle,
  inspect,
}: {
  manifest: Manifest;
  selected: string[];
  toggle: (path: string) => void;
  inspect?: (path: string) => void;
}) {
  const [filter, search] = useState("");
  const paths = Object.keys(manifest.files).filter((p) =>
    p.toLowerCase().includes(filter.toLowerCase()),
  );
  return (
    <>
      <input
        aria-label="Filter paths"
        type="search"
        placeholder="Filter paths"
        className="w-full mb-2"
        value={filter}
        onChange={(e) => search(e.target.value)}
      />
      <div className="fileLine tableHead">
        <span />
        <span>File path</span>
        <span>Content</span>
        <span />
      </div>
      {!paths.length && <p className="pad">No matching files</p>}
      <Virtual
        count={paths.length}
        height={Math.min(260, Math.max(40, paths.length * 40))}
        item={(i) => {
          const path = paths[i],
            file = manifest.files[path];
          return (
            <div className="fileLine h-full" title={path}>
              <input
                aria-label={"Select " + path}
                type="checkbox"
                disabled={
                  !file.stored ||
                  (!selected.includes(path) && selected.length >= 64)
                }
                checked={selected.includes(path)}
                onChange={() => toggle(path)}
              />
              <code className="truncate">
                <FileText /> {path}
              </code>
              <small className={file.stored ? "good" : ""}>
                {file.stored ? bytes(file.size) : "Hashes only"}
              </small>
              {inspect && file.stored && (
                <Button onClick={() => inspect(path)}>Read</Button>
              )}
            </div>
          );
        }}
      />
      {Object.keys(manifest.issues).length > 0 && (
        <details>
          <summary>Unavailable files</summary>
          <Json value={manifest.issues} />
        </details>
      )}
    </>
  );
}
export function ReviewPlan({
  plan,
  apply,
  close,
}: {
  plan: Plan;
  apply: (parents: boolean) => Promise<void>;
  close: () => void;
}) {
  const [unified, mode] = useState(usePrefs.getState().diffMode),
    [parents, allow] = useState(false),
    [confirmed, confirm] = useState(false),
    [busy, work] = useState(false),
    [picked, pick] = useState(plan.files[0]?.path ?? "");
  const needs = plan.files.some((f) => f.needs_parents);
  const unchangedCount = plan.files.filter((f) => f.action === "unchanged").length;
  const conflictCount = plan.files.filter((f) => f.conflict).length;
  const modifiedCount = plan.files.length - unchangedCount;
  const active =
    plan.files.find((f) => f.path === picked) ?? plan.files[0];
  const disabledReason = plan.files.every((f) => f.action === "unchanged")
    ? "No changed files to restore."
    : needs && !parents
      ? "Allow creating missing parent folders to continue."
      : !confirmed
        ? "Confirm that you reviewed all selected changes to enable restore."
        : "";
  return (
    <Modal
      xl
      title="Review recovery"
      close={() => {
        if (!busy) close();
      }}
    >
      <p className="warn">
        Pause other writers before restoring. Replacements save a safety copy.
        Check the journal before retrying if a batch partially fails.
      </p>
      <div className="reviewSummary">
        <span className="badge">{modifiedCount} to apply</span>
        <span className="badge">{unchangedCount} unchanged</span>
        {conflictCount > 0 && (
          <span className="badge amber">
            {conflictCount} {conflictCount === 1 ? "conflict" : "conflicts"}
          </span>
        )}
        <div className="grow" />
        <div className="segments">
          <button aria-pressed={!unified} onClick={() => mode(false)}>
            Side by side
          </button>
          <button aria-pressed={unified} onClick={() => mode(true)}>
            Unified
          </button>
        </div>
      </div>
      <div className="reviewDesk">
        <div className="reviewList" role="listbox" aria-label="Affected files">
          {plan.files.map((f) => (
            <button
              key={f.path}
              className="reviewItem"
              data-active={active?.path === f.path}
              onClick={() => pick(f.path)}
            >
              <FileText style={{ width: 14, height: 14, flexShrink: 0 }} />
              <div className="grow min-w-0">
                <span className="block truncate" title={f.path}>
                  {f.path.split("/").at(-1)}
                </span>
                <small className="block truncate muted">{f.path}</small>
              </div>
              {f.conflict ? (
                <span className="badge amber">conflict</span>
              ) : (
                <span className="badge">{f.action}</span>
              )}
            </button>
          ))}
        </div>
        <div className="reviewViewer">
          {active && (
            <>
              <div className="bar wrap mb-2">
                <strong className="path grow">{active.path}</strong>
                <span className="badge">{active.action}</span>
                {active.conflict && (
                  <span className="badge amber">
                    Conflict · Current content will be replaced
                  </span>
                )}
              </div>
              <p className="mb-2">
                Current {active.current ? bytes(active.current.bytes) : "missing"}{" "}
                → Snapshot {bytes(active.snapshot.bytes)}
              </p>
              {(active.current?.truncated || active.snapshot.truncated) && (
                <p className="warn mb-2">
                  Preview truncated to 4,096 characters. Recovery uses the
                  entire file.
                </p>
              )}
              {active.snapshot.text === null || active.current?.text === null ? (
                <p className="muted">
                  Binary content · Text preview unavailable
                </p>
              ) : (
                <Code
                  text={active.current?.text ?? ""}
                  other={active.snapshot.text}
                  unified={unified}
                  path={active.path}
                />
              )}
              <details className="mt-2">
                <summary>File fingerprints</summary>
                <Json
                  value={{
                    current: active.current_hash,
                    target: active.snapshot_hash,
                  }}
                />
              </details>
            </>
          )}
        </div>
      </div>
      <div className="mt-3" style={{ display: "grid", gap: 6 }}>
        {needs && (
          <label className="bar">
            <input
              type="checkbox"
              checked={parents}
              onChange={(e) => allow(e.target.checked)}
            />
            Create missing parent folders
          </label>
        )}
        <label className="bar">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => confirm(e.target.checked)}
          />
          I reviewed all selected changes and authorize replacements.
        </label>
      </div>
      <div className="actions">
        {disabledReason && (
          <small className="grow muted">{disabledReason}</small>
        )}
        <Button onClick={close} disabled={busy}>
          Cancel
        </Button>
        <Button
          variant="danger"
          disabled={busy || !!disabledReason}
          onClick={() => {
            work(true);
            void apply(parents).finally(() => work(false));
          }}
        >
          Restore selected files
        </Button>
      </div>
    </Modal>
  );
}
type Change = { path: string; kind: string };
function Browser({
  manifest,
  diff,
  other,
  selected,
  toggle,
  reading,
  read,
}: {
  manifest: Manifest;
  diff?: Change[];
  other?: Manifest;
  selected: string[];
  toggle: (p: string) => void;
  reading: string;
  read: (p: string) => void;
}) {
  const [search, filter] = useState(""),
    [closed, collapse] = useState<string[]>([]);
  const rows: {
      path: string;
      folder: boolean;
      depth: number;
      kind?: string;
    }[] = [],
    seen = new Set<string>();
  for (const file of diff ??
    Object.keys(manifest.files).map((path) => ({ path, kind: "" }))) {
    const path = file.path;
    if (!path.toLowerCase().includes(search.toLowerCase())) continue;
    const parts = path.split("/");
    for (let i = 0; i < parts.length; i++) {
      const name = parts.slice(0, i + 1).join("/"),
        folder = i < parts.length - 1;
      if (!seen.has(name)) {
        rows.push({ path: name, folder, depth: i, kind: file.kind });
        seen.add(name);
      }
      if (folder && closed.includes(name) && !search) break;
    }
  }
  return (
    <div className="browser">
      <input
        type="search"
        className="w-full"
        placeholder="Filter files…"
        value={search}
        onChange={(e) => filter(e.target.value)}
      />
      {!rows.length && (
        <p className="pad">
          {diff ? "No matching changes" : "No matching files"}
        </p>
      )}
      <Virtual
        key={search}
        size={37}
        height={Math.min(390, Math.max(80, rows.length * 37))}
        count={rows.length}
        item={(i) => {
          const { path, folder, depth, kind } = rows[i],
            shut = closed.includes(path) && !search,
            stored = manifest.files[path]?.stored;
          const I = folder ? (shut ? Folder : FolderOpen) : FileText;
          return (
            <div
              className="branch"
              data-active={reading === path}
              style={{ paddingLeft: Math.min(5, depth) * 12 + 3 }}
            >
              {folder ? (
                shut ? (
                  <ChevronRight />
                ) : (
                  <ChevronDown />
                )
              ) : (
                <input
                  type="checkbox"
                  aria-label={"Select " + path}
                  disabled={
                    !stored ||
                    (!selected.includes(path) && selected.length >= 64)
                  }
                  checked={selected.includes(path)}
                  onChange={() => toggle(path)}
                />
              )}
              <button
                title={path}
                onClick={() =>
                  folder
                    ? collapse(
                        shut
                          ? closed.filter((x) => x !== path)
                          : [...closed, path],
                      )
                    : read(path)
                }
              >
                <I />
                <span className="truncate grow">{path.split("/").at(-1)}</span>
                {!folder && (
                  <small className={stored ? "good" : "muted"}>
                    {kind ||
                      (stored
                        ? bytes(manifest.files[path].size)
                        : other?.files[path]?.stored
                          ? "Other"
                          : "Hash")}
                  </small>
                )}
              </button>
            </div>
          );
        }}
      />
    </div>
  );
}
export default function Recovery({ session: s }: PageProps) {
  const sid = s!.id,
    [params] = useSearchParams(),
    checkpoints = usePoints(s),
    points = useData<{ points: Point[]; truncated: boolean }>("recovery", {
      sid,
    }),
    journal = useData<Batch[]>("journal", { sid });
  const [tab, switchTab] = useState("Snapshots");
  const [chosen, choose] = useState(params.get("point") ?? ""),
    [after, compare] = useState(""),
    [selected, select] = useState<string[]>([]),
    [plan, review] = useState<Plan>(),
    [result, show] = useState<unknown>(),
    [busy, work] = useState(false);
  const [reading, read] = useState<string | undefined>(
    params.get("path") ?? undefined,
  );
  const options = [
    ...(checkpoints.data ?? []).map((p) => ({
      ...p,
      type: "checkpoint",
      path: null,
    })),
    ...(points.data?.points ?? [])
      .filter((p) => p.path)
      .map((p) => ({ ...p, snapshot: true })),
  ].sort((a, b) => b.at_ms - a.at_ms);
  const point = chosen
      ? options.find((p) => p.id === chosen)
      : tab === "Compare"
        ? options.find((p) => !p.path)
        : options[0],
    id = point?.id ?? "";
  const manifest = useData<Manifest>(
    "manifest",
    { id },
    !!point && !point.path,
  );
  const diff = useData<{ kind: string; path: string }[]>(
    "diff",
    { a: id, b: after },
    !!after && !!point && !point.path,
  );
  const other = useData<Manifest>("manifest", { id: after }, !!after);
  const active =
    point?.path ||
    reading ||
    (after
      ? (diff.data?.find(
          (d) =>
            d.path.startsWith("src/") &&
            manifest.data?.files[d.path]?.stored &&
            other.data?.files[d.path]?.stored,
        )?.path ??
        diff.data?.find(
          (d) =>
            manifest.data?.files[d.path]?.stored &&
            other.data?.files[d.path]?.stored,
        )?.path ??
        diff.data?.[0]?.path)
      : manifest.data &&
        (Object.keys(manifest.data.files).find(
          (p) => p.startsWith("src/") && manifest.data!.files[p].stored,
        ) ??
          Object.keys(manifest.data.files).find(
            (p) => manifest.data!.files[p].stored,
          ))) ||
    "";
  const primary = point?.path || manifest.data?.files[active]?.stored;
  const secondary = other.data?.files[active]?.stored;
  function selectPoint(next: string) {
    choose(next);
    compare("");
    select([]);
    read(undefined);
  }
  const items = (point?.path ? [point.path] : selected).map((path) => ({
    path,
    point: id,
  }));
  async function run(parents?: boolean) {
    if (!id || busy) return;
    work(true);
    try {
      if (parents === undefined) {
        choose(id);
        review(await call<Plan>("preview", { items }));
      } else {
        show(
          await call("apply", {
            items,
            token: plan!.token,
            parents,
            confirm: true,
          }),
        );
        select([]);
      }
    } catch (e) {
      error(e);
    } finally {
      work(false);
      if (parents !== undefined) {
        review(undefined);
        void cache.invalidateQueries();
      }
    }
  }
  return (
    <>
      <Header title="Recovery">
        <div className="segments">
          {["Snapshots", "Compare", "Journal"].map((t) => (
            <button
              key={t}
              aria-pressed={tab === t}
              onClick={() => {
                if (t === "Compare" && !after) {
                  const versions = options.filter((p) => p.snapshot && !p.path);
                  if (!chosen && versions.length >= 2) {
                    selectPoint(versions[1].id);
                    compare(versions[0].id);
                  } else if (point?.path) selectPoint(versions[0]?.id ?? "");
                }
                if (t === "Snapshots") compare("");
                read(undefined);
                switchTab(t);
              }}
            >
              {t}
            </button>
          ))}
        </div>
        <Refresh
          busy={
            points.isFetching || checkpoints.isFetching || journal.isFetching
          }
          run={() =>
            cache.invalidateQueries({
              predicate: (q) =>
                ["points", "manifest", "recovery", "journal", "diff"].includes(
                  String(q.queryKey[0]),
                ),
            })
          }
        />
      </Header>
      <Status query={points} />
      <Status query={checkpoints} />
      {tab !== "Journal" && (
        <>
          {point ? (
            <>
              <div className="snapshotBar">
                <Choice
                  aria-label="Recovery point"
                  value={id}
                  disabled={busy}
                  onChange={(e) => selectPoint(e.target.value)}
                >
                  {options
                    .filter((p) => tab !== "Compare" || !p.path)
                    .map((p) => (
                      <option value={p.id} key={p.id}>
                        {p.path
                          ? p.type === "safety"
                            ? "Safety copy"
                            : "Imported file"
                          : p.snapshot
                            ? "Snapshot"
                            : "Hashes only"}{" "}
                        · {new Date(p.at_ms).toLocaleString()} ·{" "}
                        {p.id.slice(0, 6)}
                      </option>
                    ))}
                </Choice>
                {tab === "Compare" && (
                  <>
                    <ChevronRight />
                    <Choice
                      aria-label="Compare with"
                      value={after}
                      onChange={(e) => {
                        choose(id);
                        compare(e.target.value);
                        read(undefined);
                        select([]);
                      }}
                    >
                      <option value="">
                        Choose later or earlier checkpoint…
                      </option>
                      {checkpoints.data
                        ?.filter((p) => p.id !== id)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.snapshot ? "Snapshot" : "Hashes only"} ·{" "}
                            {new Date(p.at_ms).toLocaleString()} ·{" "}
                            {p.id.slice(0, 6)}
                          </option>
                        ))}
                    </Choice>
                  </>
                )}
              </div>
              <div className="panel">
                <div className="row wrap">
                  <Camera />
                  <strong>
                    {point.type === "safety"
                      ? "Safety checkpoint"
                      : point.path
                        ? "Stored file"
                        : point.snapshot
                          ? "Content snapshot"
                          : "Fingerprints only"}
                  </strong>
                  <span className="grow muted">
                    {point.path
                      ? "1 file"
                      : manifest.data &&
                        Object.keys(manifest.data.files).length +
                          " files · " +
                          Object.values(manifest.data.files).filter(
                            (x) => x.stored,
                          ).length +
                          " stored"}
                  </span>
                  {after && (
                    <span className="badge">
                      {diff.data?.length ?? "…"} changes · Restore from first
                    </span>
                  )}
                  <code>{time(point.at_ms)}</code>
                </div>
                {!point.path && <Status query={manifest} />}
                {after && (
                  <>
                    <Status query={diff} />
                    <Status query={other} />
                  </>
                )}
                {tab === "Compare" && !after && (
                  <p className="warn">
                    Choose a second checkpoint to see changed paths. Recovery
                    always uses the first checkpoint.
                  </p>
                )}
                <div className={"recoveryDesk" + (point.path ? " single" : "")}>
                  {!point.path && manifest.data && (
                    <Browser
                      key={id + after}
                      manifest={manifest.data}
                      diff={after ? (diff.data ?? []) : undefined}
                      selected={selected}
                      reading={active}
                      other={other.data}
                      read={(p) => {
                        choose(id);
                        read(p);
                      }}
                      toggle={(p) => {
                        if (!busy) {
                          choose(id);
                          select(
                            selected.includes(p)
                              ? selected.filter((x) => x !== p)
                              : [...selected, p],
                          );
                          read(p);
                        }
                      }}
                    />
                  )}
                  <section>
                    {active && (primary || secondary) ? (
                      <>
                        <SourceView
                          key={active + id + after}
                          id={primary ? id : after}
                          other={primary && secondary ? after : undefined}
                          path={active}
                        />
                        {after && !(primary && secondary) && (
                          <p>
                            Only the {primary ? "first" : "second"} checkpoint
                            has stored contents for this path.
                          </p>
                        )}
                      </>
                    ) : (
                      <div className="pad">
                        <Files />
                        <h2>{active || "File preview"}</h2>
                        <p>
                          {!point.snapshot
                            ? "This checkpoint contains hashes only."
                            : active
                              ? "No stored content for this path."
                              : "Select a stored file to read its contents."}
                        </p>
                        {active && (
                          <code>{manifest.data?.files[active]?.hash}</code>
                        )}
                      </div>
                    )}
                  </section>
                </div>
                {manifest.data &&
                  Object.keys(manifest.data.issues).length > 0 && (
                    <details>
                      <summary>Unavailable files</summary>
                      <Json value={manifest.data.issues} />
                    </details>
                  )}
                <div className="row wrap">
                  <span className="grow muted tabular-nums">
                    {items.length} selected · Up to 64 files
                  </span>
                  {!point.path && manifest.data && (
                    <>
                      {after && diff.data && diff.data.length > 0 && (
                        <Button
                          className="sm"
                          disabled={busy}
                          onClick={() => {
                            const changed = diff.data!
                              .map((d) => d.path)
                              .filter((p) => manifest.data!.files[p]?.stored)
                              .slice(0, 64);
                            select(changed);
                          }}
                        >
                          Select changed
                        </Button>
                      )}
                      <Button
                        className="sm"
                        disabled={busy}
                        onClick={() => {
                          const all = Object.keys(manifest.data!.files)
                            .filter((p) => manifest.data!.files[p]?.stored)
                            .slice(0, 64);
                          select(all);
                        }}
                      >
                        Select all
                      </Button>
                      {selected.length > 0 && (
                        <Button
                          className="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => select([])}
                        >
                          Deselect all
                        </Button>
                      )}
                    </>
                  )}
                  <Button
                    variant="primary"
                    disabled={!items.length || busy || !point.snapshot}
                    onClick={() => run()}
                  >
                    {point.type === "safety"
                      ? "Preview rollback"
                      : "Preview recovery"}
                  </Button>
                </div>
              </div>
            </>
          ) : chosen && !checkpoints.isPending && !points.isPending ? (
            <p>
              That checkpoint is unavailable.{" "}
              <Button
                onClick={() => {
                  choose("");
                  select([]);
                  compare("");
                }}
              >
                View latest
              </Button>
            </p>
          ) : (
            !checkpoints.isPending &&
            !points.isPending &&
            !points.error &&
            !checkpoints.error && (
              <Empty title="No recovery points">
                <p>
                  Create a checkpoint with file contents to enable recovery.
                </p>
              </Empty>
            )
          )}
          {points.data?.truncated && (
            <p>Only the latest 1,000 recovery points are listed.</p>
          )}
        </>
      )}
      {tab === "Journal" && (
        <div className="stack">
          <Status query={journal} />
          {journal.data?.length === 0 && (
            <Empty title="No recovery operations">
              <p>
                Restored files and their safety copies will appear here.
                Previewing a recovery does not change files.
              </p>
            </Empty>
          )}
          {journal.data?.map((b) => (
            <section className="panel" key={b.id}>
              <div className="row">
                <strong>{date(b.started_ms)}</strong>
                <code className="grow muted">
                  Batch {b.id.slice(0, 8)} · {b.files.length}{" "}
                  {b.files.length === 1 ? "file" : "files"}
                </code>
                <span
                  className={
                    "badge " +
                    (b.state === "applied"
                      ? "good"
                      : /fail|partial/.test(b.state)
                        ? "amber"
                        : "")
                  }
                >
                  {b.state}
                </span>
              </div>
              {b.files.map((f) => (
                <div key={f.path} className="row">
                  <FileText />
                  <div className="grow">
                    <code>{f.path}</code>
                    <p>
                      {f.action} · {f.state} {f.observed}{" "}
                      {f.safety_point &&
                        " · Safety " + f.safety_point.slice(0, 8)}
                    </p>
                  </div>
                  {options.some((x) => x.id === f.safety_point) ? (
                    <Button
                      onClick={() => {
                        selectPoint(f.safety_point!);
                        compare("");
                        select([]);
                        switchTab("Snapshots");
                      }}
                    >
                      <Undo2 />
                      Review safety copy
                    </Button>
                  ) : (
                    <small>No stored prior content</small>
                  )}
                </div>
              ))}
              <details>
                <summary>Technical details</summary>
                <Json value={b} />
              </details>
            </section>
          ))}
        </div>
      )}
      {plan && (
        <ReviewPlan plan={plan} close={() => review(undefined)} apply={run} />
      )}
      {result != null && (
        <Modal title="Recovery results" close={() => show(undefined)}>
          {(result as Batch).files.map((f) => (
            <RowResult key={f.path} file={f} />
          ))}
          <Button
            onClick={() => {
              show(undefined);
              switchTab("Journal");
            }}
          >
            View journal
          </Button>
          <details>
            <summary>Technical details</summary>
            <Json value={result} />
          </details>
        </Modal>
      )}
    </>
  );
}
type Batch = {
  id: string;
  started_ms: number;
  state: string;
  files: {
    path: string;
    state: string;
    action: string;
    observed?: string;
    safety_point?: string;
    applied?: boolean;
  }[];
};
function RowResult({ file: f }: { file: Batch["files"][number] }) {
  return (
    <div className="row">
      <code className="grow">{f.path}</code>
      <span className="badge">{f.applied ? "Applied" : f.action}</span>
    </div>
  );
}
