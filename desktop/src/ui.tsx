import { invoke } from "@tauri-apps/api/core";
import { QueryClient, useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { Dialog, Select as RadixSelect, Tooltip, Slot, Switch } from "radix-ui";
import { cva } from "class-variance-authority";
import {
  Children,
  isValidElement,
  type ComponentProps,
  type ReactNode,
  useState,
  useEffect,
  useRef,
} from "react";
import { toast } from "sonner";
import {
  X,
  Copy,
  Check,
  ChevronDown,
  RefreshCw,
  LoaderCircle,
  AudioLines,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Minus as MinusIcon,
  Maximize2,
  Minimize2,
  ChevronLeft,
  ChevronRight,
  Bot,
  Terminal,
} from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";

export type Session = {
  id: string;
  root: string;
  started_ms: number;
  ended_ms: number | null;
  status: string;
  client: string | null;
  branch?: string | null;
  head?: string | null;
};
export type SessionMeta = {
  description?: string;
  tags?: string[];
  pinned?: boolean;
  group?: string;
};
export type CapsuleEntry = {
  id: string;
  name: string;
  path?: string;
  project?: string;
  sessionId?: string;
  createdAt: number;
  bytes?: number;
  protection: string;
  kind: "export" | "import";
  included: string;
};
export type FindingState = "active" | "acknowledged" | "reviewed";
export type Project = {
  name: string;
  icon: string;
  client: string;
  exclude: string;
  removed?: boolean;
};
export type Home = {
  version?: string;
  build?: string;
  projects?: string[];
  sessions: Session[];
  protected: boolean;
  directory: string;
};
export type Point = { id: string; at_ms: number; snapshot: boolean };
export type EventResult = {
  label: string;
  tone: "good" | "bad" | "amber" | "neutral" | "na";
  icon: boolean;
};
export type EventDisplay = {
  title: string;
  resource: string;
  source_label: string;
  attribution: string;
  source_detail: string;
  result: EventResult | null;
  tone: string;
};
export type EventRow = {
  id: number;
  at_ms: number;
  kind: string;
  source: string;
  request_id?: string;
  metadata: Record<string, unknown>;
  display?: EventDisplay;
};
export type Agent = {
  source: string;
  connection: string;
  attribution: string;
  connected: boolean | null;
  observations: number;
  last_ms: number;
};
export type Summary = {
  highlights?: [number, number, string, string][];
  change_types: [string, number][];
  frequent: [string, number][];
  total: number;
  minutes: [number, number][];
  step: number;
  end: number;
  files: number;
  calls: number;
  warnings: number;
  passed: number;
  failed: number;
  agents: Agent[];
};
export type PageProps = {
  home: Home;
  session?: Session;
  root: string;
  select: (s: Session, to?: string) => void;
  roots: string[];
  history: (root?: string) => void;
  open: () => void;
  record: () => void;
  checkpoint: () => void;
};
export const profiles: Record<string, string> = {
  generic: "Generic",
  codex: "Codex",
  antigravity: "Google Antigravity",
  claude: "Claude Code",
  "claude-desktop": "Claude Desktop",
  cursor: "Cursor",
  windsurf: "Windsurf",
  copilot: "GitHub Copilot",
};
export const capitalize = (s?: string | null) =>
  s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
export const clientName = (s?: string | null) => {
  const key = (s ?? "generic").replace(/_reported$/, "");
  return profiles[key] ?? capitalize(key) ?? "Generic";
};
export const pretty = (v: unknown) => JSON.stringify(v, null, 2);
export const nameOf = (path: string) =>
  path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
export const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
export const time = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-GB", {
    fractionalSecondDigits: 3,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
export const bytes = (n: number) =>
  n < 1024
    ? n + " B"
    : n < 1048576
      ? (n / 1024).toFixed(1) + " KiB"
      : (n / 1048576).toFixed(2) + " MiB";
export const duration = (n: number) =>
  [
    Math.floor(n / 3600000),
    Math.floor(n / 60000) % 60,
    Math.floor(n / 1000) % 60,
  ]
    .map((x) => String(Math.max(0, x)).padStart(2, "0"))
    .join(":");
export function Elapsed({ session: s }: { session: Session }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!s.ended_ms) {
      const id = setInterval(() => tick((n) => n + 1), 1000);
      return () => clearInterval(id);
    }
  }, [s]);
  return (
    <span className="tabular-nums">
      {duration((s.ended_ms ?? Date.now()) - s.started_ms)}
    </span>
  );
}

