import { PackageOpen, ShieldCheck, FileInput } from "lucide-react";
import { LoaderCircle } from "lucide-react";
import { bytes, Row } from "./ui";
import { Choice } from "./ui";
import { useState } from "react";
import { toast } from "sonner";
import { FilePicker, type Manifest } from "./Recovery";
import {
  Button,
  Header,
  Status,
  Json,
  Modal,
  call,
  cache,
  date,
  useData,
  usePoints,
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
export default function Capsules({ session: s, root }: PageProps) {
  const points = usePoints(s);
  const [id, pick] = useState(""),
    [paths, select] = useState<string[]>([]),
    [mode, change] = useState("local"),
    [limit, setLimit] = useState(8),
    [key, secret] = useState(""),
    [repeat, verify] = useState("");
  const [reading, read] = useState(!s),
    [review, inspect] = useState<Review>(),
    [result, show] = useState<Review>(),
    [issue, fail] = useState(""),
    [ask, confirm] = useState(false),
    [busy, work] = useState(false);
  const manifest = useData<Manifest>("manifest", { id }, !!id);
  const portable = mode === "portable";
  const valid =
    Number.isInteger(limit) &&
    limit >= 1 &&
    limit <= 64 &&
    (!portable || (/^[a-f0-9]{64}$/i.test(key) && (reading || key === repeat)));
  const clear = () => {
    secret("");
    verify("");
    inspect(undefined);
  };
  async function submit(op: string) {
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
          toast.success("Capsule structure validated");
        } else {
          show(response);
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
        sub="Package or inspect portable session evidence and selected snapshots."
      >
        <div className="segments">
          <button
            aria-pressed={!reading}
            disabled={!s || busy}
            onClick={() => {
              read(false);
              clear();
            }}
          >
            Export
          </button>
          <button
            aria-pressed={reading}
            disabled={busy}
            onClick={() => {
              read(true);
              change("local");
              clear();
            }}
          >
            Inspect & import
          </button>
        </div>
      </Header>
      {s && <Status query={points} />}
      <div className="transfer">
        <section className="stack self-start">
          <PackageOpen />
          <h2>Portable session evidence</h2>
          <p>
            Capsules package selected recording evidence for inspection and
            sharing. Include stored files only when the recipient needs them.
          </p>
          <div className="bar">
            <ShieldCheck />{" "}
            <strong>
              {reading ? "Verify the source" : "Choose protection"}
            </strong>
          </div>
          <p>
            {reading
              ? "Inspect the index and paths before importing. Use a portable key if the sender provided one."
              : "Windows protection works with your account. Choose a portable key to share across accounts and send it separately."}
          </p>
          <div className="bar">
            <FileInput />
            <strong>
              {reading ? "Review in Recovery" : "Choose what travels"}
            </strong>
          </div>
          <p>
            {reading
              ? "Import creates recovery points. Your project files stay untouched until a separate confirmed restore."
              : "An evidence index contains no file contents. To include files, choose a snapshot and select the paths."}
          </p>
        </section>
        <div className="panel pad">
          <fieldset disabled={busy}>
            <h2>{reading ? "Inspect before importing" : "Create a capsule"}</h2>
            {!reading && (
              <>
                <label>
                  Contents
                  <Choice
                    value={id}
                    onChange={(e) => {
                      pick(e.target.value);
                      select([]);
                    }}
                  >
                    <option value="">Evidence index · No file contents</option>
                    {points.data
                      ?.filter((p) => p.snapshot)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          Include files · {date(p.at_ms)} · {p.id.slice(0, 8)}
                        </option>
                      ))}
                  </Choice>
                </label>
                {id ? (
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
                    <p>
                      Select 1–64 stored files. Paths and file contents will be
                      included.
                    </p>
                  </>
                ) : (
                  <p>
                    Aliases, timestamps, findings and outcomes only. No file
                    contents. Maximum 8 MiB.
                  </p>
                )}
              </>
            )}
            <div className="bar">
              <label className="grow">
                Protection
                <Choice
                  value={mode}
                  onChange={(e) => {
                    clear();
                    change(e.target.value);
                  }}
                >
                  <option value="local">
                    {reading
                      ? "Automatic · local or plaintext"
                      : "Current Windows account"}
                  </option>
                  <option value="portable">Portable key</option>
                  {!reading && <option value="plain">Plaintext</option>}
                </Choice>
              </label>
              <label>
                Limit (MiB)
                <input
                  type="number"
                  min="1"
                  max="64"
                  value={limit}
                  onChange={(e) => {
                    inspect(undefined);
                    setLimit(Number(e.target.value));
                  }}
                />
              </label>
            </div>
            {portable && (
              <>
                <p>
                  Use a fresh 32-byte random key from a secret manager, encoded
                  as 64 hex digits. Send it separately.
                </p>
                <label>
                  Portable key
                  <input
                    type="password"
                    autoComplete="off"
                    value={key}
                    onChange={(e) => {
                      secret(e.target.value);
                      inspect(undefined);
                    }}
                  />
                </label>
                {!reading && (
                  <label>
                    Confirm key
                    <input
                      type="password"
                      autoComplete="off"
                      value={repeat}
                      onChange={(e) => verify(e.target.value)}
                    />
                  </label>
                )}
              </>
            )}
            {mode === "plain" && (
              <p className="warn">
                Anyone with access to the exported file can read its contents.
              </p>
            )}
            {!valid && (
              <p role="alert" className="warn">
                Use a whole number from 1 to 64 MiB
                {portable ? " and a matching 64-digit hexadecimal key" : ""}.
              </p>
            )}
            {issue && (
              <p role="alert" className="warn">
                {issue}
              </p>
            )}
            <div className="actions">
              {id && !reading && (
                <span className="grow">
                  {paths.length} files ·{" "}
                  {bytes(
                    paths.reduce(
                      (n, path) => n + (manifest.data?.files[path]?.size ?? 0),
                      0,
                    ),
                  )}
                </span>
              )}
              {busy && (
                <span role="status">
                  <LoaderCircle className="spin" /> Working…
                </span>
              )}
              <Button
                variant="primary"
                disabled={busy || !valid || (!reading && !!id && !paths.length)}
                onClick={() => {
                  inspect(undefined);
                  void submit(reading ? "capsuleInspect" : "capsuleExport");
                }}
              >
                {reading ? "Select capsule…" : "Export to new file…"}
              </Button>
            </div>
          </fieldset>
        </div>
      </div>
      {review && (
        <div className="panel pad mt-4">
          <h2>
            Validated · v{review.version} ·{" "}
            {review.encrypted ? "Encrypted" : "Plaintext"}
          </h2>
          <p>
            {review.version === 2
              ? "Review these untrusted paths and hashes. Import creates local recovery points only."
              : "Metadata only. No restorable files."}
          </p>
          <Row
            label="Evidence"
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
          <details>
            <summary>Technical index</summary>
            <Json value={review} />
          </details>
          {review.token && (
            <Button disabled={!s} onClick={() => confirm(true)}>
              Import into selected session…
            </Button>
          )}
        </div>
      )}
      {ask && (
        <Modal
          title="Import recovery points?"
          close={() => !busy && confirm(false)}
        >
          <p>{root}</p>
          <p>
            No project files will be written. Review imported files in Recovery
            before restoring.
          </p>
          <div className="actions">
            <Button disabled={busy} onClick={() => submit("capsuleImport")}>
              Confirm import
            </Button>
          </div>
        </Modal>
      )}
      {result != null && (
        <Modal title="Capsule results" close={() => show(undefined)}>
          {result.imported ? (
            <>
              <p>
                {result.imported.length} recovery points imported. No files
                restored.
              </p>
              {result.imported.map((f) => (
                <Row key={f.point} label={f.path} hint={f.point} />
              ))}
            </>
          ) : (
            <Row
              label={
                "Exported · v" +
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
