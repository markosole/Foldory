import { useState } from "react";
import { Save } from "lucide-react";
import type { FileRule, FileToolLocation, Settings, Tool } from "../types";
import { defaultFileTools } from "./openWith";

const locations: Record<FileToolLocation, string> = {
  explorer: "File explorer",
  tabs: "File tabs",
  search: "Search results",
};

function parseExtensions(input: string) {
  return [
    ...new Set(
      input
        .toLowerCase()
        .split(/[,;\s]+/)
        .map((part) => part.replace(/^\./, ""))
        .filter(Boolean),
    ),
  ];
}

function RuleEditor({
  label,
  value,
  onChange,
  batch,
}: {
  label: string;
  value: FileRule;
  onChange: (value: FileRule) => void;
  batch?: boolean;
}) {
  const [typing, setTyping] = useState<string>();
  return (
    <fieldset className="file-rule">
      <legend>{label}</legend>
      <div className="file-rule-locations">
        {(Object.keys(locations) as FileToolLocation[]).map((id) => (
          <label key={id}>
            <input
              type="checkbox"
              checked={value.locations.includes(id)}
              onChange={(event) =>
                onChange({
                  ...value,
                  locations: event.target.checked
                    ? [...value.locations, id]
                    : value.locations.filter((location) => location !== id),
                })
              }
            />
            {locations[id]}
          </label>
        ))}
      </div>
      {value.locations.length > 0 && (
        <label className="field">
          File extensions
          <input
            aria-label={label + " file extensions"}
            required
            spellCheck={false}
            value={typing ?? value.extensions.join(", ")}
            placeholder={batch ? "bat, cmd" : "txt, md, json"}
            onChange={(event) => {
              setTyping(event.target.value);
              onChange({
                ...value,
                extensions: parseExtensions(event.target.value),
              });
            }}
            onBlur={() => setTyping(undefined)}
          />
          <span className="settings-help">
            {batch
              ? "Only .bat and .cmd scripts are supported. Foldory asks before running a script."
              : "Separate extensions with commas. Use * for all files."}
          </span>
        </label>
      )}
    </fieldset>
  );
}

type Builtins = NonNullable<Settings["openWith"]>;

export function BuiltinFileTools({
  value = defaultFileTools,
  onChange,
  busy,
  onSave,
}: {
  value?: Builtins;
  onChange: (value: Builtins) => void;
  busy: boolean;
  onSave: (event: React.FormEvent) => Promise<void>;
}) {
  return (
    <form
      className="settings-card card"
      onSubmit={(event) => void onSave(event)}
    >
      <div className="settings-card-heading">
        <div>
          <h3>Open with</h3>
          <p>
            Choose where each app appears when you right-click a file. Clear all
            locations to hide it. Add other apps under Custom tools.
          </p>
        </div>
        <button
          type="button"
          className="button small"
          onClick={() => onChange(defaultFileTools)}
        >
          Restore defaults
        </button>
      </div>
      <RuleEditor
        label="Notepad"
        value={value.notepad}
        onChange={(notepad) => onChange({ ...value, notepad })}
      />
      <RuleEditor
        batch
        label="Command Prompt"
        value={value.batch}
        onChange={(batch) => onChange({ ...value, batch })}
      />
      <button className="button primary" disabled={busy}>
        <Save size={15} /> Save file associations
      </button>
    </form>
  );
}

export function toolOptions(tool?: Tool) {
  const folders = tool?.folders !== false;
  const rule: FileRule = {
    extensions: tool?.file?.extensions ?? [],
    locations: tool?.file?.locations ?? [],
  };
  return {
    folders,
    rule,
    fileArgs: JSON.stringify(tool?.file?.args ?? ["{{file}}"]),
  };
}

type ToolOptions = ReturnType<typeof toolOptions>;

export function saveOptions({ folders, rule, fileArgs }: ToolOptions) {
  if (!rule.locations.length) {
    if (!folders) throw new Error("Choose a location for this tool.");
    return { folders };
  }
  let args: unknown;
  try {
    args = JSON.parse(fileArgs);
  } catch {
    throw new Error(
      'Use a JSON array for file arguments, such as ["{{file}}"].',
    );
  }
  if (
    !Array.isArray(args) ||
    args.some((arg) => typeof arg !== "string") ||
    args.filter((arg) => arg === "{{file}}").length !== 1
  )
    throw new Error(
      "Include {{file}} once as a separate argument in the JSON array.",
    );
  return { folders, file: { ...rule, args } };
}

export function CustomFileTool({
  options,
  onChange,
}: {
  options: ToolOptions;
  onChange: (value: ToolOptions) => void;
}) {
  return (
    <>
      <RuleEditor
        label="Open with"
        value={options.rule}
        onChange={(rule) => onChange({ ...options, rule })}
      />
      {options.rule.locations.length > 0 && (
        <label className="field">
          File arguments
          <textarea
            aria-label="File arguments"
            className="json-input"
            rows={2}
            spellCheck={false}
            value={options.fileArgs}
            onChange={(event) =>
              onChange({ ...options, fileArgs: event.target.value })
            }
            required
          />
          <span className="settings-help">
            Use a trusted app executable. Supply {"{{file}}"} once as a separate
            JSON argument. Optional arguments include {"{{folder}}"} for the
            containing folder and {"{{project}}"} for the project root. The app
            starts in the file’s folder.
          </span>
        </label>
      )}
      <label className="file-rule-folders">
        <input
          type="checkbox"
          checked={options.folders}
          onChange={(event) =>
            onChange({ ...options, folders: event.target.checked })
          }
        />
        Show in project and folder menus
      </label>
    </>
  );
}
