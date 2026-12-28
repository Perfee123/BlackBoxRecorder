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
} from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";

export type Session = {
  id: string;
  root: string;
  started_ms: number;
  ended_ms: number | null;
  status: string;
  client: string | null;
};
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
export type EventRow = {
  id: number;
  at_ms: number;
  kind: string;
  source: string;
  request_id?: string;
  metadata: Record<string, unknown>;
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
  cursor: "Cursor",
  windsurf: "Windsurf",
  copilot: "GitHub Copilot",
};
export const clientName = (s?: string | null) =>
  profiles[s ?? "generic"] ?? s ?? "Generic";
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
}: {
  query: { isPending: boolean; error: unknown };
}) {
  return query.error ? (
    <div role="alert" className="warn">
      {String(query.error)}
    </div>
  ) : query.isPending ? (
    <p role="status">
      <LoaderCircle className="spin" /> Loading…
    </p>
  ) : null;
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
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
  xl?: boolean;
}) {
  return (
    <Dialog.Root open onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="veil">
          <Dialog.Content
            className={"modal" + (xl ? " xl" : wide ? " wide" : "")}
            aria-describedby={undefined}
          >
            <div className="bar">
              <Dialog.Title>{title}</Dialog.Title>
              <div className="grow" />
              <Dialog.Close className="icon" aria-label="Close dialog">
                <X />
              </Dialog.Close>
            </div>
            <div className="modalBody">{children}</div>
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
