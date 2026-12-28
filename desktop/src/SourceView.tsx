import { useState } from "react";
import { diffLines } from "diff";
import { ArrowRight, FileCode2 } from "lucide-react";
import { CopyButton, Status, bytes, useData, usePrefs } from "./ui";
type Sample = { text: string | null; bytes: number; truncated: boolean };
function tokens(line: string, path: string) {
  if (
    !/\.(tsx?|jsx?|json|rs|py|html|css|c|cpp|go|java|toml|ps1|ya?ml)$/i.test(
      path,
    )
  )
    return line;
  return line
    .split(
      /(\/\/.*|# .*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\b(?:async|await|class|const|let|function|return|if|else|for|while|in|def|export|import|from|type|fn|pub|use|struct|true|false|null|None|var|new|try|catch|throw|match|impl|\d+)\b)/g,
    )
    .map((s, i) =>
      i % 2 ? (
        <span
          key={i}
          className={
            /^['"]/.test(s)
              ? "good"
              : /^(\/\/|#)/.test(s)
                ? "muted"
                : /^\d/.test(s)
                  ? "accent"
                  : "keyword"
          }
        >
          {s}
        </span>
      ) : (
        s
      ),
    );
}
export function Code({
  text,
  path,
  other,
  unified = true,
}: {
  text: string;
  path: string;
  other?: string;
  unified?: boolean;
}) {
  let a = 0,
    b = 0,
    plus = 0,
    minus = 0;
  const lines = diffLines(text, other ?? text).flatMap((part) =>
    part.value
      .replace(/\n$/, "")
      .split("\n")
      .map((line) => {
        if (part.added) plus++;
        if (part.removed) minus++;
        return {
          line,
          left: part.added ? null : ++a,
          right: part.removed ? null : ++b,
          sign: part.added ? "+" : part.removed ? "−" : " ",
        };
      }),
  );
  const view = (side: "left" | "right" | "both") => (
    <div className="source">
      {lines.map(({ left, right, line, sign }, i) =>
        (side === "left" && !left) || (side === "right" && !right) ? null : (
          <div
            key={i}
            className={sign === "+" ? "plus" : sign === "−" ? "minus" : ""}
          >
            {side !== "right" && <i>{left}</i>}
            {side !== "left" && <i>{right}</i>}
            <b>{sign}</b>
            <code>{tokens(line, path) || " "}</code>
          </div>
        ),
      )}
    </div>
  );
  return (
    <>
      {other != null && (
        <div className="bar my-2">
          <strong className="good">+{plus}</strong>
          <strong className="bad">−{minus}</strong>
          <small>lines in preview</small>
        </div>
      )}
      {other == null ? (
        view("left")
      ) : unified ? (
        view("both")
      ) : (
        <div className="twoCode">
          {view("left")}
          {view("right")}
        </div>
      )}
    </>
  );
}
export function SourceView({
  id,
  path,
  other,
  otherPath = path,
  compact = false,
}: {
  id: string;
  path: string;
  other?: string;
  otherPath?: string;
  compact?: boolean;
}) {
  const a = useData<Sample>("snapshotSample", { id, path }),
    b = useData<Sample>(
      "snapshotSample",
      { id: other, path: otherPath },
      !!other,
    );
  const [unified, mode] = useState(compact || usePrefs.getState().diffMode);
  return (
    <div className="sourceView">
      <div className="bar wrap">
        <FileCode2 />
        <code className="grow">
          {path}
          {other && otherPath !== path ? " → " + otherPath : ""}
        </code>
        {a.data?.text != null && !other && (
          <CopyButton icon label="Copy sample" value={a.data.text} />
        )}
      </div>
      {a.error || b.error ? (
        <div role="alert" className="warn my-2">
          {String(a.error ?? b.error)}
          {a.error && b.error && String(a.error) !== String(b.error) && (
            <div className="mt-1">{String(b.error)}</div>
          )}
        </div>
      ) : a.isPending || (other && b.isPending) ? (
        <Status query={a.isPending ? a : b} />
      ) : null}
      <div className="bar wrap my-2">
        <small>
          {id.slice(0, 8)} {a.data && " · " + bytes(a.data.bytes)}
        </small>
        {other && (
          <>
            <ArrowRight />
            <small>
              {other.slice(0, 8)} {b.data && " · " + bytes(b.data.bytes)}
            </small>
          </>
        )}
      </div>
      {(a.data?.truncated || b.data?.truncated) && (
        <p className="warn">Partial preview · First 4,096 characters only</p>
      )}
      {a.data?.text === null || (other && b.data?.text === null) ? (
        <p>Binary content · Text comparison unavailable</p>
      ) : (
        a.data &&
        a.data.text != null &&
        (!other || b.data?.text != null) && (
          <>
            {other && !compact && (
              <div className="segments w-fit">
                {["Side by side", "Unified diff"].map((t, i) => (
                  <button
                    key={t}
                    aria-pressed={unified === !!i}
                    onClick={() => mode(!!i)}
                  >
                    {t}
                  </button>
                ))}
              </div>
            )}
            <Code
              path={path}
              text={a.data.text}
              other={other ? (b.data?.text ?? undefined) : undefined}
              unified={unified}
            />
          </>
        )
      )}
    </div>
  );
}
