import { Code } from "./SourceView";
import { conflict, shortcutKey, binding } from "./Shortcuts";
import { sessionName } from "./Switchers";
import { beforeEach, afterEach, vi, it, expect } from "vitest";
import {
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import App from "./main";
import { ReviewPlan } from "./Recovery";
import { attribution, subscribe } from "./Flight";
import { normalized, ProjectEditor } from "./Projects";
import { CopyButton, Refresh, cache, usePrefs, duration, bytes } from "./ui";

const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  off: vi.fn(),
  window: {
    show: vi.fn(),
    isMaximized: vi.fn(),
    onResized: vi.fn(),
    setDecorations: vi.fn(),
    minimize: vi.fn(),
    close: vi.fn(),
    toggleMaximize: vi.fn(),
  },
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => native.window,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: native.listen }));
const session = {
  id: "abc123",
  root: "C:/fixture",
  client: "generic",
  status: "running",
  started_ms: Date.now(),
  ended_ms: null,
};
const renderShell = (protectedStore = true) => {
  native.invoke.mockImplementation(async (_, { request }) => {
    switch (request.op) {
      case "home":
        return {
          sessions: [session],
          directory: "C:/store",
          protected: protectedStore,
        };
      case "summary":
        return {
          agents: [],
          minutes: [],
          step: 1000,
          end: Date.now(),
          files: 5,
          warnings: 0,
          calls: 0,
          total: 10,
          passed: 1,
          failed: 2,
        };
      case "contract":
        return {
          bound: false,
          rules: {
            version: 1,
            mode: "observe",
            response: "deny",
            protected: [],
            restricted: [],
            allowed: [],
            required: [],
          },
        };
      case "report":
        return {
          through_event: 9,
          violations: [],
          signals: [],
          errors: [],
          newly_recorded: 0,
        };
      case "validateRules":
        return request.rules;
      case "recovery":
        return {
          points: [
            {
              id: "backup",
              type: "safety",
              at_ms: session.started_ms,
              path: "note.txt",
            },
          ],
          truncated: false,
        };
      case "journal":
        return [
          {
            id: "batch",
            started_ms: session.started_ms,
            state: "applied",
            files: [
              {
                action: "replace",
                path: "note.txt",
                safety_point: "backup",
                state: "applied",
              },
            ],
          },
        ];
      case "points":
        return [];
      default:
        return null;
    }
  });
  return render(
    <QueryClientProvider client={cache}>
      <MemoryRouter>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = vi.fn();
  native.listen.mockResolvedValue(native.off);
  native.window.isMaximized.mockResolvedValue(false);
  native.window.onResized.mockResolvedValue(native.off);
  for (const fn of [
    native.window.show,
    native.window.close,
    native.window.setDecorations,
    native.window.toggleMaximize,
    native.window.minimize,
  ])
    fn.mockResolvedValue(undefined);
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
});
afterEach(() => {
  cleanup();
  cache.clear();
  usePrefs.setState(usePrefs.getInitialState());
});
it("formats long durations and binary units", () => {
  expect(duration(360005000)).toBe("100:00:05");
  expect(bytes(1024)).toBe("1.0 KiB");
});
it("does not claim writer attribution", () => {
  expect(attribution("filesystem")).toBe("Filesystem observed");
  expect(attribution("codex_reported")).toBe("Client reported");
  expect(attribution("mcp_gateway")).toBe("Gateway observed");
});
it("reports plaintext protection and never auto-migrates", async () => {
  renderShell(false);
  expect(await screen.findByText(/Review migration/)).toBeTruthy();
  expect(
    native.invoke.mock.calls.some((c) => c[1].request.op === "encrypt"),
  ).toBe(false);
});
it("connects custom chrome to native window methods", async () => {
  usePrefs.setState({ native: false });
  renderShell();
  await screen.findByRole("button", { name: "Stop recording" });
  for (const label of ["Minimize", "Maximize", "Close"])
    fireEvent.click(screen.getByRole("button", { name: label }));
  expect(native.window.close).toHaveBeenCalledOnce();
  expect(native.window.minimize).toHaveBeenCalledOnce();
  expect(native.window.toggleMaximize).toHaveBeenCalledOnce();
});
it("requires confirmation to stop a live session", async () => {
  renderShell();
  fireEvent.click(
    await screen.findByRole("button", { name: "Stop recording" }),
  );
  expect(native.invoke.mock.calls.some((c) => c[1].request.op === "stop")).toBe(
    false,
  );
  fireEvent.click(
    screen.getAllByRole("button", { name: "Stop recording" }).at(-1)!,
  );
  await waitFor(() =>
    expect(native.invoke).toHaveBeenCalledWith("workspace", {
      request: { op: "stop", sid: "abc123" },
    }),
  );
});
it("persists navigation preferences without recording contents", () => {
  usePrefs.getState().set({ theme: "dark", background: true, collapsed: true });
  const settings = JSON.parse(
    localStorage.getItem("bbr.preferences.v1")!,
  ).state;
  expect(settings).toMatchObject({
    theme: "dark",
    background: true,
    collapsed: true,
  });
  expect(settings).not.toHaveProperty("key");
});
it("unsubscribes from live updates without stopping recording", async () => {
  native.invoke.mockResolvedValue(null);
  const stop = subscribe("fixture");
  await waitFor(() => expect(native.invoke).toHaveBeenCalled());
  stop();
  await waitFor(() => expect(native.off).toHaveBeenCalled());
  expect(native.invoke.mock.calls.map((c) => c[1].request.op)).toEqual([
    "watch",
    "unwatch",
  ]);
});
it("requires independent authorization for replacement and parent creation", async () => {
  const apply = vi.fn().mockResolvedValue(undefined);
  const sample = { bytes: 5, text: "after", truncated: false };
  render(
    <ReviewPlan
      apply={apply}
      close={() => {}}
      plan={{
        token: "test",
        files: [
          {
            path: "README",
            current_hash: "a",
            snapshot_hash: "b",
            current: { ...sample, text: "prior" },
            snapshot: sample,
            action: "replace",
            needs_parents: true,
            conflict: true,
          },
        ],
      }}
    />,
  );
  const restore = screen.getByText("Restore selected files");
  expect(screen.getAllByText(/Conflict/).length).toBeGreaterThan(0);
  fireEvent.click(restore);
  fireEvent.click(screen.getByLabelText(/I reviewed/));
  fireEvent.click(restore);
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText(/Create missing/));
  fireEvent.click(restore);
  await waitFor(() => expect(apply).toHaveBeenCalledWith(true));
});
it("shows storage errors with retry instead of fake empty results", async () => {
  native.invoke.mockRejectedValue(new Error("probe failed"));
  render(
    <QueryClientProvider client={cache}>
      <MemoryRouter>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByText("Retry")).toBeTruthy();
});
it("blocks Windows aliases before registering a duplicate", async () => {
  expect(normalized("\\\\?\\C:\\FIXTURE\\")).toBe(normalized(session.root));
  native.invoke.mockResolvedValue("c:\\FIXTURE\\");
  render(
    <MemoryRouter>
      <ProjectEditor
        home={{ sessions: [session], directory: "store", protected: true }}
        roots={[session.root]}
        close={() => {}}
      />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText("Browse…"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(
    (screen.getByRole("button", { name: "Add project" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(native.invoke).toHaveBeenCalledTimes(1);
});
it("disables refresh until a read completes", async () => {
  let finish!: () => void;
  const read = new Promise<void>((ok) => (finish = ok));
  render(<Refresh run={() => read} />);
  const button = screen.getByRole("button") as HTMLButtonElement;
  fireEvent.click(button);
  expect(button.disabled).toBe(true);
  expect(button.querySelector(".spin")).toBeTruthy();
  finish();
  await waitFor(() => expect(button.disabled).toBe(false));
});
it("confirms clipboard success on the button", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  render(<CopyButton value="evidence" />);
  fireEvent.click(screen.getByRole("button"));
  expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
  expect(writeText).toHaveBeenCalledWith("evidence");
});
it("keeps recording controls off Settings and finds retention", async () => {
  renderShell();
  fireEvent.click(await screen.findByRole("link", { name: "Settings" }));
  fireEvent.change(
    await screen.findByRole("searchbox", { name: "Search settings" }),
    { target: { value: "retention" } },
  );
  expect(screen.getByText("Local store")).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Session" })).toBeNull();
});
it("refreshes the Guardian contract and report and validates edits before evaluation", async () => {
  renderShell();
  fireEvent.click(await screen.findByRole("link", { name: "Guardian" }));
  await screen.findByText(/Evidence reviewed/);
  const calls = (op: string) =>
    native.invoke.mock.calls
      .map((c) => c[1].request)
      .filter((r) => r.op === op);
  fireEvent.click(screen.getByText("Refresh"));
  await waitFor(() => expect(calls("report")).toHaveLength(2));
  expect(calls("contract")).toHaveLength(2);
  fireEvent.click(screen.getByText("Edit contract"));
  fireEvent.change(screen.getByLabelText("protected"), {
    target: { value: "src/locked" },
  });
  fireEvent.click(screen.getByText("Evaluate & record"));
  await waitFor(() =>
    expect(
      calls("report").some(
        (x) => x.persist && x.rules.protected[0] === "src/locked",
      ),
    ).toBe(true),
  );
  expect(calls("bind")).toHaveLength(0);
  expect(calls("validateRules")).toHaveLength(1);
});
it("opens a safety copy from the journal without starting a restore", async () => {
  renderShell();
  fireEvent.click(await screen.findByRole("link", { name: "Recovery" }));
  fireEvent.click(await screen.findByRole("tab", { name: "Journal" }));
  fireEvent.click(await screen.findByText("Review safety copy"));
  expect(screen.getByText("Preview rollback")).toBeTruthy();
  expect(
    native.invoke.mock.calls.some((c) =>
      ["apply", "preview"].includes(c[1].request.op),
    ),
  ).toBe(false);
});
it("removing a project keeps the historical recordings", async () => {
  renderShell();
  fireEvent.click(
    await screen.findByRole("button", { name: "Switch project" }),
  );
  fireEvent.click(await screen.findByText("Manage projects"));
  fireEvent.click(
    await screen.findByRole("button", { name: "Remove project" }),
  );
  expect(screen.getByText(/source folder stays untouched/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove project" }));
  expect(await screen.findByText("Add your first project")).toBeTruthy();
  fireEvent.click(screen.getByText("All recordings"));
  expect(await screen.findByText(/1 recordings/)).toBeTruthy();
  expect(
    native.invoke.mock.calls.some((c) => c[1].request.op === "cleanup"),
  ).toBe(false);
});

it("keeps editing commands safe and detects conflicts after remapping", () => {
  const key = shortcutKey(
    new KeyboardEvent("keydown", { ctrlKey: true, shiftKey: true, key: "l" }),
  );
  expect(key).toBe("Ctrl+Shift+L");
  expect(conflict("history", key, { palette: key })).toContain("Global search");
  expect(conflict("history", "Ctrl+V", {})).toContain("Reserved");
  expect(conflict("history", "Ctrl+K", { palette: key })).toBe("");
  expect(binding("palette", {})).toBe("Ctrl+K");
});

it("distinguishes nearby sessions and preserves user labels without changing IDs", () => {
  const h = { sessions: [session], protected: true, directory: "C:/store" };
  expect(sessionName(h, session)).not.toBe(
    sessionName(h, { ...session, started_ms: session.started_ms + 3000 }),
  );
  usePrefs.setState({ sessionNames: { abc123: "Review cache limits" } });
  expect(sessionName(h, session)).toBe("Review cache limits");
  expect(session.id).toBe("abc123");
});

it("suggests a name and registers the directory returned by the native picker", async () => {
  const root = "C:/work/Sample workspace";
  native.invoke.mockResolvedValueOnce(root).mockResolvedValueOnce(null);
  const close = vi.fn();
  render(
    <MemoryRouter>
      <ProjectEditor
        home={{ sessions: [], directory: "store", protected: true }}
        roots={[]}
        close={close}
      />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText("Browse…"));
  expect(await screen.findByDisplayValue("Sample workspace")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add project" }));
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(native.invoke.mock.calls[1][1].request).toEqual({
    op: "registerProject",
    root,
    exclude: [],
  });
  expect(usePrefs.getState().root).toBe(root);
});

it("only displays line changes with two text samples", () => {
  const view = render(<Code path="src/app.ts" text="const n=1;" />);
  expect(screen.queryByText("lines in preview")).toBeNull();
  view.rerender(
    <Code path="src/app.ts" text="const n=1;" other="const n=2;" />,
  );
  expect(screen.getByText("+1")).toBeTruthy();
  expect(screen.getByText("−1")).toBeTruthy();
  expect(view.container.querySelector(".plus .keyword")?.textContent).toBe(
    "const",
  );
});
