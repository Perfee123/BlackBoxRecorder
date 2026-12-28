import { Choice } from "./ui";
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Plus, BookOpen } from "lucide-react";
import {
  Button,
  Header,
  Status,
  Modal,
  Empty,
  act,
  CopyButton,
  useDebounced,
  date,
  useData,
  type PageProps,
} from "./ui";
type Note = { id: string; kind: string; body: string; updated_ms: number };
const encoder = new TextEncoder();
const kinds = ["lesson", "approach", "restriction", "fix", "error"];
export default function Memory({ session: s, home }: PageProps) {
  const sid = s!.id,
    nav = useNavigate();
  const [params] = useSearchParams();
  const [search, find] = useState(params.get("search") ?? ""),
    [view, inspect] = useState<Note>(),
    [offset, page] = useState(0),
    [note, edit] = useState<Partial<Note>>(),
    [ask, confirm] = useState(false),
    [ids, share] = useState<string[]>([]);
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
      share([]);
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
          share([]);
        },
      );
    } finally {
      work(false);
    }
  }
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
        sub="Private lessons for this recorded directory"
      >
        <Button variant="primary" onClick={() => open({})}>
          <Plus />
          New entry
        </Button>
      </Header>
      <input
        type="search"
        className="w-full mb-4"
        placeholder="Search categories and lessons"
        value={search}
        onChange={(e) => {
          find(e.target.value);
          page(0);
        }}
      />
      <Status query={q} />
      {q.data?.length === 0 ? (
        <Empty title={search ? "No matching entries" : "No project memory yet"}>
          <p>
            Save a lesson, decision or constraint to reference across sessions.
          </p>
        </Empty>
      ) : (
        <div className="panel notebook">
          <div className="row tableHead">
            <BookOpen /> <span className="grow">Project notes</span>{" "}
            <span className="mr-14">Last updated</span>
          </div>
          {q.data?.map((n) => (
            <div key={n.id} className="row">
              <input
                aria-label={"Select for MCP " + n.id}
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

              <button
                className="text-left grow min-w-0"
                onClick={() => inspect(n)}
              >
                <strong className={"badge capitalize " + n.kind}>
                  {n.kind}
                </strong>
                <p className="line-clamp-2">{n.body}</p>
              </button>
              <small>{date(n.updated_ms)}</small>
              <Button variant="ghost" onClick={() => open(n)}>
                Edit
              </Button>
            </div>
          ))}
        </div>
      )}
      <div className="actions">
        <Button disabled={offset === 0} onClick={() => page(offset - 100)}>
          Previous
        </Button>
        <Button
          disabled={q.data?.length !== 100}
          onClick={() => page(offset + 100)}
        >
          Next
        </Button>
        <Button onClick={() => nav("/flight")}>Inspect session evidence</Button>
      </div>
      {ids.length > 0 && (
        <div className="panel pad mt-4">
          <h2>Optional MCP exposure · {ids.length} selected</h2>
          <p>
            Review selected notes first. Running this command as a stdio server
            lets clients read these notes and subsequent edits. Disconnect the
            client to stop sharing.
          </p>
          <pre>{command}</pre>
          <CopyButton value={command} label="Copy command" />
        </div>
      )}
      {view && (
        <Modal
          title={view.kind + " · " + date(view.updated_ms)}
          close={() => inspect(undefined)}
        >
          <p className="whitespace-pre-wrap article">{view.body}</p>
          <div className="actions">
            <CopyButton value={view.body} />
            <Button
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
              <p>Existing backups and client copies remain.</p>
              <div className="actions">
                <Button disabled={busy} onClick={() => confirm(false)}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  disabled={busy}
                  onClick={() => save(true)}
                >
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
                    <option key={k}>{k}</option>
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
                <p role="alert">Enter 1–4,096 UTF-8 bytes.</p>
              )}
              <p>
                {encoder.encode(note.body ?? "").length} / 4096 bytes · Keep
                secrets out of project memory. Include event IDs or checkpoint
                references when useful.
              </p>
              <div className="actions">
                {note.id && (
                  <Button
                    type="button"
                    variant="danger"
                    onClick={() => confirm(true)}
                  >
                    Delete…
                  </Button>
                )}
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
