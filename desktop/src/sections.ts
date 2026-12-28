import {
  Settings2,
  Palette,
  Folder,
  AudioLines,
  History,
  Bot,
  Workflow,
  ShieldCheck,
  Database,
  Lock,
  Bell,
  Keyboard,
  Sliders,
  Info,
} from "lucide-react";
export const settingsSections = [
  ["General", Settings2, "launch startup sign-in tray background"],
  [
    "Appearance",
    Palette,
    "theme light dark system events per page title bar native density animation motion compact",
  ],
  ["Projects", Folder, "directories edit icon manage exclusions"],
  ["Recording", AudioLines, "exclusions follow live events"],
  ["Checkpoints and Recovery", History, "contents diff snapshot rollback"],
  ["AI Agents", Bot, "default client label"],
  ["MCP", Workflow, "capture payloads gateway"],
  ["Guardian", ShieldCheck, "contract severity findings"],
  ["Storage", Database, "retention cleanup database recordings"],
  ["Privacy & Security", Lock, "encryption migration telemetry"],
  ["Notifications", Bell, "recording alerts"],
  ["Keyboard Shortcuts", Keyboard, "ctrl hotkeys"],
  ["Advanced", Sliders, "diagnostics doctor git integrity"],
  ["About", Info, "version repository license build"],
] as const;
export const settingsPath = (name: string) =>
  "/settings#" + name.split(" ")[0].toLowerCase();
