import { useState } from "react";
import {
  Package,
  PackagePlus,
  PackageOpen,
  ShieldCheck,
  Trash2,
  LoaderCircle,
} from "lucide-react";
import { toast } from "sonner";
import { FilePicker, type Manifest } from "./Recovery";
import { projectName } from "./Projects";
import { sessionName } from "./Switchers";
import {
  Button,
  Choice,
  Empty,
  Header,
  Status,
  StatusIndicator,
  Json,
  Modal,
  Row,
  bytes,
  call,
  cache,
  date,
  useData,
  usePoints,
  usePrefs,
  type CapsuleEntry,
  type PageProps,
} from "./ui";

type Review = {
  version: number;
  encrypted: boolean;
  token?: string;
  files?: { path: string; bytes: number; hash: string }[];
  changes?: unknown[];
  violations?: unknown[];
  verification?: unknown[];
  evidence?: Review;
  path?: string;
  bytes?: number;
  imported?: { point: string; path: string }[];
};

export default function Capsules({ home, session: s, root }: PageProps) {
  const prefs = usePrefs();
  const points = usePoints(s);
  const [modal, setModal] = useState<"" | "create" | "import">("");
  const [id, pick] = useState(""),
    [label, setLabel] = useState(""),
    [paths, select] = useState<string[]>([]),
    [mode, change] = useState("local"),
    [limit, setLimit] = useState(8),
    [key, secret] = useState(""),
    [repeat, verify] = useState("");
  const [review, inspect] = useState<Review>(),
    [result, show] = useState<Review>(),
    [issue, fail] = useState(""),
    [ask, confirm] = useState(false),
    [busy, work] = useState(false);

  const manifest = useData<Manifest>("manifest", { id }, !!id);
  const portable = mode === "portable";
  const reading = modal === "import";
  const valid =
    Number.isInteger(limit) &&
    limit >= 1 &&
    limit <= 64 &&
    (!portable || (/^[a-f0-9]{64}$/i.test(key) && (reading || key === repeat)));

  const clear = () => {
    secret("");
    verify("");
    fail("");
  };

  async function submit(op: "capsuleInspect" | "capsuleExport" | "capsuleImport") {
    work(true);
    fail("");
    try {
      const args = { limit, key: portable ? key : null };
      const response = await call<Review | null>(
        op,
        op === "capsuleInspect"
          ? args
          : op === "capsuleExport"
            ? {
                ...args,
                sid: s?.id,
                point: id || null,
                paths,
                local: mode === "local",
                repeat: portable ? repeat : null,
              }
            : { ...args, sid: s?.id, token: review?.token, confirm: true },
      );
      if (response) {
        if (op === "capsuleInspect") {
          inspect(response);
          toast.success("Capsule validated");
          const entry: CapsuleEntry = {
            id: crypto.randomUUID(),
            name: response.path?.split(/[\\/]/).at(-1) ?? "Imported capsule",
            path: response.path,
            project: root ? projectName(home, root) : undefined,
            sessionId: s?.id,
            createdAt: Date.now(),
            bytes: response.bytes,
            protection: response.encrypted ? "Encrypted" : "Plaintext",
            kind: "import",
            included: response.files?.length
              ? `${response.files.length} files`
              : "Evidence index",
          };
          prefs.set({
            capsuleLibrary: [entry, ...prefs.capsuleLibrary].slice(0, 100),
          });
        } else if (op === "capsuleExport") {
          show(response);
          const entry: CapsuleEntry = {
            id: crypto.randomUUID(),
            name:
              label.trim() ||
              (s ? sessionName(home, s) : "Session capsule"),
            path: response.path,
            project: root ? projectName(home, root) : undefined,
            sessionId: s?.id,
            createdAt: Date.now(),
            bytes: response.bytes,
            protection:
              mode === "local"
                ? "Windows account"
                : mode === "portable"
                  ? "Portable key"
                  : "Plaintext",
            kind: "export",
            included: paths.length
              ? `${paths.length} files`
              : "Evidence index",
          };
          prefs.set({
            capsuleLibrary: [entry, ...prefs.capsuleLibrary].slice(0, 100),
          });
          setModal("");
          clear();
          void cache.invalidateQueries();
        } else {
          show(response);
          setModal("");
          inspect(undefined);
          clear();
          void cache.invalidateQueries();
        }
      }
    } catch (e) {
      fail(String(e));
    } finally {
      work(false);
      confirm(false);
    }
  }

  return (
    <>
      <Header
        title="Capsules"
        sub="Package, inspect, and import portable session evidence."
      >
        <Button
          onClick={() => {
            clear();
            inspect(undefined);
            setModal("import");
          }}
        >
          <PackageOpen />
          Import capsule
        </Button>
        <Button
          variant="primary"
          disabled={!s}
          onClick={() => {
            clear();
            pick("");
            select([]);
            setLabel(s ? sessionName(home, s) : "");
            setModal("create");
          }}
        >
          <PackagePlus />
          Create capsule
        </Button>
      </Header>

      {s && <Status query={points} />}

      {prefs.capsuleLibrary.length === 0 ? (
        <div className="panel">
          <Empty
            title="No capsules recorded yet"
            description="Create a portable evidence capsule from a session or inspect and import an existing .bbr file."
            icon={Package}
          >
            <div className="bar mt-2" style={{ gap: 8 }}>
              <Button
                variant="primary"
                disabled={!s}
                onClick={() => {
                  clear();
                  pick("");
                  select([]);
                  setLabel(s ? sessionName(home, s) : "");
                  setModal("create");
                }}
              >
                <PackagePlus />
                Create capsule
              </Button>
              <Button
                onClick={() => {
                  clear();
                  inspect(undefined);
                  setModal("import");
                }}
              >
                <PackageOpen />
                Import capsule
              </Button>
            </div>
          </Empty>
        </div>
      ) : (
        <div className="capsuleGrid">
          {prefs.capsuleLibrary.map((c) => (
            <div className="capsuleCard" key={c.id}>
              <div className="bar" style={{ gap: 8 }}>
                <Package style={{ color: "var(--muted)" }} />
                <div className="grow min-w-0">
                  <strong className="block truncate">{c.name}</strong>
                  <p className="truncate" style={{ fontSize: 11.5 }}>
                    {c.project ?? "Local"} · {date(c.createdAt)}
                  </p>
                </div>
                <StatusIndicator
                  tone={c.protection === "Plaintext" ? "amber" : "good"}
                  label={c.protection}
                />
              </div>
              <div className="bar wrap" style={{ gap: 12, fontSize: 12, color: "var(--muted)" }}>
                <span>{c.included}</span>
                {c.bytes != null && (
                  <span className="tabular-nums">{bytes(c.bytes)}</span>
                )}
                <span className="capitalize">{c.kind}</span>
              </div>
              {c.path && (
                <code className="path truncate muted" title={c.path} style={{ fontSize: 11 }}>
                  {c.path}
                </code>
              )}
              <div className="bar mt-auto" style={{ gap: 6 }}>
                <span className="grow" />
                <Button
                  className="sm"
                  variant="ghost"
                  title="Remove from library (file stays on disk)"
                  onClick={() => {
                    prefs.set({
                      capsuleLibrary: prefs.capsuleLibrary.filter(
                        (x) => x.id !== c.id,
                      ),
                    });
                    toast.success("Removed from library");
                  }}
                >
                  <Trash2 />
                  Remove
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {modal === "create" && (
        <Modal
          title="Create capsule"
          wide
          close={() => !busy && setModal("")}
        >
          <fieldset disabled={busy}>
            <label>
              Capsule name
              <input
                maxLength={96}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Session evidence capsule"
              />
            </label>
            <label>
              Included contents
              <Choice
                value={id}
                onChange={(e) => {
                  pick(e.target.value);
                  select([]);
                }}
              >
                <option value="">Evidence index only (no file contents)</option>
                {points.data
                  ?.filter((p) => p.snapshot)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      Snapshot files · {date(p.at_ms)} · {p.id.slice(0, 8)}
                    </option>
                  ))}
              </Choice>
            </label>
            {id && (
              <>
                <Status query={manifest} />
                {manifest.data && (
                  <FilePicker
                    manifest={manifest.data}
                    selected={paths}
                    toggle={(path) =>
                      select(
                        paths.includes(path)
                          ? paths.filter((p) => p !== path)
                          : [...paths, path],
                      )
                    }
                  />
                )}
              </>
            )}
            <div className="bar wrap">
              <label className="grow">
                Protection
                <Choice
                  value={mode}
                  onChange={(e) => {
                    clear();
                    change(e.target.value);
                  }}
                >
                  <option value="local">Current Windows account</option>
                  <option value="portable">Portable key (64 hex digits)</option>
                  <option value="plain">Plaintext (unencrypted)</option>
                </Choice>
              </label>
              <label>
                Limit (MiB)
                <input
                  type="number"
                  min="1"
                  max="64"
                  value={limit}
                  onChange={(e) => setLimit(Number(e.target.value))}
                />
              </label>
            </div>
            {portable && (
              <>
                <label>
                  Portable key
                  <input
                    type="password"
                    autoComplete="off"
                    value={key}
                    onChange={(e) => secret(e.target.value)}
                  />
                </label>
                <label>
                  Confirm key
                  <input
                    type="password"
                    autoComplete="off"
                    value={repeat}
                    onChange={(e) => verify(e.target.value)}
                  />
                </label>
              </>
            )}
            {mode === "plain" && (
              <p className="warn mt-2">
                Anyone with access to this file can read its contents.
              </p>
            )}
            {issue && (
              <p role="alert" className="warn mt-2">
                {issue}
              </p>
            )}
            <div className="actions">
              {id && (
                <small className="grow muted tabular-nums">
                  {paths.length} files ·{" "}
                  {bytes(
                    paths.reduce(
                      (n, path) => n + (manifest.data?.files[path]?.size ?? 0),
                      0,
                    ),
                  )}
                </small>
              )}
              <Button onClick={() => setModal("")}>Cancel</Button>
              <Button
                variant="primary"
                disabled={busy || !valid || (!!id && !paths.length)}
                onClick={() => void submit("capsuleExport")}
              >
                {busy ? (
                  <>
                    <LoaderCircle className="spin" /> Exporting…
                  </>
                ) : (
                  "Export capsule"
                )}
              </Button>
            </div>
          </fieldset>
        </Modal>
      )}

      {modal === "import" && (
        <Modal
          title="Import & inspect capsule"
          wide
          close={() => !busy && setModal("")}
        >
          <fieldset disabled={busy}>
            <div className="bar wrap">
              <label className="grow">
                Protection
                <Choice
                  value={mode}
                  onChange={(e) => {
                    clear();
                    change(e.target.value);
                  }}
                >
                  <option value="local">Automatic · local or plaintext</option>
                  <option value="portable">Portable key</option>
                </Choice>
              </label>
              <label>
                Limit (MiB)
                <input
                  type="number"
                  min="1"
                  max="64"
                  value={limit}
                  onChange={(e) => setLimit(Number(e.target.value))}
                />
              </label>
            </div>
            {portable && (
              <label>
                Portable key
                <input
                  type="password"
                  autoComplete="off"
                  value={key}
                  onChange={(e) => secret(e.target.value)}
                />
              </label>
            )}
            {issue && (
              <p role="alert" className="warn mt-2">
                {issue}
              </p>
            )}
            <div className="bar mt-3">
              <Button
                variant="primary"
                disabled={busy || !valid}
                onClick={() => {
                  inspect(undefined);
                  void submit("capsuleInspect");
                }}
              >
                <ShieldCheck />
                Select capsule file
              </Button>
            </div>
          </fieldset>

          {review && (
            <div className="panel pad mt-4">
              <div className="bar wrap mb-2">
                <strong className="grow">
                  Validated capsule v{review.version}
                </strong>
                <StatusIndicator
                  tone={review.encrypted ? "good" : "amber"}
                  label={review.encrypted ? "Encrypted" : "Plaintext"}
                  icon
                />
              </div>
              <Row
                label="Evidence summary"
                hint={
                  ((review.evidence ?? review).changes?.length ?? 0) +
                  " changes · " +
                  ((review.evidence ?? review).verification?.length ?? 0) +
                  " checks · " +
                  ((review.evidence ?? review).violations?.length ?? 0) +
                  " violations"
                }
              />
              {review.files?.map((f) => (
                <Row key={f.path} label={f.path} hint={f.hash}>
                  {bytes(f.bytes)}
                </Row>
              ))}
              <details className="mt-2">
                <summary>Technical index</summary>
                <Json value={review} />
              </details>
              {review.token && (
                <div className="actions">
                  <Button
                    variant="primary"
                    disabled={!s}
                    onClick={() => confirm(true)}
                  >
                    Import into selected session
                  </Button>
                </div>
              )}
            </div>
          )}
        </Modal>
      )}

      {ask && (
        <Modal
          title="Import recovery points?"
          close={() => !busy && confirm(false)}
        >
          <p className="path mb-2">{root}</p>
          <p>
            Creates local recovery points only. Project files stay untouched
            until a separate confirmed restore in Recovery.
          </p>
          <div className="actions">
            <Button disabled={busy} onClick={() => confirm(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => void submit("capsuleImport")}
            >
              Confirm import
            </Button>
          </div>
        </Modal>
      )}

      {result != null && (
        <Modal title="Capsule results" close={() => show(undefined)}>
          {result.imported ? (
            <>
              <p className="mb-2">
                {result.imported.length} recovery points imported. No project
                files modified.
              </p>
              {result.imported.map((f) => (
                <Row key={f.point} label={f.path} hint={f.point} />
              ))}
            </>
          ) : (
            <Row
              label={
                "Exported v" +
                result.version +
                (result.encrypted ? " · Encrypted" : " · Plaintext")
              }
              hint={result.path}
            >
              {bytes(result.bytes ?? 0)}
            </Row>
          )}
        </Modal>
      )}
    </>
  );
}
