import { useState, useMemo } from "react";
import { diffLines } from "diff";
import {
  ArrowRight,
  FileCode2,
  WrapText,
  Maximize2,
  Minimize2,
  ChevronsUpDown,
} from "lucide-react";
import { CopyButton, Modal, Status, bytes, useData, usePrefs } from "./ui";

type Sample = { text: string | null; bytes: number; truncated: boolean };

function tokens(line: string, path: string) {
  if (
    !/\.(tsx?|jsx?|json|rs|py|html|css|c|cpp|go|java|toml|ps1|ya?ml|md|sql|sh)$/i.test(
      path,
    )
  )
    return line;
  return line
    .split(
      /(\/\/.*|#.*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\b(?:async|await|class|const|let|function|return|if|else|for|while|in|def|export|import|from|type|fn|pub|use|struct|true|false|null|None|var|new|try|catch|throw|match|impl|elif|and|or|not|\d+)\b)/g,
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

type DiffRow = {
  line: string;
  left: number | null;
  right: number | null;
  sign: "+" | "−" | " ";
};

type DiffBlock =
  | { type: "lines"; rows: DiffRow[] }
  | { type: "fold"; id: number; rows: DiffRow[] };

function foldUnchanged(rows: DiffRow[], context = 3): DiffBlock[] {
  const changed = new Set<number>();
  rows.forEach((r, i) => {
    if (r.sign !== " ") changed.add(i);
  });
  if (!changed.size) return [{ type: "lines", rows }];

  const keep = new Set<number>();
  for (const idx of changed) {
    for (
      let j = Math.max(0, idx - context);
      j <= Math.min(rows.length - 1, idx + context);
      j++
    ) {
      keep.add(j);
    }
  }

  const blocks: DiffBlock[] = [];
  let i = 0;
  let foldId = 0;
  while (i < rows.length) {
    if (keep.has(i)) {
      const start = i;
      while (i < rows.length && keep.has(i)) i++;
      blocks.push({ type: "lines", rows: rows.slice(start, i) });
    } else {
      const start = i;
      while (i < rows.length && !keep.has(i)) i++;
      const hidden = rows.slice(start, i);
      if (hidden.length <= 2) {
        blocks.push({ type: "lines", rows: hidden });
      } else {
        blocks.push({ type: "fold", id: foldId++, rows: hidden });
      }
    }
  }
  return blocks;
}

export function Code({
  text,
  path,
  other,
  unified = true,
  wrap = true,
  fold = true,
}: {
  text: string;
  path: string;
  other?: string;
  unified?: boolean;
  wrap?: boolean;
  fold?: boolean;
}) {
  const [expandedFolds, setExpandedFolds] = useState<Record<number, boolean>>(
    {},
  );
  const { lines, plus, minus } = useMemo(() => {
    let a = 0,
      b = 0,
      p = 0,
      m = 0;
    const out: DiffRow[] = diffLines(text, other ?? text).flatMap((part) =>
      part.value
        .replace(/\n$/, "")
        .split("\n")
        .map((line) => {
          if (part.added) p++;
          if (part.removed) m++;
          return {
            line,
            left: part.added ? null : ++a,
            right: part.removed ? null : ++b,
            sign: part.added ? "+" : part.removed ? "−" : " ",
          };
        }),
    );
    return { lines: out, plus: p, minus: m };
  }, [text, other]);

  const blocks = useMemo(
    () => (other != null && fold ? foldUnchanged(lines) : [{ type: "lines" as const, rows: lines }]),
    [lines, other, fold],
  );

  const renderLine = (r: DiffRow, side: "left" | "right" | "both", key: string) => {
    if ((side === "left" && !r.left) || (side === "right" && !r.right)) return null;
    return (
      <div
        key={key}
        className={r.sign === "+" ? "plus" : r.sign === "−" ? "minus" : ""}
      >
        {side !== "right" && <i className="tabular-nums">{r.left}</i>}
        {side !== "left" && <i className="tabular-nums">{r.right}</i>}
        <b>{r.sign}</b>
        <code
          style={{
            whiteSpace: wrap ? "pre-wrap" : "pre",
            overflowWrap: wrap ? "anywhere" : "normal",
          }}
        >
          {tokens(r.line, path) || " "}
        </code>
      </div>
    );
  };

  const viewUnified = () => (
    <div className="source">
      {blocks.map((blk, bi) => {
        if (blk.type === "fold" && !expandedFolds[blk.id]) {
          return (
            <button
              type="button"
              key={"f-" + blk.id}
              className="diffFold"
              onClick={() =>
                setExpandedFolds((prev) => ({ ...prev, [blk.id]: true }))
              }
            >
              <ChevronsUpDown style={{ width: 12, height: 12 }} />
              Show {blk.rows.length} unchanged lines
            </button>
          );
        }
        return blk.rows.map((r, ri) => renderLine(r, "both", `${bi}-${ri}`));
      })}
    </div>
  );

  const viewSide = (side: "left" | "right") => (
    <div className="source">
      {lines.map((r, i) => renderLine(r, side, `${side}-${i}`))}
    </div>
  );

  return (
    <>
      {other != null && (
        <div className="bar my-2">
          <strong className="good tabular-nums">+{plus}</strong>
          <strong className="bad tabular-nums">−{minus}</strong>
          <small>lines in preview</small>
        </div>
      )}
      {other == null ? (
        <div className="source">
          {lines.map((r, i) => renderLine(r, "left", `s-${i}`))}
        </div>
      ) : unified ? (
        viewUnified()
      ) : (
        <div className="twoCode">
          {viewSide("left")}
          {viewSide("right")}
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
  const prefs = usePrefs();
  const [wrap, setWrap] = useState(prefs.wrapCode);
  const [expanded, setExpanded] = useState(false);

  const copyText = other && b.data?.text != null
    ? diffLines(a.data?.text ?? "", b.data.text)
        .map((p) =>
          p.value
            .replace(/\n$/, "")
            .split("\n")
            .map((l) => (p.added ? "+ " : p.removed ? "- " : "  ") + l)
            .join("\n"),
        )
        .join("\n")
    : (a.data?.text ?? "");

  return (
    <div className={"sourceView" + (expanded ? " expanded" : "")}>
      <div className="bar" style={{ gap: 8, marginBottom: 4 }}>
        <FileCode2 style={{ width: 15, height: 15, color: "var(--muted)", flexShrink: 0 }} />
        <code className="grow truncate" title={path} style={{ fontWeight: 500 }}>
          {path}
          {other && otherPath !== path ? " → " + otherPath : ""}
        </code>
        <div className="bar" style={{ gap: 4, flexShrink: 0 }}>
          <button
            type="button"
            className="icon"
            aria-pressed={wrap}
            title={wrap ? "Word wrap: On (click to disable)" : "Word wrap: Off (click to enable)"}
            aria-label="Toggle word wrap"
            onClick={() => setWrap((w) => !w)}
          >
            <WrapText />
          </button>
          {!compact && (
            <button
              type="button"
              className="icon"
              title="Open expanded view"
              aria-label="Expand diff"
              onClick={() => setExpanded(true)}
            >
              <Maximize2 />
            </button>
          )}
          {copyText && (
            <CopyButton icon label="Copy" value={copyText} />
          )}
        </div>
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
      <div className="bar wrap" style={{ gap: 6, marginBottom: 10 }}>
        <small className="mono muted">
          {id.slice(0, 8)} {a.data && " · " + bytes(a.data.bytes)}
        </small>
        {other && (
          <>
            <ArrowRight style={{ width: 12, height: 12, color: "var(--muted)" }} />
            <small className="mono muted">
              {other.slice(0, 8)} {b.data && " · " + bytes(b.data.bytes)}
            </small>
          </>
        )}
      </div>
      {(a.data?.truncated || b.data?.truncated) && (
        <p className="infoNote mb-2">
          Partial preview · Showing first 4,096 characters only.
        </p>
      )}
      {a.data?.text === null || (other && b.data?.text === null) ? (
        <p className="infoNote">Binary content · Text comparison unavailable.</p>
      ) : (
        a.data &&
        a.data.text != null &&
        (!other || b.data?.text != null) && (
          <Code
            path={path}
            text={a.data.text}
            other={other ? (b.data?.text ?? undefined) : undefined}
            unified
            wrap={wrap}
          />
        )
      )}
      {expanded && a.data && a.data.text != null && (!other || b.data?.text != null) && (
        <Modal
          xl
          title={other && otherPath !== path ? `${path} → ${otherPath}` : path}
          close={() => setExpanded(false)}
        >
          <div className="bar mb-3" style={{ gap: 8 }}>
            <small className="mono muted grow">
              {id.slice(0, 8)} · {bytes(a.data.bytes)}
              {other && b.data ? ` → ${other.slice(0, 8)} · ${bytes(b.data.bytes)}` : ""}
            </small>
            <button
              type="button"
              className="icon"
              aria-pressed={wrap}
              title={wrap ? "Word wrap: On" : "Word wrap: Off"}
              aria-label="Toggle word wrap"
              onClick={() => setWrap((w) => !w)}
            >
              <WrapText />
            </button>
            <button
              type="button"
              className="icon"
              title="Close expanded view"
              aria-label="Close expanded view"
              onClick={() => setExpanded(false)}
            >
              <Minimize2 />
            </button>
            {copyText && <CopyButton icon label="Copy" value={copyText} />}
          </div>
          <Code
            path={path}
            text={a.data.text}
            other={other ? (b.data?.text ?? undefined) : undefined}
            unified
            wrap={wrap}
            fold={false}
          />
        </Modal>
      )}
    </div>
  );
}
