# External tools, AI connections and Settings

## Work plan and ownership

The change runs on feature/mcp-tools-and-settings. Foldory owns the MCP client. The Assistant provider sees only tool output the user chooses to send. The existing editor save guard, source permissions, project write approvals and subscription profile locks remain in force.

1. Extract a local executable's icon on Windows without launching it. Offer an image override, preview and restore automatic selection in Tools & launchers. Reuse the icon in project launchers and file menus.
2. Give subscription cards a common action area. Place status messages above it so failures cannot move a single row. Check four-card and narrow layouts.
3. Distinguish Codex credential persistence failures from cancelled logins. Recover only Foldory's dedicated encrypted store, under the Codex profile lock, with confirmation and a retained backup. Never fall back to plaintext or clear credentials in the user's normal Codex home. See [Codex authentication](https://developers.openai.com/codex/auth).
4. Compare effective Settings values and successful save receipts. Preserve drafts through credential refreshes. Keep leave confirmation for genuine unsaved edits. Cover load, change, undo, save, refresh and navigation.
5. Implement the MCP design below and exercise it against a disposable server, including rejected inputs, cross-project denial, server failure and oversized output.

## MCP integration design

### Product contract

A server is an external program selected by the user. It can expose tools such as searching a ticket system, querying documentation, looking up build status or creating a task. Discovery runs the chosen program and lists the actual names, descriptions and JSON input schemas. Tool availability depends on the configured server. Foldory does not bundle servers, automatically install packages or scan other apps for connections.

Version one supports local standard input/output servers, including an absolute runtime executable with a separate argument list for a trusted installed script. Each configuration has a label, absolute program path, fixed arguments, enabled flag, named tools and an explicit set of project IDs plus an independent Global Assistant permission. No grant is implicit. Saving a new program or arguments requires fresh discovery and an explicit tool selection. Editing or removing a server invalidates stale requests. Configuration is stored outside project files. Arguments are persisted, so never put credentials in them.

### Permissions and data flow

| Operation | Who initiates | Required authority |
| --- | --- | --- |
| Discover | Settings user | Confirm exact executable and arguments before starting the process |
| Display tools | Composer | Enabled server, matching chat scope and saved tool permission |
| Run a tool | Chat user | Review schema and JSON, confirm the specific server, scope, tool and arguments. Recheck configuration and live schema natively |
| Attach result | Chat user | Inspect the text preview and choose to include it. Remove it before sending if desired |
| Send to model | Chat user | Existing Send action and visible provider destination |
| Apply a file action | Foldory | Messages carrying MCP evidence are read-only, even for Full access. Ordinary project turns keep the existing policy and revision checks. Global chat has no project writes |

Global access never implies access from a project. Project A grants never extend to B or global chat. Project permissions control which tools Foldory can invoke in a chat. They do not sandbox a native process. The program runs with the signed-in OS user's privileges and may access the network, disk or external accounts and cause irreversible changes. Use only trusted installations with independently restricted permissions. The client starts each operation in an empty temporary working directory with a limited environment. It does not expose roots, workspace files, histories, model credentials, shell substitution, reverse sampling, elicitation or terminal APIs. Server descriptions, annotations and results are untrusted. A server claiming a tool is read-only still needs approval.

### Protocol and lifecycle

Follow the MCP [transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports), [lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle) and [tool conventions](https://modelcontextprotocol.io/specification/2025-11-25/server/tools). Use UTF-8 newline-delimited JSON-RPC 2.0. Initialize with no client privileges, negotiate a supported protocol revision, acknowledge initialization, page through tools/list and match the exact selected name and schema before tools/call. Accept bounded text or structured JSON. Reject malformed replies, mismatched IDs, unsupported content, duplicate names and excessive pagination. Limit concurrent processes, input, output and runtime. Close stdin and terminate stuck child processes. Never automatically retry a call. Failure after dispatch can mean the external operation already happened.

### Example workflow and future extensions

Connect a trusted documentation server and grant its search tool to one project. From the project chat open MCP, choose search, inspect the schema, enter a JSON query, review and run. Inspect the result, attach it, ask a question and send. Repeat in global chat only if that separate permission is enabled. Both endpoint and CLI providers can use this path. Chats without a grant continue normally.

A later version can offer model-proposed calls. Advertise only scoped schemas using stable server/tool identifiers, require per-call approval of the concrete arguments, bind approvals to a single reply and configuration revision, cap turns and total context, and cancel queued calls on Stop. Never interpret free-form model text as authorization. Remote Streamable HTTP needs separate endpoint trust, OAuth consent and secret storage, redirect controls and session revocation. Resources, prompts, subscriptions and unattended actions are outside this first version.

## Using this release

### Try a local server with no external accounts

1. Open Settings → MCP tools → Add server. Give it the name **Text statistics**. Browse to your installed `node.exe`. No package install is required. Review the [example source](examples/text-stats.cjs) before trusting it.
2. Enter a one-item JSON array containing the absolute path to the script. For a checkout at `C:/Foldory`, enter `["C:/Foldory/docs/examples/text-stats.cjs"]`. Forward slashes avoid JSON backslash escapes. Use the actual location on this PC.
3. Choose **Discover tools**. Approve only the exact program and arguments shown in the Windows prompt. Discovery saves the command in a disabled state and opens its permission editor. Cancel leaves it disabled.
4. Check **Enable server**, **text_stats** and one project. Leave **Global Assistant** unchecked and save permissions. From Global Assistant → MCP, confirm the tool is absent.
5. In that project's Assistant choose **MCP**. Select **Text statistics · text_stats**. Open **Input schema** to see required fields. Enter `{"text":"Hello from Foldory"}`. Choose **Review and run**, verify the scope and arguments and approve once. Expect `3 words, 18 code points`.
6. Choose **Discard result** to stop there, or **Attach result** to add it to the draft. A tool can already have made external changes at this point. Removing a result only changes the draft.
7. Type a question and check the selected provider before sending. Foldory sends one result separately from the question. It never interprets paths in that result as selected files. Foldory stores a receipt in history. A provider may retain the input, and the saved reply may quote it.
8. To enable the same tool in global chat, reopen **Permissions**, check **Global Assistant** and save. Disabling a server, changing a grant or removing the entry invalidates old selections. A dispatched operation may finish. Removing an entry leaves the installed program alone.

### Capability and access boundaries

| Capability | Behavior in this release |
| --- | --- |
| Lookup and search | Users supply explicit JSON parameters. Only the server receives the tool call. Results stay in the preview until attached and sent |
| Creation and updates | Available if the chosen server exposes the operation and the user grants it. Every invocation requires a new native confirmation. No rollback or automatic retries |
| Files | Servers receive no project root or selected source by default. Local programs can access anything allowed to the Windows user. Use a restricted account or independently sandbox the server for stronger boundaries |
| Tool selection | One saved allowlist per server applies to every selected chat scope. For different tool sets in different projects, add separate named configurations |
| Inputs | Foldory shows the server schema and requires an object of at most 4 KiB. Server-specific field validation belongs to the server. No argument expansion or automatic credential injection |
| Results | Text and structured JSON up to 32 KiB. One attachment at a time. Images, audio, embedded resources and server requests for model or user input are unsupported |
| Lifetime | Each discovery or invocation uses a fresh process. Up to three operations at once. Discovery times out after 20 seconds and execution after 60 seconds. Check the external system before retrying an interrupted operation |
| Limits | 32 saved servers, 128 tools per server, 16 discovery pages, 64 KiB per input schema and 1 MiB of protocol input per process |
| Configuration | Foldory's local AI data folder contains `mcp-servers.json`. Updates use a temporary file and atomic replacement. No secrets in command arguments. To refresh a changed executable, arguments or schema, remove and add the entry again |

### Other changes

- **Tools & launchers** automatically looks up Windows executable icons by path or executable name. Browse to a local executable or choose a PNG, JPEG, WebP or ICO file up to 2 MiB. Foldory stores a 64-pixel PNG copy with the tool. **Use automatic** removes the override. A terminal symbol covers missing or unsupported executables.
- **AI connection** places all subscription actions in full-width bottom-aligned rows. Details, failures and test feedback appear above the buttons.
- **Codex recovery** is intended for `persist_failed` with an unreadable encrypted file. Close outstanding Foldory Codex requests. Go to Settings → AI connection → ChatGPT Codex → **Repair sign-in storage**, confirm, then **Sign in**. Foldory renames only `ai/codex/secrets/codex_auth.age` to a unique `.bak` in the same directory. It leaves encryption enabled and never opens the file contents. A backup preserves the bytes but cannot guarantee decryption. Keep it private. If the file is absent or access is denied, check the Windows account and folder permissions. Avoid repeated resets for unrelated sign-in errors.
- **Settings navigation** compares effective editable values, ignores refreshed key-presence flags, and records the native save response before refreshing. Opening indexing preferences no longer writes defaults into the draft. Switching away from Integrations checks the closing form while retaining drafts in other sections. Leaving Settings still prompts for unsaved edits.

## Verification coverage

The native suite uses a disposable Node process for negotiation, pagination, a client ping, cross-project and global denial, revocation, changed tool definitions, unexpected IDs, duplicate names, process failure and oversized output. It runs the linked text statistics example. Windows icon extraction uses a real executable without launching it. Codex recovery tests use temporary dummy files. Frontend and browser fixtures cover the Settings guard, custom icon round trip, subscription layout under failure, both chat scopes, result review, removal and explicit send. No live subscription sign-in or third-party server is required for these checks.
