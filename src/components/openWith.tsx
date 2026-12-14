import { AppWindow, FileText, Terminal } from "lucide-react";
import { ToolIcon } from "./ToolIcon";
import { api } from "../api";
import { beforeNavigate } from "../navigation";
import defaults from "../openWithDefaults.json";
import type { FileRule, FileToolLocation, Settings } from "../types";
import type { MenuAction } from "./ContextMenus";

export const defaultFileTools = defaults as Required<Settings>["openWith"];

export function openWithActions(
  settings: Settings,
  projectId: string,
  path: string,
  location: FileToolLocation,
): MenuAction[] {
  const name = path.split(/[\\/]/).pop() || "";
  const extension = name.includes(".")
    ? name.split(".").pop()!.toLowerCase()
    : "";
  const builtin = settings.openWith ?? defaultFileTools;
  const candidates = [
    { id: "notepad", label: "Notepad", rule: builtin.notepad, icon: FileText },
    {
      id: "batch",
      label: "Run in Command Prompt…",
      rule: builtin.batch,
      icon: Terminal,
    },
    ...settings.tools.map((tool) => ({
      id: `custom:${tool.id}`,
      label: tool.name,
      rule: tool.file,
      icon: () => <ToolIcon tool={tool} size={14} />,
    })),
  ];
  const matches = (rule?: FileRule) =>
    rule?.locations.includes(location) &&
    rule.extensions.some(
      (ext) => ext === "*" || ext.toLowerCase() === extension,
    );
  const submenu = candidates
    .filter(({ rule }) => matches(rule))
    .map(({ id, label, icon: Icon }) => ({
      label,
      icon: <Icon size={14} />,
      run: async () => {
        await beforeNavigate();
        await api.openWith(projectId, path, location, id);
      },
    }));
  return submenu.length
    ? [{ label: "Open with", icon: <AppWindow size={14} />, submenu }]
    : [];
}
