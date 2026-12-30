import {
  GitBranch,
  GitCommitHorizontal,
  ExternalLink,
  FileCode2,
  FolderOpen,
  History,
} from "lucide-react";
import {
  Button,
  Empty,
  Header,
  Refresh,
  Status,
  StatusIndicator,
  act,
  date,
  useData,
  type PageProps,
} from "./ui";
import { sessionName } from "./Switchers";
import { projectName } from "./Projects";

type GitChange = {
  path: string;
  index: string;
  worktree: string;
  status: string;
};
type GitCommit = {
  hash: string;
  short: string;
  subject: string;
  author: string;
  at_ms: number;
};
type GitBranchInfo = {
  name: string;
  commit: string;
  at_ms: number;
  current: boolean;
};
type GitRemote = {
  name: string;
  url: string;
  github: string | null;
};
type GitData = {
  available: boolean;
  reason?: string;
  head?: string | null;
  branch?: string | null;
  detached?: boolean;
  changes?: GitChange[];
  commits?: GitCommit[];
  branches?: GitBranchInfo[];
  remotes?: GitRemote[];
  github_url?: string | null;
};

export default function Git({ home, root, select }: PageProps) {
  const q = useData<GitData>("gitOverview", { root }, !!root);
  const d = q.data;
  const projectSessions = home.sessions.filter((s) => s.root === root);

  if (!root) {
    return (
      <>
        <Header title="Git" sub="Read-only local repository tracking" />
        <div className="panel">
          <Empty
            title="No project selected"
            description="Select a project folder to inspect its branch, commits, working tree, and related recording sessions."
            icon={GitBranch}
          />
        </div>
      </>
    );
  }

  return (
    <>
      <Header
        title="Git"
        sub={`${projectName(home, root)} · Read-only local repository inspection`}
      >
        {d?.github_url && (
          <Button
            onClick={() => void act("openExternal", { url: d.github_url })}
          >
            <ExternalLink />
            Open on GitHub
          </Button>
        )}
        <Button
          variant="ghost"
          onClick={() => void act("openFolder", { path: root })}
        >
          <FolderOpen />
          Explorer
        </Button>
        <Refresh busy={q.isFetching} run={() => q.refetch()} />
      </Header>

      <Status query={q} skeletonRows={5} />

      {d && !d.available && (
        <div className="panel">
          <Empty
            title="Git repository unavailable"
            description={
              d.reason ??
              "This folder does not contain a readable local Git repository. Local recording continues to work normally."
            }
            icon={GitBranch}
          />
        </div>
      )}

      {d && d.available && (
        <div className="stack">
          <div className="signals">
            <div>
              <small>Current branch</small>
              <b className="mono" style={{ fontSize: 15 }}>
                {d.detached
                  ? "Detached HEAD"
                  : d.branch ?? "Unknown"}
              </b>
            </div>
            <div>
              <small>HEAD commit</small>
              <b className="mono" style={{ fontSize: 15 }}>
                {d.head ? d.head.slice(0, 8) : "None"}
              </b>
            </div>
            <div>
              <small>Working tree</small>
              <b className="tabular-nums">
                {d.changes?.length ?? 0}{" "}
                {(d.changes?.length ?? 0) === 1 ? "change" : "changes"}
              </b>
            </div>
            <div>
              <small>Branches</small>
              <b className="tabular-nums">{d.branches?.length ?? 0}</b>
            </div>
          </div>

          <div className="gitGrid">
            <section className="panel">
              <div className="sectionHeader">
                <FileCode2 />
                <span>Working tree</span>
                <small className="tabular-nums">
                  {d.changes?.length ?? 0}
                </small>
              </div>
              {d.changes && d.changes.length > 0 ? (
                d.changes.slice(0, 60).map((c) => (
                  <div className="row" key={c.path}>
                    <code className="grow truncate" title={c.path}>
                      {c.path}
                    </code>
                    <StatusIndicator
                      tone={
                        c.status === "deleted"
                          ? "bad"
                          : c.status === "added" || c.status === "untracked"
                            ? "good"
                            : "amber"
                      }
                      label={c.status}
                    />
                  </div>
                ))
              ) : (
                <p className="pad muted">Working tree is clean.</p>
              )}
            </section>

            <section className="panel">
              <div className="sectionHeader">
                <GitBranch />
                <span>Local branches</span>
                <small className="tabular-nums">
                  {d.branches?.length ?? 0}
                </small>
              </div>
              {d.branches && d.branches.length > 0 ? (
                d.branches.map((b) => {
                  const matchedSessions = projectSessions.filter(
                    (s) => s.branch === b.name,
                  );
                  return (
                    <div className="row" key={b.name}>
                      <GitBranch
                        style={{
                          width: 14,
                          height: 14,
                          color: b.current ? "var(--orange)" : "var(--muted)",
                        }}
                      />
                      <div className="grow min-w-0">
                        <strong className="mono truncate block" style={{ fontSize: 12 }}>
                          {b.name}
                        </strong>
                        <p className="tabular-nums" style={{ fontSize: 11.5 }}>
                          {b.commit} · {matchedSessions.length}{" "}
                          {matchedSessions.length === 1 ? "session" : "sessions"}
                        </p>
                      </div>
                      {b.current && (
                        <StatusIndicator tone="accent" label="Current" />
                      )}
                    </div>
                  );
                })
              ) : (
                <p className="pad muted">No local branches found.</p>
              )}
            </section>
          </div>

          <section className="panel">
            <div className="sectionHeader">
              <GitCommitHorizontal />
              <span>Recent commits</span>
              <small className="tabular-nums">{d.commits?.length ?? 0}</small>
            </div>
            {d.commits && d.commits.length > 0 ? (
              d.commits.map((c) => {
                const linked = projectSessions.filter(
                  (s) => s.head && s.head.startsWith(c.short),
                );
                return (
                  <div className="row" key={c.hash}>
                    <code className="muted" style={{ flexShrink: 0 }}>
                      {c.short}
                    </code>
                    <div className="grow min-w-0">
                      <strong className="block truncate">{c.subject}</strong>
                      <p className="truncate">
                        {c.author} · {date(c.at_ms)}
                      </p>
                    </div>
                    {linked.length > 0 && (
                      <Button
                        className="sm"
                        variant="ghost"
                        onClick={() => select(linked[0], "/overview")}
                      >
                        <History />
                        {sessionName(home, linked[0])}
                      </Button>
                    )}
                  </div>
                );
              })
            ) : (
              <p className="pad muted">No commits recorded yet.</p>
            )}
          </section>

          {d.remotes && d.remotes.length > 0 && (
            <section className="panel">
              <div className="sectionHeader">
                <ExternalLink />
                <span>Remotes</span>
              </div>
              {d.remotes.map((r) => (
                <div className="row" key={r.name}>
                  <strong style={{ minWidth: 72 }}>{r.name}</strong>
                  <code className="grow truncate muted">{r.url}</code>
                  {r.github && (
                    <Button
                      className="sm"
                      variant="ghost"
                      onClick={() =>
                        void act("openExternal", { url: r.github })
                      }
                    >
                      <ExternalLink />
                      GitHub
                    </Button>
                  )}
                </div>
              ))}
            </section>
          )}

          <p className="infoNote">
            BlackBox Recorder uses read-only Git operations and never commits,
            pushes, switches, or modifies branches. Remote GitHub CI / PR status
            is not fetched automatically.
          </p>
        </div>
      )}
    </>
  );
}