const defaults = {
  theme: "system",
  density: "comfortable",
  motion: true,
  fontSize: "normal" as "small" | "normal" | "large",
  codeSize: "normal" as "small" | "normal" | "large",
  lineNumbers: true,
  wrapCode: true,
  restoreLastProject: true,
  restoreLastWorkspace: false,
  lastWorkspace: "/overview",
  confirmExit: false,
  hideUnchanged: false,
  defaultSessionPrefix: "",
  notifyFindings: true,
  notifyFailures: true,
  notifyMcpErrors: false,
  notifyRecovery: true,
  notifyStorage: true,
  pinnedProjects: [] as string[],
  shortcuts: {} as Record<string, string>,
  recent: {} as Record<string, number>,
  recording: { triggers: [] as string[], interval_seconds: 0, keep: 20, snapshot: false, output_bytes: 0 },
  checkpointContents: false,
  diffMode: false,
  severity: "",
  collapsed: false,
  native: false,
  background: false,
  notifications: false,
  client: "generic",
  exclude: "",
  onboarded: false,
  width: 214,
  root: "",
  sid: "",
  auto: true,
  pageSize: 50,
  projects: {} as Record<string, Project>,
  sessionNames: {} as Record<string, string>,
  sessionMeta: {} as Record<string, SessionMeta>,
  capsuleLibrary: [] as CapsuleEntry[],
  findingStates: {} as Record<string, FindingState>,
  flightDensity: "comfortable" as "comfortable" | "compact",
  flightColumns: {
    time: true,
    event: true,
    resource: true,
    source: true,
    result: true,
  },
  defaultProjectsDir: "",
  payloads: false,
};
export const usePrefs = create<
  typeof defaults & { set: (v: Partial<typeof defaults>) => void }
>()(persist((set) => ({ ...defaults, set }), { name: "bbr.preferences.v1" }));
export const cache = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      staleTime: 1500,
      gcTime: 30000,
      refetchOnWindowFocus: true,
    },
  },
});
export type Params = Record<string, unknown>;
export const call = <T,>(op: string, params: Params = {}) =>
  invoke<T>("workspace", { request: { op, ...params } });
export function useData<T>(
  op: string,
  params: Params = {},
  enabled = true,
  interval: number | false = false,
) {
  return useQuery({
    queryKey: [op, params],
    queryFn: ({ signal }) => {
      signal.throwIfAborted();
      return call<T>(op, params).then((v) => {
        signal.throwIfAborted();
        return v;
      });
    },
    enabled,
    refetchInterval: interval,
  });
}
export function error(e: unknown) {
  toast.error(String(e));
}
export async function act<T>(
  op: string,
  params: Params = {},
  message?: string,
  done?: (v: T) => void,
) {
  try {
    const v = await call<T>(op, params);
    done?.(v);
    if (message) toast.success(message);
    void cache.invalidateQueries();
  } catch (e) {
    error(e);
  }
}
export const copy = (value: string) =>
  navigator.clipboard.writeText(value).catch(error);
