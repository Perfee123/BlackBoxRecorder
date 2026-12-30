import ShortcutManager, { binding } from "./Shortcuts";
import {
  BookOpen,
  Keyboard,
  LifeBuoy,
  Radio,
  FileClock,
  Workflow,
  FolderOpen,
  MessageSquareWarning,
  ShieldCheck,
} from "lucide-react";
import { settingsSections, settingsPath } from "./sections";
import { ExternalLink, ChevronRight } from "lucide-react";
import { Choice } from "./ui";
import { useState } from "react";
import { CleanupButton } from "./History";
import { useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { isEnabled, enable, disable } from "@tauri-apps/plugin-autostart";
import {
  Button,
  Header,
  Row,
  Modal,
  Toggle,
  Status,
  Json,
  act,
  CopyButton,
  bytes,
  error,
  profiles,
  useData,
  usePrefs,
  type PageProps,
} from "./ui";
type Usage = {
  sessions: number;
  reusable_bytes: number;
  database_bytes: number;
  wal_bytes: number;
  blob_bytes: number;
  keep_days: number | null;
};
export default function Settings({ home, session, roots, open }: PageProps) {
  const loc = useLocation(),
    nav = useNavigate(),
    p = usePrefs(),
    set = p.set;
  const [ask, confirm] = useState(false),
    [askReset, setAskReset] = useState(false),
    [details, inspect] = useState<unknown>();
  const exclusions = useData<string[]>("exclusions");
  const updateCapture = (change: Partial<typeof p.recording>) =>
    set({ recording: { ...p.recording, ...change } });
  const storage = useData<Usage>("usage"),
    d = storage.data;
  const startup = useQuery({ queryKey: ["startup"], queryFn: isEnabled });
  const [search, setSearch] = useState("");
  const sections = settingsSections.map((x) => x[0]);
  const matches = settingsSections.filter(([name, , keywords]) =>
    (name + " " + keywords).toLowerCase().includes(search.toLowerCase()),
  );
  const chosen =
    loc.pathname === "/about"
      ? "About"
      : loc.pathname === "/help"
        ? "Help"
        : (sections.find((s) =>
            s.toLowerCase().startsWith(loc.hash.slice(1)),
          ) ?? "General");
  const selected =
    chosen === "Help" || !search || matches.some(([name]) => chosen === name)
      ? chosen
      : matches[0]?.[0];
  const [article, read] = useState<number>();
  const about = (
    <div className="productInfo">
      <img className="mx-auto mb-4 w-20" src="/bbr.png" alt="" />
      <h1>BlackBox Recorder</h1>
      <p>The open-source flight recorder for AI-assisted development.</p>
      <p>Version {home.version} · MIT · © 2026 Perfee</p>
      <p>{home.build}</p>
      <div className="bar justify-center mt-4 wrap">
        <Button onClick={() => act("repository")}>
          <ExternalLink />
          GitHub repository
        </Button>
        <CopyButton
          value="https://github.com/Perfee123/BlackBoxRecorder"
          label="Copy link"
        />
      </div>
    </div>
  );
  if (loc.pathname === "/about") return about;
  const topics = [
    [
      "Getting started",
      FolderOpen,
      "Choose a project, record a session and inspect the first change.",
      "Press " +
        binding("add") +
        " to select a trusted folder outside the recording store. Check exclusions and start a recording. Edit a file and inspect its entry in Flight Recorder. Stop to finish the final scan.",
      "/projects",
    ],
    [
      "Trace a change",
      Radio,
      "Search the event stream and follow recorded evidence.",
      "Filter by category, path, tool or #event ID. Click an event for its timestamp, source and related evidence. Pause freezes the view while recording continues. File activity alone cannot identify its author.",
      "/flight",
    ],
    [
      "Recover a file",
      FileClock,
      "Compare snapshots and roll back safely.",
      "Include file contents when creating a checkpoint. Stop other writers before restoring. Choose a stored path, preview replacements and review conflicts. Inspect Journal after a partial batch. Review a safety copy to undo a replacement.",
      "/recovery",
    ],
    [
      "Agents and MCP",
      Workflow,
      "Understand what each integration can report.",
      "Use AI Agents to check launcher and configuration evidence. Connect a supported hook or import selected JSONL. MCP Manager sees calls routed through the BBR gateway. Inspect configurations and approve trusted executables separately.",
      "/agents",
    ],
    [
      "Review a session",
      ShieldCheck,
      "Read findings, checks and proof of work.",
      "Guardian shows recorded evidence and policy exceptions. Bind rules only on live sessions. Verification checks compare exact arguments. A retrospective report cannot block external actions.",
      "/guardian",
    ],
    [
      "Keyboard shortcuts",
      Keyboard,
      "Search bindings and customize supported commands.",
      "Use " +
        binding("palette") +
        " for search, " +
        binding("project") +
        " to switch projects, " +
        binding("history") +
        " for recording history and " +
        binding("sidebar") +
        " for the sidebar. Escape closes dialogs.",
      "/settings#keyboard",
    ],
    [
      "Troubleshooting",
      LifeBuoy,
      "Check storage, Git availability and missing data.",
      "Run diagnostics against this store. Verify the Windows profile and BLACKBOX_DATA_DIR. Missing events can indicate exclusions or an inactive recording. Hash-only checkpoints cannot restore contents. Check the journal before retrying a failed restore.",
      "/settings#advanced",
    ],
    [
      "Documentation",
      BookOpen,
      "Read the desktop and CLI guides.",
      "The repository includes a Windows desktop guide, command reference, integration examples and the security model. Remove private file paths, tokens and evidence before reporting an issue.",
      "docs",
    ],
  ] as const;
  const topic = article === undefined ? undefined : topics[article];
  if (selected === "Help")
    return (
      <>
        <Header title="Help">
          <Button onClick={() => nav("/settings#advanced")}>
            Diagnostics <ChevronRight />
          </Button>
        </Header>
        <input
          type="search"
          className="w-full"
          placeholder="Search topics and troubleshooting"
          aria-label="Search help"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="helpGrid">
          {topics.map(
            ([label, Icon, hint, body], i) =>
              (label + hint + body)
                .toLowerCase()
                .includes(search.toLowerCase()) && (
                <button key={label} onClick={() => read(i)}>
                  <Icon />
                  <div>
                    <strong>{label}</strong>
                    <p>{hint}</p>
                  </div>
                  <ChevronRight />
                </button>
              ),
          )}
          <p className="only">No matching articles.</p>
        </div>
        <div className="bar wrap mt-5">
          <Button onClick={() => act("repository")}>
            <ExternalLink />
            Repository
          </Button>
          <Button onClick={() => act("repository", { page: "issues" })}>
            <MessageSquareWarning />
            Report an issue
          </Button>
          <CopyButton
            value={'bbr --data-dir "' + home.directory + '" doctor'}
            label="Copy diagnostic command"
          />
        </div>
        {topic && (
          <Modal title={topic[0]} close={() => read(undefined)}>
            <p className="article">{topic[3]}</p>
            {topic[4] === "/guardian" && session && (
              <CopyButton
                value={"bbr verify " + session.id + " -- cargo test"}
                label="Copy example check"
              />
            )}
            <div className="actions">
              <Button
                variant="primary"
                onClick={() => {
                  read(undefined);
                  if (topic[4] === "docs")
                    void act("repository", { page: "docs" });
                  else nav(topic[4]);
                }}
              >
                {topic[4] === "docs" ? "Open documentation" : "Go to workspace"}{" "}
                <ChevronRight />
              </Button>
            </div>
          </Modal>
        )}
      </>
    );
  return (
    <>
      <Header title="Settings" />
      <div className="settings system">
        <div className="tabs preferences">
          <input
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {matches.map(([s, Icon]) => (
            <button
              key={s}
              className={selected === s ? "selected" : ""}
              onClick={() => nav(settingsPath(s))}
            >
              <Icon />
              {s}
            </button>
          ))}
        </div>
        <section className="grow min-w-0">
          <div className="prefHeading">
            <h2>{selected ?? "No matching settings"}</h2>
            <p>
              {
                (
                  {
                    General:
                      "Control when BlackBox Recorder starts and what happens when you close the window.",
                    Appearance: "Customize the workspace on this device.",
                    Projects:
                      "Manage local directories and their recording defaults.",
                    Recording: "Defaults for new projects and live timelines.",
                    Storage:
                      "Check disk use and preview retention changes before deleting recordings.",
                    "Keyboard Shortcuts":
                      "Select a binding to change it. Shortcuts apply while the app is focused.",
                    MCP: "Choose what the gateway records on future connections.",
                    Guardian:
                      "Set your review preferences and manage live rules per session.",
                    "Privacy & Security":
                      "Review protection for this Windows account.",
                    Advanced: "Inspect the recorder and storage environment.",
                    "AI Agents": "Set a default label for new projects.",
                    Notifications:
                      "Choose which recording events appear on your desktop.",
                    "Checkpoints and Recovery":
                      "Choose what snapshots store and how comparisons open.",
                  } as Record<string, string>
                )[selected ?? ""]
              }
            </p>
          </div>
          <div className="panel">
            {selected === "General" && (
              <>
                <Status query={startup} />
                <Row
                  label="Launch at sign-in"
                  hint="Opens the desktop without starting a recording."
                >
                  {startup.data !== undefined && (
                    <Toggle
                      label="Launch at sign-in"
                      value={startup.data}
                      set={(v) =>
                        (v ? enable() : disable()).then(
                          () => startup.refetch(),
                          error,
                        )
                      }
                    />
                  )}
                </Row>
                <Row
                  label="Keep recording in the tray"
                  hint="When off, closing stops the desktop recording after a final scan."
                >
                  <Toggle
                    label="Keep recording in the tray"
                    value={p.background}
                    set={(background) => set({ background })}
                  />
                </Row>
                <Row
                  label="Restore last project"
                  hint="Reopen the most recently selected project on launch."
                >
                  <Toggle
                    label="Restore last project"
                    value={p.restoreLastProject}
                    set={(restoreLastProject) => set({ restoreLastProject })}
                  />
                </Row>
                <Row
                  label="Restore last workspace"
                  hint="Return to the last visited view instead of Overview."
                >
                  <Toggle
                    label="Restore last workspace"
                    value={p.restoreLastWorkspace}
                    set={(restoreLastWorkspace) => set({ restoreLastWorkspace })}
                  />
                </Row>
                <Row
                  label="Confirm before exiting"
                  hint="Ask for confirmation when closing with an active recording."
                >
                  <Toggle
                    label="Confirm before exiting"
                    value={p.confirmExit}
                    set={(confirmExit) => set({ confirmExit })}
                  />
                </Row>
              </>
            )}
            {selected === "Appearance" && (
              <>
                <div className="themePicker">
                  {["system", "light", "dark"].map((theme) => (
                    <button
                      key={theme}
                      aria-pressed={theme === p.theme}
                      onClick={() => set({ theme })}
                    >
                      <span className={"themeSample " + theme}>
                        <i />
                        <i />
                        <i />
                      </span>
                      {theme[0].toUpperCase() + theme.slice(1)}
                    </button>
                  ))}
                </div>
                <Row label="Interface density">
                  <div className="segments">
                    {["compact", "comfortable"].map((density) => (
                      <button
                        aria-pressed={p.density === density}
                        key={density}
                        onClick={() => set({ density })}
                      >
                        {density[0].toUpperCase() + density.slice(1)}
                      </button>
                    ))}
                  </div>
                </Row>
                <Row
                  label="Reduce motion"
                  hint="Windows reduced motion is always respected."
                >
                  <Toggle
                    label="Reduce motion"
                    value={!p.motion}
                    set={(value) => set({ motion: !value })}
                  />
                </Row>
                <Row label="Events per page">
                  <Choice
                    aria-label="Default events per page"
                    value={p.pageSize}
                    onChange={(e) => set({ pageSize: Number(e.target.value) })}
                  >
                    {[25, 50, 100, 200].map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </Choice>
                </Row>
                <Row
                  label="Native Windows title bar"
                  hint="Use standard controls and Windows snap layouts."
                >
                  <Toggle
                    label="Native Windows title bar"
                    value={p.native}
                    set={(native) => set({ native })}
                  />
                </Row>
                <Row label="Interface font size">
                  <div className="segments">
                    {(["small", "normal", "large"] as const).map((sz) => (
                      <button
                        aria-pressed={p.fontSize === sz}
                        key={sz}
                        onClick={() => set({ fontSize: sz })}
                      >
                        {sz[0].toUpperCase() + sz.slice(1)}
                      </button>
                    ))}
                  </div>
                </Row>
                <Row label="Code font size">
                  <div className="segments">
                    {(["small", "normal", "large"] as const).map((sz) => (
                      <button
                        aria-pressed={p.codeSize === sz}
                        key={sz}
                        onClick={() => set({ codeSize: sz })}
                      >
                        {sz[0].toUpperCase() + sz.slice(1)}
                      </button>
                    ))}
                  </div>
                </Row>
                <Row label="Line numbers in code viewers">
                  <Toggle
                    label="Line numbers in code viewers"
                    value={p.lineNumbers}
                    set={(lineNumbers) => set({ lineNumbers })}
                  />
                </Row>
                <Row label="Word wrap in code viewers">
                  <Toggle
                    label="Word wrap in code viewers"
                    value={p.wrapCode}
                    set={(wrapCode) => set({ wrapCode })}
                  />
                </Row>
              </>
            )}
            {selected === "Projects" && (
              <>
                <Row
                  label={roots.length + " registered projects"}
                  hint="Manage names, icons, labels and recording exclusions on this device."
                >
                  <Button onClick={() => nav("/projects")}>Manage</Button>
                  <Button onClick={open}>Add project</Button>
                </Row>
              </>
            )}
            {selected === "Checkpoints and Recovery" && (
              <>
                <Row
                  label="Include contents by default"
                  hint="Preselect file capture in the checkpoint dialog. Review each snapshot before saving."
                >
                  <Toggle
                    label="Include contents by default"
                    value={p.checkpointContents}
                    set={(checkpointContents) => set({ checkpointContents })}
                  />
                </Row>
                <Row
                  label="Automatic checkpoints" hint="For new recordings. Blocking pre-tool hooks can capture before execution. Streams capture when a start event arrives.">
                  <select aria-label="Automatic checkpoint type" value={String(p.recording.snapshot)} onChange={e=>updateCapture({snapshot:e.target.value==="true"})}>
                    <option value="false">Hashes only</option>
                    <option value="true">Include file contents</option>
                  </select>
                </Row>
                {Object.entries({start:"At recording start",end:"At recording end",before_edit:"Before supported edits",changes:"After a batch of file changes",before_verify:"Before verification",passed:"After verification passes"}).map(([key,label]) =>
                  <Row key={key} label={label}>
                    <Toggle label={label} value={p.recording.triggers.includes(key)} set={on=>updateCapture({triggers:on?[...p.recording.triggers,key]:p.recording.triggers.filter(v=>v!==key)})}/>
                  </Row>)}
                <Row label="Checkpoint interval">
                  <select aria-label="Interval" value={p.recording.interval_seconds} onChange={e=>updateCapture({interval_seconds:Number(e.target.value)})}>
                    <option value={0}>Off</option>
                    {[1,5,15,30,60].map(n=><option key={n} value={n*60}>{n} min</option>)}
                  </select>
                </Row>
                <Row label="Keep automatic checkpoints per session" hint="Manual checkpoints are retained. Automatic snapshots use a 64 MiB capture limit and a 256 MiB store budget.">
                  <select aria-label="Keep automatic checkpoints" value={p.recording.keep} onChange={e=>updateCapture({keep:Number(e.target.value)})}>
                    {[5,10,20,50,100,200].map(n=><option key={n}>{n}</option>)}
                  </select>
                </Row>
                <Row
                  label="Hide unchanged files by default"
                  hint="Focus comparison views on modified, added, or deleted files."
                >
                  <Toggle
                    label="Hide unchanged files by default"
                    value={p.hideUnchanged}
                    set={(hideUnchanged) => set({ hideUnchanged })}
                  />
                </Row>
              </>
            )}
            {selected === "Recording" && (
              <>
                <Row
                  label="Extra exclusions"
                  hint="Comma-separated file or directory names. Each pattern can use one * wildcard and matches any depth, ignoring case."
                >
                  <input
                    aria-label="Extra exclusions"
                    value={p.exclude}
                    onChange={(e) => set({ exclude: e.target.value })}
                  />
                </Row>
                <details className="pad">
                  <summary>Built-in exclusions for monitoring and snapshots</summary>
                  <p>These protect common secrets and skip generated content. Add project-specific exclusions for sensitive files.</p>
                  <code>{exclusions.data?.join(", ")}</code>
                </details>
                <Row label="Command and tool previews" hint="Applies to new sessions. Saves redacted commands, arguments, tool responses and output per field. Redaction can miss secrets.">
                  <select aria-label="Capture limit" value={p.recording.output_bytes} onChange={e => updateCapture({output_bytes:Number(e.target.value)})}>
                    <option value={0}>Metadata only</option>
                    {[512,2048,4096,8192].map(n=><option key={n} value={n}>{n} bytes</option>)}
                  </select>
                </Row>
                <Row label="Follow live events">
                  <Toggle
                    label="Follow live events"
                    value={p.auto}
                    set={(auto) => set({ auto })}
                  />
                </Row>
                <Row
                  label="Default session name prefix"
                  hint="Leave blank to use the project name."
                >
                  <input
                    aria-label="Default session name prefix"
                    placeholder="Project name"
                    value={p.defaultSessionPrefix}
                    onChange={(e) =>
                      set({ defaultSessionPrefix: e.target.value })
                    }
                  />
                </Row>
              </>
            )}
            {selected === "AI Agents" && (
              <>
                <Row
                  label="Agent integrations"
                  hint="Check launcher and activity evidence."
                >
                  <Button onClick={() => nav("/agents")}>Manage</Button>
                </Row>
                <Row
                  label="Default client label"
                  hint="Labels do not connect a client."
                >
                  <Choice
                    aria-label="Default client label"
                    value={p.client}
                    onChange={(e) => set({ client: e.target.value })}
                  >
                    {Object.entries(profiles).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </Choice>
                </Row>
              </>
            )}
            {selected === "Guardian" && (
              <>
                <Row label="Initial findings filter">
                  <Choice
                    aria-label="Initial findings filter"
                    value={p.severity}
                    onChange={(e) => set({ severity: e.target.value })}
                  >
                    <option value="">All severities</option>
                    {["high", "warning", "info", "unrated"].map((k) => (
                      <option key={k} value={k}>
                        {k[0].toUpperCase() + k.slice(1)}
                      </option>
                    ))}
                  </Choice>
                </Row>
                <Row
                  label="Session contract"
                  hint="Review detection rules and live pre-action support."
                >
                  <Button onClick={() => nav("/guardian")}>
                    Open Guardian
                  </Button>
                </Row>
              </>
            )}
            {selected === "MCP" && (
              <Row
                label="Capture payloads"
                hint="For new desktop gateway connections. May store sensitive data."
              >
                <Toggle
                  label="Capture payloads"
                  value={p.payloads}
                  set={(payloads) => set({ payloads })}
                />
              </Row>
            )}
            {selected === "Storage" && (
              <>
                <Status query={storage} />
                <Row label="Local store" hint={home.directory} />
                {d && (
                  <>
                    <Row label="Sessions">{d.sessions}</Row>
                    {d.keep_days != null && (
                      <Row label="Closed recordings">
                        <CleanupButton />
                      </Row>
                    )}
                    <Row label="Reusable database space">
                      {bytes(d.reusable_bytes)}
                    </Row>
                    <Row label="Database">{bytes(d.database_bytes)}</Row>
                    <Row label="Write-ahead log">{bytes(d.wal_bytes)}</Row>
                    <Row label="Snapshots and safety copies">
                      {bytes(d.blob_bytes)}
                    </Row>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void act(
                          "retention",
                          {
                            days: Number(
                              new FormData(e.currentTarget).get("days"),
                            ),
                          },
                          "Retention updated",
                        );
                      }}
                    >
                      <Row
                        label="Retention in days"
                        hint="0 keeps all sessions. Save a limit to preview cleanup here."
                      >
                        <input
                          aria-label="Retention days"
                          type="number"
                          required
                          name="days"
                          min={0}
                          max={36500}
                          defaultValue={d.keep_days ?? 0}
                        />
                        <Button>Save</Button>
                      </Row>
                    </form>
                  </>
                )}
              </>
            )}
            {selected === "Privacy & Security" && (
              <>
                <Row
                  label={
                    home.protected
                      ? "Sensitive recordings protected"
                      : "Plaintext store"
                  }
                  hint={
                    home.protected
                      ? "Stored file contents and sensitive fields are protected for this Windows account. Paths, activity and timing remain visible."
                      : "Back up the entire store, including its WAL, and stop all writers before converting sensitive fields."
                  }
                >
                  {!home.protected && (
                    <Button onClick={() => confirm(true)}>Migrate</Button>
                  )}
                </Row>
                <Row label="Local storage" hint={home.directory} />
                <Row
                  label="Telemetry off"
                  hint="Files are only captured in content snapshots. MCP payload recording is optional. Review exports before sharing."
                />
              </>
            )}
            {selected === "Notifications" && (
              <>
                <Row
                  label="Recording notifications"
                  hint="Show native desktop start and stop notifications."
                >
                  <Toggle
                    label="Recording notifications"
                    value={p.notifications}
                    set={(notifications) => set({ notifications })}
                  />
                </Row>
                <Row label="Guardian findings">
                  <Toggle
                    label="Guardian findings"
                    value={p.notifyFindings}
                    set={(notifyFindings) => set({ notifyFindings })}
                  />
                </Row>
                <Row label="Verification failures">
                  <Toggle
                    label="Verification failures"
                    value={p.notifyFailures}
                    set={(notifyFailures) => set({ notifyFailures })}
                  />
                </Row>
                <Row label="MCP errors">
                  <Toggle
                    label="MCP errors"
                    value={p.notifyMcpErrors}
                    set={(notifyMcpErrors) => set({ notifyMcpErrors })}
                  />
                </Row>
                <Row label="Recovery operations">
                  <Toggle
                    label="Recovery operations"
                    value={p.notifyRecovery}
                    set={(notifyRecovery) => set({ notifyRecovery })}
                  />
                </Row>
                <Row label="Storage warnings">
                  <Toggle
                    label="Storage warnings"
                    value={p.notifyStorage}
                    set={(notifyStorage) => set({ notifyStorage })}
                  />
                </Row>
              </>
            )}
            {selected === "Keyboard Shortcuts" && <ShortcutManager />}
            {selected === "Advanced" && (
              <>
                <Row
                  label="Diagnostics"
                  hint="Check database integrity, WAL status, and Git availability."
                >
                  <Button onClick={() => act("doctor", {}, undefined, inspect)}>
                    Run check
                  </Button>
                </Row>
                <Row
                  label="Data &amp; logs folder"
                  hint={home.directory}
                >
                  <Button onClick={() => act("openLogs")}>
                    Open folder
                  </Button>
                </Row>
                <Row
                  label="Reset preferences"
                  hint="Restores default appearance, layout, and notification settings. Recordings and projects are untouched."
                >
                  <Button
                    variant="danger"
                    onClick={() => setAskReset(true)}
                  >
                    Reset defaults
                  </Button>
                </Row>
                {details !== undefined && <Json value={details} />}
              </>
            )}
            {selected === "About" && about}
          </div>
        </section>
      </div>
      {askReset && (
        <Modal
          title="Reset all preferences?"
          close={() => setAskReset(false)}
        >
          <p className="mb-3">
            Resets appearance, layout, shortcuts, and notification settings to
            their defaults. Your projects, recordings, checkpoints, and memory
            notes will NOT be deleted.
          </p>
          <div className="actions">
            <Button onClick={() => setAskReset(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                localStorage.removeItem("bbr.preferences.v1");
                window.location.reload();
              }}
            >
              Reset preferences
            </Button>
          </div>
        </Modal>
      )}
      {ask && (
        <Modal
          title="Encrypt sensitive recordings?"
          close={() => confirm(false)}
        >
          <p>
            This one-way migration needs space for another database-sized
            write-ahead log. Protect the backup and retain this Windows profile.
            Existing external copies remain plaintext.
          </p>
          <div className="actions">
            <Button onClick={() => confirm(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                confirm(false);
                void act("encrypt", { confirm: true }, "Migration completed");
              }}
            >
              I backed up · Encrypt
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
