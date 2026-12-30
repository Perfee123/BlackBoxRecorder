import { useState, useMemo } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Plus, BookOpen, Pin, Trash2, Copy } from "lucide-react";
import {
  Button,
  Choice,
  Header,
  Status,
  StatusIndicator,
  Modal,
  Empty,
  act,
  copy,
  CopyButton,
  useDebounced,
  date,
  useData,
  usePrefs,
  type PageProps,
} from "./ui";
import { toast } from "sonner";

type Note = { id: string; kind: string; body: string; updated_ms: number };
const encoder = new TextEncoder();
const kinds = ["lesson", "approach", "restriction", "fix", "error"] as const;

export default function Memory({ session: s, home }: PageProps) {
  const sid = s!.id,
    nav = useNavigate(),
    prefs = usePrefs();
  const [params] = useSearchParams();
  const [search, find] = useState(params.get("search") ?? ""),
    [kindFilter, setKindFilter] = useState(""),
    [sort, setSort] = useState<"recent" | "kind">("recent"),
    [view, inspect] = useState<Note>(),
    [offset, page] = useState(0),
    [note, edit] = useState<Partial<Note>>(),
    [ask, confirm] = useState(false),
    [ids, share] = useState<string[]>([]);

  const pinnedMap = useMemo(
    () => (prefs.sessionMeta["__pinned_notes__"]?.tags ?? []) as string[],
    [prefs.sessionMeta],
  );
  const pinnedSet = useMemo(() => new Set(pinnedMap), [pinnedMap]);

  const togglePin = (id: string) => {
    const next = pinnedSet.has(id)
      ? pinnedMap.filter((x) => x !== id)
      : [...pinnedMap, id];
    prefs.set({
      sessionMeta: {
        ...prefs.sessionMeta,
        __pinned_notes__: { tags: next },
      },
    });
  };

  const q = useData<Note[]>("notes", {
    sid,
    search: useDebounced(search),
    offset,
  });
  const [busy, work] = useState(false);
  const open = (n: Partial<Note>) => {
    edit({ kind: "lesson", body: "", ...n });
    confirm(false);
  };
  const close = () => {
    if (!busy) {
      edit(undefined);
    }
  };
  const valid =
    !!note?.body?.trim() && encoder.encode(note.body).length <= 4096;

  async function save(remove: boolean) {
    if (!note || busy || (!remove && !valid)) return;
    work(true);
    try {
      await act(
        remove ? "deleteNote" : "saveNote",
        remove
          ? { sid, id: note.id }
          : { sid, id: note.id ?? null, body: note.body, kind: note.kind },
        remove ? "Entry deleted" : "Entry saved",
        () => {
          edit(undefined);
          if (remove) share((prev) => prev.filter((x) => x !== note.id));
        },
      );
    } finally {
      work(false);
    }
  }

  const displayed = useMemo(() => {
    const list = (q.data ?? []).filter(
      (n) => !kindFilter || n.kind === kindFilter,
    );
    return [...list].sort((a, b) => {
      const pa = pinnedSet.has(a.id) ? 1 : 0;
      const pb = pinnedSet.has(b.id) ? 1 : 0;
      if (pa !== pb) return pb - pa;
      if (sort === "kind") return a.kind.localeCompare(b.kind);
      return b.updated_ms - a.updated_ms;
    });
  }, [q.data, kindFilter, sort, pinnedSet]);

  const command =
    'bbr --data-dir "' +
    home.directory +
    '" memory serve ' +
    sid +
    ids.map((id) => " --id " + id).join("");

  return (
    <>
      <Header
        title="Project Memory"
        sub="Private local notes and lessons scoped to this project directory"
      >
        <Button onClick={() => nav("/flight")}>Session evidence</Button>
        <Button variant="primary" onClick={() => open({})}>
          <Plus />
          New entry
        </Button>
      </Header>

      <div className="bar wrap mb-3" style={{ gap: 8 }}>
        <input
          type="search"
          className="grow"
          style={{ minWidth: 200 }}
          placeholder="Search notes and lessons…"
          value={search}
          onChange={(e) => {
            find(e.target.value);
            page(0);
          }}
        />
        <Choice
          aria-label="Category filter"
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value)}
        >
          <option value="">All categories</option>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {k[0].toUpperCase() + k.slice(1)}
            </option>
          ))}
        </Choice>
        <Choice
          aria-label="Sort notes"
          value={sort}
          onChange={(e) => setSort(e.target.value as typeof sort)}
        >
          <option value="recent">Recently updated</option>
          <option value="kind">Category</option>
        </Choice>
      </div>

      <Status query={q} skeletonRows={5} />

      {q.data && displayed.length === 0 ? (
        <div className="panel">
          <Empty
            title={
              search || kindFilter
                ? "No matching entries"
                : "No project memory yet"
            }
            description="Save lessons, decisions, restrictions, and fixes locally across sessions. Notes are never sent to external AI providers automatically."
            icon={BookOpen}
          >
            {!search && !kindFilter && (
              <Button variant="primary" onClick={() => open({})}>
                <Plus />
                New entry
              </Button>
            )}
          </Empty>
        </div>
      ) : displayed.length > 0 ? (
        <div className="panel">
          <div className="row tableHead" style={{ gap: 10 }}>
            <input
              type="checkbox"
              aria-label="Select visible entries"
              checked={
                displayed.length > 0 &&
                displayed.slice(0, 16).every((n) => ids.includes(n.id))
              }
              onChange={(e) =>
                share(
                  e.target.checked
                    ? displayed.slice(0, 16).map((n) => n.id)
                    : [],
                )
              }
            />
            <span style={{ width: 92 }}>Category</span>
            <span className="grow">Note</span>
            <span style={{ width: 118, textAlign: "right" }}>Updated</span>
            <span style={{ width: 104 }} />
          </div>
          {displayed.map((n) => {
            const isPinned = pinnedSet.has(n.id);
            const tone =
              n.kind === "restriction" || n.kind === "error"
                ? "bad"
                : n.kind === "fix"
                  ? "good"
                  : "neutral";
            return (
              <div key={n.id} className="row" style={{ gap: 10, alignItems: "center" }}>
                <input
                  aria-label={"Select " + n.id}
                  type="checkbox"
                  checked={ids.includes(n.id)}
                  disabled={!ids.includes(n.id) && ids.length >= 16}
                  onChange={() =>
                    share(
                      ids.includes(n.id)
                        ? ids.filter((x) => x !== n.id)
                        : [...ids, n.id],
                    )
                  }
                />
                <div style={{ width: 92, flexShrink: 0 }}>
                  <StatusIndicator
                    tone={tone}
                    label={n.kind[0].toUpperCase() + n.kind.slice(1)}
                  />
                </div>
                <button
                  className="text-left grow min-w-0"
                  onClick={() => inspect(n)}
                >
                  <div className="bar" style={{ gap: 6 }}>
                    {isPinned && (
                      <Pin
                        style={{
                          width: 11,
                          height: 11,
                          color: "var(--orange)",
                          flexShrink: 0,
                        }}
                      />
                    )}
                    <p
                      className="line-clamp-2"
                      style={{ color: "var(--text)", fontSize: 12.5, margin: 0 }}
                    >
                      {n.body}
                    </p>
                  </div>
                </button>
                <small
                  className="tabular-nums muted"
                  style={{ width: 118, textAlign: "right", flexShrink: 0 }}
                >
                  {date(n.updated_ms)}
                </small>
                <div
                  className="bar"
                  style={{ width: 104, justifyContent: "flex-end", gap: 2, flexShrink: 0 }}
                >
                  <button
                    type="button"
                    className="icon"
                    title={isPinned ? "Unpin" : "Pin"}
                    aria-label={isPinned ? "Unpin note" : "Pin note"}
                    onClick={() => togglePin(n.id)}
                  >
                    <Pin className={isPinned ? "accent" : ""} />
                  </button>
                  <button
                    type="button"
                    className="icon"
                    title="Copy note"
                    aria-label="Copy note"
                    onClick={() => {
                      void copy(n.body);
                      toast.success("Copied");
                    }}
                  >
                    <Copy />
                  </button>
                  <Button
                    className="sm"
                    variant="ghost"
                    onClick={() => open(n)}
                  >
                    Edit
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      <div className="bar wrap mt-3">
        <small className="muted tabular-nums grow">
          {displayed.length} {displayed.length === 1 ? "entry" : "entries"} shown
        </small>
        <Button
          className="sm"
          disabled={offset === 0}
          onClick={() => page(offset - 100)}
        >
          Previous
        </Button>
        <Button
          className="sm"
          disabled={q.data?.length !== 100}
          onClick={() => page(offset + 100)}
        >
          Next
        </Button>
      </div>

      {ids.length > 0 && (
        <div className="panel pad mt-4">
          <div className="bar wrap mb-2">
            <h2 className="grow mb-0">
              {ids.length} selected · Optional local MCP exposure
            </h2>
            <Button className="sm" variant="ghost" onClick={() => share([])}>
              Clear selection
            </Button>
          </div>
          <p className="mb-2">
            Run this stdio server manually to share only the selected notes with
            a trusted local MCP client.
          </p>
          <pre>{command}</pre>
          <div className="bar mt-2">
            <CopyButton value={command} label="Copy command" />
          </div>
        </div>
      )}

      {view && (
        <Modal
          title={
            view.kind[0].toUpperCase() +
            view.kind.slice(1) +
            " · " +
            date(view.updated_ms)
          }
          close={() => inspect(undefined)}
        >
          <p
            className="whitespace-pre-wrap article"
            style={{ color: "var(--text)" }}
          >
            {view.body}
          </p>
          <div className="actions">
            <CopyButton value={view.body} />
            <Button
              variant="primary"
              onClick={() => {
                open(view);
                inspect(undefined);
              }}
            >
              Edit entry
            </Button>
          </div>
        </Modal>
      )}

      {note && (
        <Modal
          title={
            ask ? "Delete this entry?" : note.id ? "Edit entry" : "New entry"
          }
          close={close}
        >
          {ask ? (
            <>
              <pre>{note.body}</pre>
              <p className="mt-2">
                Deletes this note from local project memory. External backups or
                previously shared copies remain.
              </p>
              <div className="actions">
                <Button disabled={busy} onClick={() => confirm(false)}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  disabled={busy}
                  onClick={() => save(true)}
                >
                  <Trash2 />
                  Confirm delete
                </Button>
              </div>
            </>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save(false);
              }}
            >
              <label>
                Category
                <Choice
                  value={note.kind}
                  onChange={(e) => edit({ ...note, kind: e.target.value })}
                >
                  {kinds.map((k) => (
                    <option key={k} value={k}>
                      {k[0].toUpperCase() + k.slice(1)}
                    </option>
                  ))}
                </Choice>
              </label>
              <label>
                Entry
                <textarea
                  className="noteBody"
                  placeholder="What should the next session remember?"
                  value={note.body}
                  onChange={(e) => edit({ ...note, body: e.target.value })}
                />
              </label>
              {note.body && !valid && (
                <p role="alert" className="bad">
                  Enter 1–4,096 UTF-8 bytes.
                </p>
              )}
              <p className="tabular-nums">
                {encoder.encode(note.body ?? "").length} / 4096 bytes · Stored
                locally on this device only.
              </p>
              <div className="actions">
                {note.id && (
                  <Button
                    type="button"
                    variant="danger"
                    onClick={() => confirm(true)}
                  >
                    Delete
                  </Button>
                )}
                <Button type="button" onClick={close}>
                  Cancel
                </Button>
                <Button variant="primary" disabled={busy || !valid}>
                  {busy ? "Saving…" : "Save entry"}
                </Button>
              </div>
            </form>
          )}
        </Modal>
      )}
    </>
  );
}