export function CopyButton({
  value,
  label = "Copy",
  icon = false,
}: {
  value: string;
  label?: string;
  icon?: boolean;
}) {
  const [ok, set] = useState(false);
  useEffect(() => {
    if (ok) {
      const t = setTimeout(() => set(false), 1500);
      return () => clearTimeout(t);
    }
  }, [ok]);
  return (
    <Button
      type="button"
      aria-label={ok ? "Copied" : label}
      title={ok ? "Copied" : label}
      variant={icon ? "ghost" : "default"}
      onClick={() =>
        navigator.clipboard.writeText(value).then(() => set(true), error)
      }
    >
      {ok ? <Check className="confirmed" /> : <Copy />}
      {!icon && (ok ? "Copied" : label)}
    </Button>
  );
}
export function Refresh({
  run,
  busy = false,
}: {
  run: () => Promise<unknown>;
  busy?: boolean;
}) {
  const [pending, set] = useState(false);
  return (
    <Button
      type="button"
      disabled={busy || pending}
      data-refresh=""
      aria-busy={pending || busy}
      onClick={async () => {
        set(true);
        try {
          await Promise.all([
            run(),
            new Promise((resolve) => setTimeout(resolve, 180)),
          ]);
        } catch (e) {
          error(e);
        } finally {
          set(false);
        }
      }}
    >
      <RefreshCw className={pending || busy ? "spin" : ""} />
      {pending ? "Refreshing" : "Refresh"}
    </Button>
  );
}
export function Tip({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <Tooltip.Provider delayDuration={350}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className="tip" sideOffset={6}>
            {label}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
type ChoiceProps = {
  children: ReactNode;
  name?: string;
  disabled?: boolean;
  value?: string | number;
  className?: string;
  "aria-label"?: string;
  onChange?: (event: { target: { value: string } }) => void;
};
export function Choice({
  children,
  value,
  onChange,
  name,
  disabled,
  className = "",
  ...props
}: ChoiceProps) {
  const items = Children.toArray(children).filter((c) =>
    isValidElement<ComponentProps<"option">>(c),
  );
  const [local, change] = useState<string>();
  const id = (o: (typeof items)[number]) =>
    String(o.props.value ?? o.props.children);
  const current = String(value ?? local ?? (items.length ? id(items[0]) : ""));
  return (
    <>
      <RadixSelect.Root
        disabled={disabled || !items.length}
        value={"v" + current}
        onValueChange={(v) => {
          change(v.slice(1));
          onChange?.({ target: { value: v.slice(1) } });
        }}
      >
        <RadixSelect.Trigger className={"choice " + className} {...props}>
          <RadixSelect.Value />
          <ChevronDown />
        </RadixSelect.Trigger>
        <RadixSelect.Portal>
          <RadixSelect.Content
            align="start"
            sticky="always"
            avoidCollisions
            hideWhenDetached
            position="popper"
            sideOffset={5}
            collisionPadding={10}
            className="menu choices"
          >
            <RadixSelect.Viewport>
              {items.map((o) => (
                <RadixSelect.Item
                  className="option"
                  key={id(o)}
                  value={"v" + id(o)}
                  title={o.props.title}
                  disabled={o.props.disabled}
                >
                  <RadixSelect.ItemText>
                    {o.props.children}
                  </RadixSelect.ItemText>
                  <RadixSelect.ItemIndicator>
                    <Check />
                  </RadixSelect.ItemIndicator>
                </RadixSelect.Item>
              ))}
            </RadixSelect.Viewport>
          </RadixSelect.Content>
        </RadixSelect.Portal>
      </RadixSelect.Root>
      {name && <input type="hidden" name={name} value={current} />}
    </>
  );
}
export function Json({ value }: { value: unknown }) {
  return (
    <div className="json">
      <CopyButton value={pretty(value)} label="Copy JSON" icon />
      <pre>{pretty(value)}</pre>
    </div>
  );
}
export function Status({
  query,
  skeletonRows,
}: {
  query: { isPending: boolean; error: unknown };
  skeletonRows?: number;
}) {
  if (query.error)
    return (
      <div role="alert" className="warn">
        {String(query.error)}
      </div>
    );
  if (query.isPending) {
    if (skeletonRows && skeletonRows > 0)
      return <SkeletonRows count={skeletonRows} />;
    return (
      <div role="status" className="statusLoader">
        <LoaderCircle className="spin" />
        <span>Loading…</span>
      </div>
    );
  }
  return null;
}

export function SkeletonRows({ count = 4 }: { count?: number }) {
  return (
    <div className="panel" aria-busy="true" aria-label="Loading">
      {Array.from({ length: count }, (_, i) => (
        <div className="skeletonRow" key={i}>
          <span className="skeleton" style={{ width: 64, height: 12 }} />
          <span
            className="skeleton"
            style={{ width: i % 2 ? "42%" : "58%", height: 12 }}
          />
          <span className="grow" />
          <span className="skeleton" style={{ width: 56, height: 12 }} />
        </div>
      ))}
    </div>
  );
}

export function StatusIndicator({
  tone = "neutral",
  label,
  icon = false,
}: {
  tone?: "good" | "bad" | "amber" | "accent" | "neutral" | "na";
  label: string;
  icon?: boolean;
}) {
  return (
    <span className={"statusInd " + tone}>
      {icon ? (
        tone === "good" ? (
          <CheckCircle2 />
        ) : tone === "bad" ? (
          <XCircle />
        ) : tone === "amber" ? (
          <AlertTriangle />
        ) : tone === "na" ? (
          <MinusIcon />
        ) : (
          <i className="sDot" />
        )
      ) : (
        <i className="sDot" />
      )}
      {label}
    </span>
  );
}

const agentAssets: Record<string, { src: string; className?: string }> = {
  claude: { src: "/agents/claude.svg", className: "agentClaude" },
  "claude-desktop": { src: "/agents/claude.svg", className: "agentClaude" },
  codex: { src: "/agents/codex.svg" },
  openai: { src: "/agents/codex.svg" },
  cursor: { src: "/agents/cursor.svg" },
  antigravity: { src: "/agents/antigravity.svg", className: "agentAntigravity" },
  windsurf: { src: "/agents/windsurf.svg" },
  copilot: { src: "/agents/copilot.svg" },
};

export function AgentIcon({
  client,
}: {
  client?: string | null;
}) {
  const key = (client ?? "generic").toLowerCase().replace(/_reported$/, "");
  const label = clientName(key);
  const asset = agentAssets[key];

  if (asset) {
    return (
      <span
        className={"agentGlyph" + (asset.className ? " " + asset.className : "")}
        title={label}
        aria-label={label}
      >
        <span
          className="agentMask"
          style={{
            maskImage: `url(${asset.src})`,
            WebkitMaskImage: `url(${asset.src})`,
          }}
          aria-hidden="true"
        />
      </span>
    );
  }
  if (key === "generic") {
    return (
      <span className="agentGlyph" title={label} aria-label={label}>
        <Terminal style={{ width: 13, height: 13 }} />
      </span>
    );
  }
  return (
    <span className="agentGlyph" title={label} aria-label={label}>
      <Bot style={{ width: 13, height: 13 }} />
    </span>
  );
}

export function Pagination({
  page,
  pageSize,
  total,
  disabled,
  onPage,
  onPageSize,
}: {
  page: number;
  pageSize: number;
  total: number;
  disabled?: boolean;
  onPage: (next: number) => void;
  onPageSize?: (size: number) => void;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), totalPages);
  const start = total ? (current - 1) * pageSize + 1 : 0;
  const end = Math.min(total, current * pageSize);

  const items: (number | "...")[] = [];
  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i++) items.push(i);
  } else {
    items.push(1);
    if (current > 3) items.push("...");
    for (
      let i = Math.max(2, current - 1);
      i <= Math.min(totalPages - 1, current + 1);
      i++
    ) {
      items.push(i);
    }
    if (current < totalPages - 2) items.push("...");
    items.push(totalPages);
  }

  return (
    <div className="pager">
      <small className="tabular-nums muted" style={{ marginRight: "auto" }}>
        {total
          ? `${start.toLocaleString()}–${end.toLocaleString()} of ${total.toLocaleString()}`
          : "0 results"}
      </small>
      {onPageSize && (
        <Choice
          aria-label="Results per page"
          value={pageSize}
          disabled={disabled}
          onChange={(e) => onPageSize(Number(e.target.value))}
        >
          {[25, 50, 100, 200].map((n) => (
            <option key={n} value={n}>
              {n} / page
            </option>
          ))}
        </Choice>
      )}
      <div className="numPager" role="navigation" aria-label="Pagination">
        <button
          type="button"
          className="pageBtn"
          disabled={disabled || current <= 1}
          onClick={() => onPage(current - 1)}
        >
          <ChevronLeft style={{ width: 13, height: 13 }} />
          Previous
        </button>
        {items.map((x, i) =>
          x === "..." ? (
            <span className="pageEllipsis" key={"e-" + i}>
              …
            </span>
          ) : (
            <button
              type="button"
              key={x}
              className="pageBtn"
              disabled={disabled}
              aria-current={x === current ? "page" : undefined}
              onClick={() => onPage(x)}
            >
              {x}
            </button>
          ),
        )}
        <button
          type="button"
          className="pageBtn"
          disabled={disabled || current >= totalPages}
          onClick={() => onPage(current + 1)}
        >
          Next
          <ChevronRight style={{ width: 13, height: 13 }} />
        </button>
      </div>
    </div>
  );
}
const styles = cva("btn", {
  variants: {
    variant: {
      default: "",
      primary: "primary",
      danger: "danger",
      ghost: "ghost",
    },
  },
});
// shadcn/ui Button and Dialog composition, styled with the workspace tokens.
export function Button({
  asChild,
  variant = "default",
  className,
  ...props
}: ComponentProps<"button"> & {
  asChild?: boolean;
  variant?: "default" | "primary" | "danger" | "ghost";
}) {
  const Comp = asChild ? Slot.Root : "button";
  return <Comp className={styles({ variant, className })} {...props} />;
}
export function Toggle({
  value,
  set,
  label,
}: {
  value: boolean;
  set: (v: boolean) => void;
  label: string;
}) {
  return (
    <Switch.Root
      className="switch"
      checked={value}
      onCheckedChange={set}
      aria-label={label}
    >
      <Switch.Thumb />
    </Switch.Root>
  );
}
export function Modal({
  title,
  close,
  children,
  wide = false,
  xl = false,
  expandable = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
  xl?: boolean;
  expandable?: boolean;
}) {
  const [expanded, setExpanded] = useState(xl);
  const bodyRef = useRef<HTMLDivElement>(null);
  return (
    <Dialog.Root open onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="veil">
          <Dialog.Content
            className={"modal" + (expanded ? " xl" : wide ? " wide" : "")}
            aria-describedby={undefined}
            onOpenAutoFocus={(e) => {
              const root = e.currentTarget as HTMLElement | null;
              if (!root) return;
              const explicit = root.querySelector<HTMLElement>(
                "[autofocus], input[autofocus], textarea[autofocus], .modalBody .btn.primary:not(:disabled)",
              );
              const target =
                explicit ??
                root.querySelector<HTMLElement>(
                  ".modalBody input:not([type='hidden']):not(:disabled), .modalBody textarea:not(:disabled), .modalBody .btn:not(:disabled)",
                );
              if (target) {
                e.preventDefault();
                target.focus();
              }
            }}
          >
            <div className="bar">
              <Dialog.Title className="truncate">{title}</Dialog.Title>
              <div className="grow" />
              {expandable && (
                <button
                  type="button"
                  className="icon"
                  aria-label={expanded ? "Restore dialog size" : "Expand dialog"}
                  title={expanded ? "Restore size" : "Expand dialog"}
                  onClick={() => setExpanded((v) => !v)}
                >
                  {expanded ? <Minimize2 /> : <Maximize2 />}
                </button>
              )}
              <Dialog.Close className="icon" aria-label="Close dialog">
                <X />
              </Dialog.Close>
            </div>
            <div
              className="modalBody"
              ref={bodyRef}
              tabIndex={0}
              onKeyDown={(e) => {
                const el = bodyRef.current;
                if (!el || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
                if (e.key === "PageDown") {
                  el.scrollBy({ top: el.clientHeight * 0.85, behavior: "smooth" });
                } else if (e.key === "PageUp") {
                  el.scrollBy({ top: -el.clientHeight * 0.85, behavior: "smooth" });
                }
              }}
            >
              {children}
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export function Empty({
  title,
  description,
  icon: Icon = AudioLines,
  children,
}: {
  title: string;
  description?: string;
  icon?: typeof AudioLines;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="signal">
        <Icon />
      </div>
      <h2>{title}</h2>
      {description && <p>{description}</p>}
      {children}
    </div>
  );
}
export function Header({
  title,
  sub,
  children,
}: {
  title: string;
  sub?: string;
  children?: ReactNode;
}) {
  return (
    <div className="heading bar">
      <div className="grow min-w-0">
        <h1>{title}</h1>
        {sub && (
          <p title={sub} className="truncate">
            {sub}
          </p>
        )}
      </div>
      {children}
    </div>
  );
}
export function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children?: ReactNode;
}) {
  return (
    <div className="row">
      <div className="grow min-w-0">
        <strong>{label}</strong>
        {hint && <p>{hint}</p>}
      </div>
      {children}
    </div>
  );
}
export function Virtual({
  count,
  item,
  height = 310,
  size = 40,
}: {
  count: number;
  item: (i: number) => ReactNode;
  height?: number;
  size?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const list = useVirtualizer({
    count,
    getScrollElement: () => ref.current,
    estimateSize: () => size,
    overscan: 8,
  });
  return (
    <div
      ref={ref}
      style={{
        height,
        overflow: "auto",
        overscrollBehavior: "contain",
        overflowAnchor: "none",
      }}
    >
      <div style={{ height: list.getTotalSize(), position: "relative" }}>
        {list.getVirtualItems().map((r) => (
          <div
            key={r.key.toString()}
            style={{
              position: "absolute",
              top: r.start,
              width: "100%",
              height: r.size,
            }}
          >
            {item(r.index)}
          </div>
        ))}
      </div>
    </div>
  );
}
export function useDebounced(text: string) {
  const [value, update] = useState(text);
  useEffect(() => {
    const t = setTimeout(() => update(text), 180);
    return () => clearTimeout(t);
  }, [text]);
  return value;
}
export function useSummary(s?: Session) {
  return useData<Summary>(
    "summary",
    { sid: s?.id },
    !!s,
    s?.status === "running" ? 5000 : false,
  );
}
export function usePoints(s?: Session) {
  return useData<Point[]>(
    "points",
    { sid: s?.id },
    !!s,
    s?.status === "running" ? 10000 : false,
  );
}
