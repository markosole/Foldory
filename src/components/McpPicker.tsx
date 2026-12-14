import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Cable, X } from "lucide-react";
import { call } from "../api";
import type { McpResult } from "../types";
import { messageOf } from "../utils";
import Modal from "./Modal";
import { ToolSchema, type McpTool } from "./McpSettings";
import AppSelect from "./AppSelect";

interface Entry {
  id: string;
  revision: string;
  server: string;
  tool: McpTool;
}

export function AttachedResult({
  result,
  remove,
  disabled,
}: {
  result: McpResult;
  remove: () => void;
  disabled: boolean;
}) {
  return (
    <div className="mcp-attached">
      <Cable size={14} />
      <span>
        {result.server} · {result.tool} · One message only · Read-only reply
      </span>
      <button
        type="button"
        className="icon-button"
        disabled={disabled}
        aria-label="Remove MCP result"
        onClick={remove}
      >
        <X size={14} />
      </button>
    </div>
  );
}

export default function McpPicker({
  projectId,
  disabled,
  attach,
}: {
  projectId?: string;
  disabled: boolean;
  attach: (result: McpResult) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="chat-tool-button"
        disabled={disabled}
        title="Run an approved MCP tool"
        aria-label="MCP tools"
        onClick={() => setOpen(true)}
      >
        <Cable size={14} />
        MCP
      </button>
      {open &&
        createPortal(
          <RunTool
            projectId={projectId}
            close={() => setOpen(false)}
            attach={(result) => {
              attach(result);
              setOpen(false);
            }}
          />,
          document.body,
        )}
    </>
  );
}

function RunTool({
  projectId,
  close,
  attach,
}: {
  projectId?: string;
  close: () => void;
  attach: (result: McpResult) => void;
}) {
  const [list, setList] = useState<Entry[]>(),
    [selected, setSelected] = useState("0"),
    [args, setArgs] = useState("{}");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [text, setText] = useState("");
  const entry = list?.[Number(selected)];
  useEffect(() => {
    let active = true;
    void call<Entry[]>("mcp_tools", { projectId: projectId ?? null })
      .then((entries) => {
        if (active) setList(entries);
      })
      .catch((e) => {
        if (active) setError(messageOf(e));
      });
    return () => {
      active = false;
    };
  }, [projectId]);
  async function run() {
    if (!entry) return;
    setError("");
    setBusy(true);
    try {
      const inputs: unknown = JSON.parse(args);
      if (!inputs || typeof inputs !== "object" || Array.isArray(inputs))
        throw new Error("Provide a JSON object.");
      setText(
        await call<string>("mcp_run", {
          projectId: projectId ?? null,
          id: entry.id,
          revision: entry.revision,
          tool: entry.tool.name,
          arguments: inputs,
        }),
      );
    } catch (e) {
      setError(
        e instanceof SyntaxError ? "Enter valid JSON arguments." : messageOf(e),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="MCP tools"
      wide
      className="mcp"
      onClose={() => {
        if (!busy) close();
      }}
      hideCloseButton={busy}
    >
      <p className="settings-help">
        {projectId ? "Project Assistant" : "Global Assistant"} · Only approved
        tools are listed. The server receives the arguments you provide. Running
        a tool may change external data.
      </p>
      {!entry && !error && (
        <p>
          {list
            ? "No tools available. Enable this chat and select tools in Settings → MCP tools."
            : "Loading tools…"}
        </p>
      )}
      {entry && (
        <>
          <AppSelect
            aria-label="MCP tool"
            disabled={busy || !!text}
            value={selected}
            options={list!.map((item, i) => ({
              label: item.server + " · " + item.tool.name,
              value: String(i),
            }))}
            onChange={(v) => {
              setSelected(v);
              setArgs("{}");
              setError("");
            }}
          />
          {text ? (
            <>
              <h3>Review result</h3>
              <pre>{text}</pre>
              <p className="settings-help">
                Check for sensitive data. Attaching adds this result to your
                draft. Send shares it with the selected provider for one
                read-only reply. The reply may quote the result.
              </p>
            </>
          ) : (
            <>
              <p>{entry.tool.description}</p>
              <ToolSchema tool={entry.tool} />
              <label className="field">
                Tool arguments (JSON object)
                <textarea
                  rows={5}
                  spellCheck={false}
                  value={args}
                  disabled={busy}
                  onChange={(e) => setArgs(e.target.value)}
                />
              </label>
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="modal-actions">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={close}
        >
          {text ? "Discard result" : "Cancel"}
        </button>
        {entry &&
          (text ? (
            <button
              type="button"
              className="button primary"
              onClick={() =>
                attach({
                  id: entry.id,
                  revision: entry.revision,
                  server: entry.server,
                  tool: entry.tool.name,
                  text,
                })
              }
            >
              Attach result
            </button>
          ) : (
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={() => void run()}
            >
              {busy ? "Waiting for tool…" : "Review and run"}
            </button>
          ))}
      </div>
    </Modal>
  );
}
