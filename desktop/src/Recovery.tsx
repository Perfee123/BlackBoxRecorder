import { useState, useRef, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { Code, SourceView } from "./SourceView";
import {
  Folder,
  FolderOpen,
  Camera,
  ChevronRight,
  ChevronDown,
  Files,
  Undo2,
  FileText,
  ArrowLeftRight,
  Info,
  History,
} from "lucide-react";
import {
  Button,
  Choice,
  Empty,
  Header,
  Status,
  StatusIndicator,
  Json,
  Modal,
  Refresh,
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

function IndeterminateCheckbox({
  checked,
  indeterminate,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  indeterminate: boolean;
  disabled?: boolean;
  label: string;
  onChange: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      disabled={disabled}
      checked={checked}
      onChange={onChange}
    />
  );
}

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
              <small className={file.stored ? "good tabular-nums" : "muted"}>
                {file.stored ? bytes(file.size) : "Hashes only"}
              </small>
              {inspect && file.stored && (
                <Button className="sm" onClick={() => inspect(path)}>
                  Read
                </Button>
              )}
            </div>
          );
        }}
      />
      {Object.keys(manifest.issues).length > 0 && (
        <details className="mt-2">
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
  const [parents, allow] = useState(false),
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
      <p className="infoNote mb-3">
        <Info />
        Pause other writers before restoring. Replacements save a safety copy.
        Check Recovery history if a batch partially fails.
      </p>
      <div className="reviewSummary">
        <StatusIndicator tone="neutral" label={`${modifiedCount} to apply`} />
        <StatusIndicator tone="neutral" label={`${unchangedCount} unchanged`} />
        {conflictCount > 0 && (
          <StatusIndicator
            tone="amber"
            icon
            label={`${conflictCount} ${conflictCount === 1 ? "conflict" : "conflicts"}`}
          />
        )}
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
                <StatusIndicator tone="amber" label="Conflict" />
              ) : (
                <StatusIndicator
                  tone="neutral"
                  label={f.action[0].toUpperCase() + f.action.slice(1)}
                />
              )}
            </button>
          ))}
        </div>
        <div className="reviewViewer">
          {active && (
            <>
              <div className="bar wrap mb-2">
                <strong className="path grow">{active.path}</strong>
                {active.conflict && (
                  <StatusIndicator
                    tone="amber"
                    icon
                    label="Conflict · Current content will be replaced"
                  />
                )}
              </div>
              <p className="mb-2 tabular-nums">
                Current {active.current ? bytes(active.current.bytes) : "missing"}{" "}
                → Snapshot {bytes(active.snapshot.bytes)}
              </p>
              {(active.current?.truncated || active.snapshot.truncated) && (
                <p className="infoNote mb-2">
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
                  unified
                  path={active.path}
                />
              )}
              <details className="mt-2">
                <summary>Advanced details · File fingerprints</summary>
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
  onSelectChange,
  reading,
  read,
}: {
  manifest: Manifest;
  diff?: Change[];
  other?: Manifest;
  selected: string[];
  onSelectChange: (next: string[]) => void;
  reading: string;
  read: (p: string) => void;
}) {
  const [search, filter] = useState(""),
    [closed, collapse] = useState<string[]>([]);
  const eligiblePaths = Object.keys(manifest.files).filter(
    (p) => manifest.files[p]?.stored,
  );
  const rows: {
      path: string;
      folder: boolean;
      depth: number;
      kind?: string;
    }[] = [],
    seen = new Set<string>();
  const sourceList = diff ?? Object.keys(manifest.files).map((path) => ({ path, kind: "" }));
  for (const file of sourceList) {
    const path = file.path;
    if (!path.toLowerCase().includes(search.toLowerCase())) continue;
    const parts = path.split("/");
    for (let i = 0; i < parts.length; i++) {
      const name = parts.slice(0, i + 1).join("/"),
        folder = i < parts.length - 1;
      if (!seen.has(name)) {
        rows.push({ path: name, folder, depth: i, kind: folder ? undefined : file.kind });
        seen.add(name);
      }
      if (folder && closed.includes(name) && !search) break;
    }
  }

  const toggleFile = (p: string) => {
    if (selected.includes(p)) {
      onSelectChange(selected.filter((x) => x !== p));
    } else if (selected.length < 64) {
      onSelectChange([...selected, p]);
    }
    read(p);
  };

  const toggleFolder = (folderPath: string) => {
    const prefix = folderPath + "/";
    const children = eligiblePaths.filter((p) => p.startsWith(prefix));
    if (!children.length) return;
    const allChosen = children.every((p) => selected.includes(p));
    if (allChosen) {
      onSelectChange(selected.filter((x) => !x.startsWith(prefix)));
    } else {
      const merged = Array.from(new Set([...selected, ...children])).slice(0, 64);
      onSelectChange(merged);
    }
  };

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
        <p className="pad muted">
          {diff ? "No matching changes" : "No matching files"}
        </p>
      )}
      <Virtual
        key={search}
        size={37}
        height={Math.min(410, Math.max(80, rows.length * 37))}
        count={rows.length}
        item={(i) => {
          const { path, folder, depth, kind } = rows[i],
            shut = closed.includes(path) && !search,
            stored = manifest.files[path]?.stored;
          const I = folder ? (shut ? Folder : FolderOpen) : FileText;

          const folderChildren = folder
            ? eligiblePaths.filter((p) => p.startsWith(path + "/"))
            : [];
          const folderSelectedCount = folder
            ? folderChildren.filter((p) => selected.includes(p)).length
            : 0;
          const folderChecked =
            folderChildren.length > 0 &&
            folderSelectedCount === folderChildren.length;
          const folderIndeterminate =
            folderSelectedCount > 0 && !folderChecked;

          return (
            <div
              className="branch"
              data-active={reading === path}
              style={{ paddingLeft: Math.min(5, depth) * 12 + 6 }}
            >
              {folder ? (
                <>
                  <button
                    type="button"
                    aria-label={shut ? `Expand ${path}` : `Collapse ${path}`}
                    style={{ width: 16, height: 16, flex: "none", display: "grid", placeItems: "center", padding: 0 }}
                    onClick={() =>
                      collapse(
                        shut
                          ? closed.filter((x) => x !== path)
                          : [...closed, path],
                      )
                    }
                  >
                    {shut ? <ChevronRight style={{ width: 13, height: 13 }} /> : <ChevronDown style={{ width: 13, height: 13 }} />}
                  </button>
                  <IndeterminateCheckbox
                    label={`Select folder ${path}`}
                    checked={folderChecked}
                    indeterminate={folderIndeterminate}
                    disabled={!folderChildren.length}
                    onChange={() => toggleFolder(path)}
                  />
                </>
              ) : (
                <input
                  type="checkbox"
                  aria-label={"Select " + path}
                  disabled={
                    !stored ||
                    (!selected.includes(path) && selected.length >= 64)
                  }
                  checked={selected.includes(path)}
                  onChange={() => toggleFile(path)}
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
                  <small className={stored ? "good tabular-nums" : "muted"}>
                    {kind ||
                      (stored
                        ? bytes(manifest.files[path].size)
                        : other?.files[path]?.stored
                          ? "Other"
                          : "Hash only")}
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
  const [tab, switchTab] = useState<"Checkpoints" | "Compare" | "Journal">(
    "Checkpoints",
  );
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
        ? options.find((p) => p.snapshot && !p.path) ?? options.find((p) => !p.path)
        : options.find((p) => p.snapshot) ?? options[0],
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
            manifest.data?.files[d.path]?.stored &&
            other.data?.files[d.path]?.stored,
        )?.path ?? diff.data?.[0]?.path)
      : manifest.data &&
        (Object.keys(manifest.data.files).find(
          (p) => manifest.data!.files[p].stored,
        ) ??
          Object.keys(manifest.data.files)[0])) ||
    "";

  const primary = point?.path || manifest.data?.files[active]?.stored;
  const secondary = other.data?.files[active]?.stored;
  const eligibleCount = manifest.data
    ? Object.values(manifest.data.files).filter((x) => x.stored).length
    : 0;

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
      <Header
        title="Recovery"
        sub="Browse checkpoints, compare snapshots, and safely restore files."
      >
        <div className="segments" role="tablist">
          {(
            [
              ["Checkpoints", "Checkpoints"],
              ["Compare", "Compare changes"],
              ["Journal", "Journal"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              aria-pressed={tab === key}
              onClick={() => {
                if (key === "Compare" && !after) {
                  const versions = options.filter((p) => p.snapshot && !p.path);
                  if (!chosen && versions.length >= 2) {
                    selectPoint(versions[1].id);
                    compare(versions[0].id);
                  } else if (point?.path) selectPoint(versions[0]?.id ?? "");
                }
                if (key === "Checkpoints") compare("");
                read(undefined);
                switchTab(key);
              }}
            >
              {label}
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
      <Status query={checkpoints} skeletonRows={4} />

      {tab !== "Journal" && (
        <>
          {point ? (
            <>
              <div className="snapshotBar">
                <Choice
                  aria-label="Source checkpoint"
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
                    <Button
                      className="sm"
                      variant="ghost"
                      disabled={!after}
                      title="Swap source and destination checkpoints"
                      onClick={() => {
                        const prevA = id;
                        const prevB = after;
                        choose(prevB);
                        compare(prevA);
                        select([]);
                      }}
                    >
                      <ArrowLeftRight />
                      Swap
                    </Button>
                    <Choice
                      aria-label="Destination checkpoint"
                      value={after}
                      onChange={(e) => {
                        choose(id);
                        compare(e.target.value);
                        read(undefined);
                        select([]);
                      }}
                    >
                      <option value="">
                        Choose second checkpoint…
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
                <div className="row wrap" style={{ gap: 10 }}>
                  <Camera
                    style={{
                      color: point.snapshot ? "var(--positive)" : "var(--muted)",
                    }}
                  />
                  <strong>
                    {point.type === "safety"
                      ? "Safety copy"
                      : point.path
                        ? "Stored file"
                        : point.snapshot
                          ? "Content snapshot"
                          : "Hashes only"}
                  </strong>
                  <span className="grow muted tabular-nums">
                    {point.path
                      ? "· 1 stored file"
                      : manifest.data &&
                        `· ${Object.keys(manifest.data.files).length} files · ${eligibleCount} stored for recovery`}
                  </span>
                  {after && diff.data && (
                    <StatusIndicator
                      tone="neutral"
                      label={`${diff.data.length} ${diff.data.length === 1 ? "change" : "changes"}`}
                    />
                  )}
                  <code className="muted">{time(point.at_ms)}</code>
                </div>

                {!point.path && <Status query={manifest} skeletonRows={4} />}
                {after && (
                  <>
                    <Status query={diff} />
                    <Status query={other} />
                  </>
                )}

                {tab === "Compare" && !after && (
                  <div style={{ padding: "12px 14px" }}>
                    <div className="infoNote">
                      <Info />
                      Select a second checkpoint above to inspect created,
                      modified, deleted, and renamed files. Recovery restores
                      from the first checkpoint.
                    </div>
                  </div>
                )}

                {!point.snapshot && (
                  <div style={{ padding: "12px 14px" }}>
                    <div className="infoNote">
                      <Info />
                      This checkpoint stores SHA/BLAKE3 hashes only. File
                      contents are unavailable, so selection is disabled. Pick a
                      content-enabled snapshot to preview or restore files.
                    </div>
                  </div>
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
                      onSelectChange={(next) => {
                        if (!busy) {
                          choose(id);
                          select(next);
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
                          <p className="infoNote mt-2">
                            Only the {primary ? "first" : "second"} checkpoint
                            has stored contents for this path.
                          </p>
                        )}
                      </>
                    ) : (
                      <div className="pad">
                        <Files style={{ color: "var(--muted)", marginBottom: 8 }} />
                        <h2>{active || "File preview"}</h2>
                        <p>
                          {!point.snapshot
                            ? "This checkpoint contains hashes only. Select a content snapshot to preview or restore."
                            : active
                              ? "No stored content for this path."
                              : "Select a stored file from the explorer to preview its contents."}
                        </p>
                        {active && manifest.data?.files[active]?.hash && (
                          <p className="mono muted mt-2" style={{ fontSize: 11.5 }}>
                            {manifest.data.files[active].hash}
                          </p>
                        )}
                      </div>
                    )}
                  </section>
                </div>

                {manifest.data &&
                  Object.keys(manifest.data.issues).length > 0 && (
                    <details className="pad">
                      <summary>Unavailable files</summary>
                      <Json value={manifest.data.issues} />
                    </details>
                  )}

                <div className="row wrap">
                  <span className="grow muted tabular-nums">
                    {items.length} selected · Max 64 files per batch
                  </span>
                  {!point.path && manifest.data && (
                    <>
                      {after && diff.data && diff.data.length > 0 && (
                        <Button
                          className="sm"
                          disabled={busy || !eligibleCount}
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
                        disabled={busy || !eligibleCount}
                        title={
                          eligibleCount
                            ? "Select eligible stored files (up to 64)"
                            : "No restorable file contents in this checkpoint"
                        }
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
            <div className="panel">
              <Empty title="Checkpoint unavailable">
                <Button
                  onClick={() => {
                    choose("");
                    select([]);
                    compare("");
                  }}
                >
                  View latest
                </Button>
              </Empty>
            </div>
          ) : (
            !checkpoints.isPending &&
            !points.isPending &&
            !points.error &&
            !checkpoints.error && (
              <div className="panel">
                <Empty
                  title="No recovery checkpoints yet"
                  description="Create a checkpoint with file contents to preview and restore files safely."
                  icon={Camera}
                />
              </div>
            )
          )}
          {points.data?.truncated && (
            <p className="mt-2">Only the latest 1,000 recovery points are listed.</p>
          )}
        </>
      )}

      {tab === "Journal" && (
        <div className="stack">
          <Status query={journal} skeletonRows={4} />
          {journal.data?.length === 0 && (
            <div className="panel">
              <Empty
                title="No recovery operations"
                description="Restored files and their safety copies will appear here. Previewing a recovery never changes files on disk."
                icon={History}
              />
            </div>
          )}
          {journal.data?.map((b) => (
            <section className="panel" key={b.id}>
              <div className="row wrap">
                <strong className="tabular-nums">{date(b.started_ms)}</strong>
                <span className="grow muted tabular-nums">
                  {b.files.length} {b.files.length === 1 ? "file" : "files"} ·{" "}
                  <code className="mono">{b.id.slice(0, 8)}</code>
                </span>
                <StatusIndicator
                  tone={
                    b.state === "applied"
                      ? "good"
                      : /fail|partial/.test(b.state)
                        ? "amber"
                        : "neutral"
                  }
                  label={b.state[0].toUpperCase() + b.state.slice(1)}
                  icon
                />
              </div>
              {b.files.map((f) => (
                <div key={f.path} className="row wrap">
                  <FileText style={{ color: "var(--muted)" }} />
                  <div className="grow min-w-0">
                    <code className="block truncate">{f.path}</code>
                    <p>
                      {f.action} · {f.state}
                      {f.observed ? ` · ${f.observed}` : ""}
                      {f.safety_point
                        ? ` · Safety ${f.safety_point.slice(0, 8)}`
                        : ""}
                    </p>
                  </div>
                  {options.some((x) => x.id === f.safety_point) ? (
                    <Button
                      className="sm"
                      onClick={() => {
                        selectPoint(f.safety_point!);
                        compare("");
                        select([]);
                        switchTab("Checkpoints");
                      }}
                    >
                      <Undo2 />
                      Review safety copy
                    </Button>
                  ) : (
                    <small className="muted">No stored prior content</small>
                  )}
                </div>
              ))}
              <details className="pad">
                <summary>Advanced details</summary>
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
            <div className="row" key={f.path}>
              <code className="grow truncate">{f.path}</code>
              <StatusIndicator
                tone={f.applied ? "good" : "neutral"}
                label={f.applied ? "Applied" : f.action}
                icon={!!f.applied}
              />
            </div>
          ))}
          <div className="actions">
            <Button
              variant="primary"
              onClick={() => {
                show(undefined);
                switchTab("Journal");
              }}
            >
              View journal
            </Button>
          </div>
          <details className="mt-2">
            <summary>Technical details</summary>
            <Json value={result} />
          </details>
        </Modal>
      )}
    </>
  );
}
