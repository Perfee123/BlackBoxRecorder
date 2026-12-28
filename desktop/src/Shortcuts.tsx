import { useState } from "react";
import { Keyboard, RotateCcw } from "lucide-react";
import { usePrefs, Row, Button, Modal } from "./ui";
export const shortcuts = [
  ["palette", "Global search", "Ctrl+K"],
  ["sidebar", "Toggle sidebar", "Ctrl+B"],
  ["add", "Add project", "Ctrl+O"],
  ["project", "Switch project", "Ctrl+P"],
  ["session", "Switch session", "Ctrl+J"],
  ["history", "Session history", "Ctrl+H"],
  ["record", "Start or stop recording…", "Ctrl+Shift+S"],
  ["checkpoint", "Create checkpoint…", "Ctrl+Shift+P"],
  ["refresh", "Refresh workspace", "Ctrl+R"],
  ["overview", "Overview", "Ctrl+1"],
  ["flight", "Flight Recorder", "Ctrl+2"],
  ["guardian", "Guardian", "Ctrl+3"],
  ["recovery", "Recovery", "Ctrl+4"],
  ["mcp", "MCP Manager", "Ctrl+5"],
  ["analytics", "Analytics", "Ctrl+6"],
  ["memory", "Project Memory", "Ctrl+7"],
  ["capsules", "Capsules", "Ctrl+8"],
  ["agents", "AI Agents", "Ctrl+9"],
  ["settings", "Settings", "Ctrl+0"],
  ["help", "Help", "F1"],
] as const;
export function binding(id: string, values = usePrefs.getState().shortcuts) {
  return values[id] ?? shortcuts.find((x) => x[0] === id)?.[2] ?? "";
}
export function shortcutKey(
  e: Pick<KeyboardEvent, "ctrlKey" | "shiftKey" | "altKey" | "metaKey" | "key">,
) {
  const key = e.key.toUpperCase();
  if (
    e.metaKey ||
    e.altKey ||
    !((e.ctrlKey && /^[A-Z0-9]$/.test(key)) || /^F([1-9]|10|11)$/.test(key))
  )
    return "";
  return (e.ctrlKey ? "Ctrl+" : "") + (e.shiftKey ? "Shift+" : "") + key;
}
export function conflict(
  id: string,
  value: string,
  values: Record<string, string>,
) {
  if (!value)
    return "Use Ctrl with a letter or number, or F1–F11. Shift is optional.";
  if (
    [
      "Ctrl+C",
      "Ctrl+V",
      "Ctrl+A",
      "Ctrl+Z",
      "Ctrl+Y",
      "Ctrl+X",
      "Ctrl+W",
      "Ctrl+Shift+I",
      "Ctrl+Shift+R",
      "Ctrl+Shift+C",
    ].includes(value)
  )
    return "Reserved for editing or the system.";
  const used = shortcuts.find(
    ([other]) => other !== id && binding(other, values) === value,
  );
  return used ? "Already assigned to " + used[1] : "";
}
export default function ShortcutManager() {
  const { shortcuts: values, set } = usePrefs(),
    [query, find] = useState(""),
    [id, edit] = useState(""),
    [value, bind] = useState("");
  const match = shortcuts.find((x) => x[0] === id);
  const warning = conflict(id, value, values);
  return (
    <>
      <div className="bar pad wrap">
        <input
          className="grow"
          type="search"
          aria-label="Search shortcuts"
          value={query}
          onChange={(e) => find(e.target.value)}
          placeholder="Filter commands or keys"
        />
        <Button
          onClick={() => set({ shortcuts: {} })}
          disabled={!Object.keys(values).length}
        >
          <RotateCcw />
          Reset all
        </Button>
      </div>
      {shortcuts
        .filter(([k, name]) =>
          (name + " " + binding(k, values))
            .toLowerCase()
            .includes(query.toLowerCase()),
        )
        .map(([k, name]) => (
          <Row key={k} label={name}>
            <Button
              onClick={() => {
                edit(k);
                bind(binding(k, values));
              }}
              aria-label={"Change " + name}
            >
              {binding(k, values)
                .split("+")
                .map((x) => (
                  <kbd key={x}>{x}</kbd>
                ))}
            </Button>
          </Row>
        ))}
      <Row label="Close dialog" hint="Fixed system action">
        <kbd>Esc</kbd>
      </Row>
      {match && (
        <Modal title={match[1]} close={() => edit("")}>
          <p>
            Press a shortcut in the field. Use Ctrl with a letter or number, or
            F1–F11. Shift is optional.
          </p>
          <div
            className="keyField"
            tabIndex={0}
            role="textbox"
            aria-label="New shortcut"
            aria-readonly="true"
            ref={(el) => {
              el?.focus();
            }}
            onKeyDown={(e) => {
              if (
                ["Escape", "Tab", "Enter", "Control", "Shift", "Alt"].includes(
                  e.key,
                )
              )
                return;
              e.preventDefault();
              e.stopPropagation();
              bind(shortcutKey(e));
            }}
          >
            <Keyboard />
            {value || "Press keys…"}
          </div>
          {warning && (
            <p className="warn" role="alert">
              {warning}
            </p>
          )}
          <div className="actions">
            <Button onClick={() => bind(match[2])}>Default</Button>
            <Button
              variant="primary"
              disabled={!!warning}
              onClick={() => {
                set({ shortcuts: { ...values, [id]: value } });
                edit("");
              }}
            >
              Save shortcut
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
