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

export function AgentIcon({
  client,
}: {
  client?: string | null;
}) {
  const key = (client ?? "generic").toLowerCase().replace(/_reported$/, "");
  const label = clientName(key);

  if (key === "claude") {
    return (
      <span className="agentGlyph agentClaude" title={label} aria-label={label}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
          <path d="m4.714 15.956l4.718-2.648l.079-.23l-.08-.128h-.23l-.79-.048l-2.695-.073l-2.337-.097l-2.265-.122l-.57-.121l-.535-.704l.055-.353l.48-.321l.685.06l1.518.104l2.277.157l1.651.098l2.447.255h.389l.054-.158l-.133-.097l-.103-.098l-2.356-1.596l-2.55-1.688l-1.336-.972l-.722-.491L2 6.223l-.158-1.008l.656-.722l.88.06l.224.061l.893.686l1.906 1.476l2.49 1.833l.364.304l.146-.104l.018-.072l-.164-.274l-1.354-2.446l-1.445-2.49l-.644-1.032l-.17-.619a3 3 0 0 1-.103-.729L6.287.133L6.7 0l.995.134l.42.364l.619 1.415L9.735 4.14l1.555 3.03l.455.898l.243.832l.09.255h.159V9.01l.127-1.706l.237-2.095l.23-2.695l.08-.76l.376-.91l.747-.492l.583.28l.48.685l-.067.444l-.286 1.851l-.558 2.903l-.365 1.942h.213l.243-.242l.983-1.306l1.652-2.064l.728-.82l.85-.904l.547-.431h1.032l.759 1.129l-.34 1.166l-1.063 1.347l-.88 1.142l-1.263 1.7l-.79 1.36l.074.11l.188-.02l2.853-.606l1.542-.28l1.84-.315l.832.388l.09.395l-.327.807l-1.967.486l-2.307.462l-3.436.813l-.043.03l.049.061l1.548.146l.662.036h1.62l3.018.225l.79.522l.473.638l-.08.485l-1.213.62l-1.64-.389l-3.825-.91l-1.31-.329h-.183v.11l1.093 1.068l2.003 1.81l2.508 2.33l.127.578l-.321.455l-.34-.049l-2.204-1.657l-.85-.747l-1.925-1.62h-.127v.17l.443.649l2.343 3.521l.122 1.08l-.17.353l-.607.213l-.668-.122l-1.372-1.924l-1.415-2.168l-1.141-1.943l-.14.08l-.674 7.254l-.316.37l-.728.28l-.607-.461l-.322-.747l.322-1.476l.388-1.924l.316-1.53l.285-1.9l.17-.632l-.012-.042l-.14.018l-1.432 1.967l-2.18 2.945l-1.724 1.845l-.413.164l-.716-.37l.066-.662l.401-.589l2.386-3.036l1.439-1.882l.929-1.086l-.006-.158h-.055L4.138 18.56l-1.13.146l-.485-.456l.06-.746l.231-.243l1.907-1.312Z" />
        </svg>
      </span>
    );
  }
  if (key === "codex" || key === "openai") {
    return (
      <span className="agentGlyph" title={label} aria-label={label}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
          <path d="M22.282 9.821a6 6 0 0 0-.516-4.91a6.05 6.05 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a6 6 0 0 0-3.998 2.9a6.05 6.05 0 0 0 .743 7.097a5.98 5.98 0 0 0 .51 4.911a6.05 6.05 0 0 0 6.515 2.9A6 6 0 0 0 13.26 24a6.06 6.06 0 0 0 5.772-4.206a6 6 0 0 0 3.997-2.9a6.06 6.06 0 0 0-.747-7.073M13.26 22.43a4.48 4.48 0 0 1-2.876-1.04l.141-.081l4.779-2.758a.8.8 0 0 0 .392-.681v-6.737l2.02 1.168a.07.07 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494M3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085l4.783 2.759a.77.77 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646M2.34 7.896a4.5 4.5 0 0 1 2.366-1.973V11.6a.77.77 0 0 0 .388.677l5.815 3.354l-2.02 1.168a.08.08 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.08.08 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667m2.01-3.023l-.141-.085l-4.774-2.782a.78.78 0 0 0-.785 0L9.409 9.23V6.897a.07.07 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.8.8 0 0 0-.393.681zm1.097-2.365l2.602-1.5l2.607 1.5v2.999l-2.597 1.5l-2.607-1.5Z" />
        </svg>
      </span>
    );
  }
  if (key === "cursor") {
    return (
      <span className="agentGlyph" title={label} aria-label={label}>
        <svg viewBox="0 0 466.73 532.09" width="13" height="14" fill="currentColor" aria-hidden="true">
          <path d="M457.43 125.94 244.42 2.96a22.13 22.13 0 0 0-22.12 0L9.3 125.94C3.55 129.26 0 135.4 0 142.05v247.99c0 6.65 3.55 12.79 9.3 16.11l213.01 122.98a22.13 22.13 0 0 0 22.12 0l213.01-122.98c5.75-3.32 9.3-9.46 9.3-16.11V142.05c0-6.65-3.55-12.79-9.3-16.11zm-13.38 26.05L238.42 508.15c-1.39 2.4-5.06 1.42-5.06-1.36V273.58c0-4.66-2.49-8.97-6.53-11.31L24.87 145.67c-2.4-1.39-1.42-5.06 1.36-5.06h411.26c5.84 0 9.49 6.33 6.57 11.39h-.01Z" />
        </svg>
      </span>
    );
  }
  if (key === "antigravity") {
    return (
      <span className="agentGlyph agentAntigravity" title={label} aria-label={label}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
          <path d="M12.006 3.02q1.736-.02 2.682 1.303q.945 1.323 1.648 2.985q.612 1.46 1.212 3.288q.6 1.829 1.256 3.683q.65 1.779 1.387 3.342q.736 1.564 1.703 2.643q.123.148.118.323t-.13.284q-.142.129-.31.135t-.31-.117q-1.745-1.627-2.933-3.434q-1.189-1.807-2.296-3.02q-.85-.95-1.823-1.51q-.972-.56-2.204-.54q-1.233-.02-2.205.54t-1.822 1.51q-1.108 1.213-2.296 3.02T2.75 20.889q-.14.123-.31.117t-.311-.135q-.123-.11-.129-.284t.117-.323q.967-1.06 1.704-2.633t1.387-3.352q.655-1.854 1.255-3.683t1.212-3.288q.704-1.662 1.649-2.985t2.682-1.304" />
        </svg>
      </span>
    );
  }
  if (key === "windsurf") {
    return (
      <span className="agentGlyph" title={label} aria-label={label}>
        <svg viewBox="0 0 1024 1024" width="15" height="15" fill="currentColor" aria-hidden="true">
          <path d="M897.246 286.869H889.819C850.735 286.808 819.017 318.46 819.017 357.539V515.589C819.017 547.15 792.93 572.716 761.882 572.716C743.436 572.716 725.02 563.433 714.093 547.85L552.673 317.304C539.28 298.16 517.486 286.747 493.895 286.747C457.094 286.747 423.976 318.034 423.976 356.657V515.619C423.976 547.181 398.103 572.746 366.842 572.746C348.335 572.746 329.949 563.463 319.021 547.881L138.395 289.882C134.316 284.038 125.154 286.93 125.154 294.052V431.892C125.154 438.862 127.285 445.619 131.272 451.34L309.037 705.2C319.539 720.204 335.033 731.344 352.9 735.392C397.616 745.557 438.77 711.135 438.77 667.278V508.406C438.77 476.845 464.339 451.279 495.904 451.279H495.995C515.02 451.279 532.857 460.562 543.785 476.145L705.235 706.661C718.659 725.835 739.327 737.218 763.983 737.218C801.606 737.218 833.841 705.9 833.841 667.308V508.376C833.841 476.815 859.41 451.249 890.975 451.249H897.276C901.233 451.249 904.43 448.053 904.43 444.097V294.021C904.43 290.065 901.233 286.869 897.276 286.869H897.246Z" />
        </svg>
      </span>
    );
  }
  if (key === "copilot") {
    return (
      <span className="agentGlyph" title={label} aria-label={label}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
          <path d="M23.922 16.997C23.061 18.492 18.063 22.02 12 22.02 5.937 22.02.939 18.492.078 16.997A.641.641 0 0 1 0 16.741v-2.869a.883.883 0 0 1 .053-.22c.372-.935 1.347-2.292 2.605-2.656.167-.429.414-1.055.644-1.517a10.098 10.098 0 0 1-.052-1.086c0-1.331.282-2.499 1.132-3.368.397-.406.89-.717 1.474-.952C7.255 2.937 9.248 1.98 11.978 1.98c2.731 0 4.767.957 6.166 2.093.584.235 1.077.546 1.474.952.85.869 1.132 2.037 1.132 3.368 0 .368-.014.733-.052 1.086.23.462.477 1.088.644 1.517 1.258.364 2.233 1.721 2.605 2.656a.841.841 0 0 1 .053.22v2.869a.641.641 0 0 1-.078.256Zm-11.75-5.992h-.344a4.359 4.359 0 0 1-.355.508c-.77.947-1.918 1.492-3.508 1.492-1.725 0-2.989-.359-3.782-1.259a2.137 2.137 0 0 1-.085-.104L4 11.746v6.585c1.435.779 4.514 2.179 8 2.179 3.486 0 6.565-1.4 8-2.179v-6.585l-.098-.104s-.033.045-.085.104c-.793.9-2.057 1.259-3.782 1.259-1.59 0-2.738-.545-3.508-1.492a4.359 4.359 0 0 1-.355-.508Zm2.328 3.25c.549 0 1 .451 1 1v2c0 .549-.451 1-1 1-.549 0-1-.451-1-1v-2c0-.549.451-1 1-1Zm-5 0c.549 0 1 .451 1 1v2c0 .549-.451 1-1 1-.549 0-1-.451-1-1v-2c0-.549.451-1 1-1Zm3.313-6.185c.136 1.057.403 1.913.878 2.497.442.544 1.134.938 2.344.938 1.573 0 2.292-.337 2.657-.751.384-.435.558-1.15.558-2.361 0-1.14-.243-1.847-.705-2.319-.477-.488-1.319-.862-2.824-1.025-1.487-.161-2.192.138-2.533.529-.269.307-.437.808-.438 1.578v.021c0 .265.021.562.063.893Zm-1.626 0c.042-.331.063-.628.063-.894v-.02c-.001-.77-.169-1.271-.438-1.578-.341-.391-1.046-.69-2.533-.529-1.505.163-2.347.537-2.824 1.025-.462.472-.705 1.179-.705 2.319 0 1.211.175 1.926.558 2.361.365.414 1.084.751 2.657.751 1.21 0 1.902-.394 2.344-.938.475-.584.742-1.44.878-2.497Z" />
        </svg>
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
