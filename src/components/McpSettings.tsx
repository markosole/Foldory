import { useEffect, useState } from "react";
import { Plus, Cable, Settings2, Trash2 } from "lucide-react";
import { call } from "../api";
import type { Project } from "../types";
import { messageOf } from "../utils";
import Modal from "./Modal";
import { useAppDialog } from "./AppDialog";
import "./mcp.css";

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}
interface Server {
  id: string;
  revision: string;
  name: string;
  executable: string;
  args: string[];
  tools: McpTool[];
  enabled: boolean;
  global: boolean;
  projectIds: string[];
  allowed: string[];
}

export function ToolSchema({ tool }: { tool: McpTool }) {
  return (
    <details className="mcp-schema">
      <summary>Input schema</summary>
      <pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
    </details>
  );
}
export default function McpSettings({ projects }: { projects: Project[] }) {
  const [servers, setServers] = useState<Server[]>();
  const [edit, setEdit] = useState<Server | "add">();
  const [error, setError] = useState("");
  const dialog = useAppDialog();
  useEffect(() => {
    let active = true;
    void call<Server[]>("mcp_servers")
      .then((list) => {
        if (active) setServers(list);
      })
      .catch((e) => {
        if (active) setError(messageOf(e));
      });
    return () => {
      active = false;
    };
  }, []);
  function update(server: Server) {
    setServers((prev) => [
      ...(prev ?? []).filter((s) => s.id !== server.id),
      server,
    ]);
    setError("");
  }
  async function remove(s: Server) {
    if (
      !(await dialog.confirm({
        title: "Remove MCP server?",
        message:
          "Remove " +
          s.name +
          " and all its permissions from Foldory? The installed application and any external changes will remain.",
        confirmLabel: "Remove server",
        danger: true,
      }))
    )
      return;
    try {
      await call("mcp_remove", { id: s.id, revision: s.revision });
      setServers((prev) => prev?.filter((item) => item.id !== s.id));
      setError("");
    } catch (e) {
      setError(messageOf(e));
    }
  }
  return (
    <div className="mcp">
      <header className="settings-section-title">
        <span className="eyebrow">ASSISTANT INTEGRATIONS</span>
        <h2>MCP tools</h2>
        <p>
          Connect trusted local Model Context Protocol servers. Choose which
          tools can run in each chat, then review each call and its result.
        </p>
      </header>
      <section className="settings-card card">
        <div className="settings-card-heading">
          <div>
            <h3>Local servers</h3>
            <p>Standard input and output (stdio)</p>
          </div>
          <button
            className="button primary"
            disabled={!servers}
            onClick={() => setEdit("add")}
          >
            <Plus size={14} />
            Add server
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        {!servers?.length && !error && (
          <p className="settings-help">
            {servers
              ? "No servers connected. Add a server to discover its tools."
              : "Loading servers…"}
          </p>
        )}
        {servers?.map((s) => (
          <div className="mcp-server" key={s.id}>
            <Cable size={17} />
            <div>
              <strong>{s.name}</strong>
              <small>
                {s.enabled ? "Enabled" : "Disabled"} · {s.allowed.length} of{" "}
                {s.tools.length} tools · {s.projectIds.length} projects
                {s.global ? " · Global Assistant" : ""}
              </small>
              <code>{s.executable}</code>
            </div>
            <button className="button small" onClick={() => setEdit(s)}>
              <Settings2 size={14} />
              Permissions
            </button>
            <button
              className="icon-button"
              aria-label={"Remove " + s.name}
              onClick={() => void remove(s)}
            >
              <Trash2 size={15} />
            </button>
          </div>
        ))}
      </section>
      <div className="settings-note">
        <Cable size={18} />
        <p>
          Open MCP tools in an Assistant chat to run a tool. Servers run with
          your Windows account permissions. Chat access limits where Foldory can
          call tools. A server itself may read files, use the network or change
          external data.
        </p>
      </div>
      {edit === "add" && (
        <AddServer
          close={() => setEdit(undefined)}
          added={(s) => {
            update(s);
            setEdit(s);
          }}
        />
      )}
      {edit && edit !== "add" && (
        <Permissions
          server={edit}
          projects={projects}
          close={() => setEdit(undefined)}
          saved={(s) => {
            update(s);
            setEdit(undefined);
          }}
        />
      )}
    </div>
  );
}
function AddServer({
  close,
  added,
}: {
  close: () => void;
  added: (s: Server) => void;
}) {
  const [name, setName] = useState(""),
    [executable, setExe] = useState(""),
    [args, setArgs] = useState("[]"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function discover() {
    setBusy(true);
    setError("");
    try {
      const values: unknown = JSON.parse(args);
      if (!Array.isArray(values) || values.some((v) => typeof v !== "string"))
        throw new Error("Provide an array of strings.");
      const s = await call<Server | null>("mcp_discover", {
        name,
        executable,
        args: values,
      });
      if (s) added(s);
    } catch (e) {
      setError(
        e instanceof SyntaxError
          ? "Enter a JSON array of strings. Use forward slashes in paths."
          : messageOf(e),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Add MCP server"
      wide
      onClose={() => {
        if (!busy) close();
      }}
      hideCloseButton={busy}
      className="mcp"
    >
      <p className="settings-help">
        Discovery starts the selected program and saves its configuration with
        all access disabled. Choose a trusted installation.
      </p>
      <fieldset disabled={busy}>
        <label className="field">
          Server name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Documentation"
          />
        </label>
        <div className="mcp-path">
          <label className="field">
            Executable
            <input
              placeholder="C:/Tools/server.exe"
              value={executable}
              onChange={(e) => setExe(e.target.value)}
            />
          </label>
          <button
            className="button"
            onClick={() =>
              void call<string | null>("choose_executable")
                .then((path) => {
                  if (path) setExe(path);
                })
                .catch((e) => setError(messageOf(e)))
            }
          >
            Browse
          </button>
        </div>
        <label className="field">
          Arguments (JSON array)
          <textarea
            rows={3}
            value={args}
            spellCheck={false}
            onChange={(e) => setArgs(e.target.value)}
          />
        </label>
        <p className="settings-help">
          For node.exe, try ["C:/Tools/docs-server/index.js"]. Use [] for no
          arguments. These values are saved locally in plain text. Keep
          passwords and tokens out.
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="modal-actions">
          <button className="button" onClick={close}>
            Cancel
          </button>
          <button
            className="button primary"
            disabled={!executable.trim() || !name.trim()}
            onClick={() => void discover()}
          >
            {busy ? "Discovering…" : "Discover tools"}
          </button>
        </div>
      </fieldset>
    </Modal>
  );
}
function toggle(values: string[], value: string) {
  return values.includes(value)
    ? values.filter((id) => id !== value)
    : [...values, value];
}
function Permissions({
  server,
  projects,
  close,
  saved,
}: {
  server: Server;
  projects: Project[];
  close: () => void;
  saved: (s: Server) => void;
}) {
  const [available] = useState(() =>
    projects.filter((p) => p.available && !p.hidden),
  );
  const [projectIds, setProjects] = useState(() =>
    server.projectIds.filter((id) => available.some((p) => p.id === id)),
  );
  const [global, setGlobal] = useState(server.global),
    [enabled, setEnabled] = useState(server.enabled),
    [allowed, setAllowed] = useState(server.allowed);
  const [query, setQuery] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const filtered = available.filter((p) =>
    (p.name + " " + p.alias + " " + p.path)
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  async function save() {
    setBusy(true);
    setError("");
    try {
      saved(
        await call<Server>("mcp_save", {
          id: server.id,
          revision: server.revision,
          enabled,
          global,
          projectIds,
          allowed,
        }),
      );
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={server.name + " permissions"}
      className="mcp"
      wide
      onClose={() => {
        if (!busy) close();
      }}
    >
      <p className="settings-help">
        Remove and add the server again to change its command or refresh its
        tools.
      </p>
      <code>
        {server.executable} {JSON.stringify(server.args)}
      </code>
      <fieldset disabled={busy}>
        <label className="mcp-check">
          <input
            type="checkbox"
            checked={enabled}
            onChange={() => setEnabled(!enabled)}
          />
          Enable server
        </label>
        <h3>
          Allowed tools · {allowed.length} of {server.tools.length}
        </h3>
        <div className="mcp-list">
          {server.tools.map((tool) => (
            <div key={tool.name}>
              <label className="mcp-check">
                <input
                  type="checkbox"
                  checked={allowed.includes(tool.name)}
                  onChange={() => setAllowed(toggle(allowed, tool.name))}
                />
                {tool.name}
              </label>
              {tool.description && <small>{tool.description}</small>}
              <ToolSchema tool={tool} />
            </div>
          ))}
        </div>
        <h3>Chat access</h3>
        <label className="mcp-check">
          <input
            type="checkbox"
            checked={global}
            onChange={() => setGlobal(!global)}
          />
          Global Assistant
        </label>
        <label className="field">
          Project chats · {projectIds.length} selected
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter projects"
          />
        </label>
        <div className="mcp-list">
          {filtered.map((p) => (
            <label key={p.id} className="mcp-check">
              <input
                type="checkbox"
                checked={projectIds.includes(p.id)}
                onChange={() => setProjects(toggle(projectIds, p.id))}
              />
              <span>
                {p.alias || p.name}
                <small>{p.path}</small>
              </span>
            </label>
          ))}
          {!filtered.length && <small>No matching active projects.</small>}
        </div>
        {server.projectIds.some(
          (id) => !available.some((p) => p.id === id),
        ) && (
          <p className="settings-help">
            Saving removes permissions for hidden or unavailable projects.
          </p>
        )}
        {enabled && (!allowed.length || (!global && !projectIds.length)) && (
          <p className="settings-help">
            Choose at least one tool and one chat to make tools available.
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="modal-actions">
          <button className="button" onClick={close}>
            Cancel
          </button>
          <button className="button primary" onClick={() => void save()}>
            Save permissions
          </button>
        </div>
      </fieldset>
    </Modal>
  );
}
