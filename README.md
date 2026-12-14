<p align="center">
  <img src="src-tauri/icons/source.svg" width="72" alt="Foldory logo">
</p>

<h1 align="center">Foldory</h1>

<p align="center">
  <strong>Your projects. One workspace.</strong><br>
  A local-first desktop workspace for the project folders already on your Windows PC.
</p>

<p align="center">
  <a href="https://foldory.reflect.ba/"><strong>Website</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="https://foldory.reflect.ba/interactive/"><strong>Interactive demo</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="https://foldory.reflect.ba/Foldory_1.2.2_x64-setup.exe"><strong>Download for Windows</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="#development"><strong>Development</strong></a>
</p>

<p align="center">
  Windows 10/11 &nbsp;&bull;&nbsp; Core features work offline &nbsp;&bull;&nbsp; No account required
</p>

<p align="center">
  <a href="https://foldory.reflect.ba/">
    <img src="docs/foldory-preview.png" alt="Foldory application preview" width="1200">
  </a>
</p>

## One home for every project folder

Foldory turns the folders you already use into a searchable project library. Add a parent directory and each immediate child folder becomes a project—without moving, renaming, or uploading anything.

Use it to browse project files, keep metadata, search across your work, edit documents, inspect Git activity, and open projects in the tools you already use.

## Highlights

- **Keep your existing structure.** Work directly with folders on your local drives.
- **Find anything quickly.** Search project names, paths, file names, and indexed text with `Ctrl K`.
- **Read and edit in place.** Preview PDFs, Markdown, images, CSV, Excel, and Word files. Edit supported text files with autosave and conflict checks.
- **Stay close to your tools.** Open projects in Explorer, PowerShell, Command Prompt, Cursor, Grok CLI, Claude, Codex, or a custom launcher. Configure **Open with** by extension and menu location in Tools & launchers.
- **See project context.** Pick a detected Git repository, explore its working tree and browse local or remote-tracking branch history without changing branches.
- **Work across projects.** Paste images into a vision-enabled Assistant, follow streamed responses, and switch projects while requests finish. Keep Foldory open for background work.
- **Choose how AI is used.** Connect local models, installed CLIs, or API providers and explicitly control which project files they can access.
- **Use [MCP tools](docs/mcp-tools-and-settings.md).** Grant trusted local servers access to specific chats, review each call and decide which results to send.

## Local by default

The project library, search index, editor, and file tools run locally. Foldory does not require an account and does not move project files into its own storage.

AI features are optional. When enabled, only the context you approve is sent to the provider you select. API keys are stored in Windows Credential Manager, while sensitive paths are excluded from search and AI context by default.

## Install

Download the verified installer for **Windows 10 or 11 (64-bit)**:

**[Download Foldory 1.2.2](https://foldory.reflect.ba/Foldory_1.2.2_x64-setup.exe)**

Microsoft Edge WebView2 Runtime is required. The installer offers to download it automatically when it is not already available.

Git for Windows is optional and only needed for the Git panel. Word or LibreOffice is optional and only needed for visual Word parsing. AI providers and coding-agent CLIs are optional integrations.

## How it works

```text
React interface  ->  Tauri commands  ->  your project folders
                           |
                           +-> SQLite library and search index
                           +-> Windows Credential Manager (API keys)
```

The webview cannot access the filesystem or shell directly. Native Rust commands validate project paths, keep file operations inside registered projects, and perform atomic revision-checked saves.

## Development

### Prerequisites

- [Node.js](https://nodejs.org/) LTS with npm
- [Rust](https://www.rust-lang.org/tools/install) stable
- Microsoft C++ Build Tools with MSVC and the Windows SDK
- [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)

### Run locally

```powershell
npm ci
npm run tauri dev
```

### Quality checks

```powershell
npm test
npm run test:e2e
cargo test --manifest-path src-tauri/Cargo.toml
npm run format:check
```

### Build the installer

On Windows, double-click `build_release.bat` to run every test and privacy check,
build the release, copy both publishable files into `releases/<version>-clean`,
print their SHA-256 hashes, and open that folder in Explorer. For an unattended
run that does not open Explorer, use `build_release.bat --no-open`.

The equivalent manual workflow is:

```powershell
npm ci
npm test
cargo test --manifest-path src-tauri/Cargo.toml
npm run format:check
$env:FOLDORY_SKIP_OPEN_BUILD = "1"
npm run tauri build
npm run privacy:check
Get-FileHash -Algorithm SHA256 `
  src-tauri/target/release/foldory.exe, `
  src-tauri/target/release/bundle/nsis/Foldory_1.2.3_x64-setup.exe
```

The release executable is written to `src-tauri/target/release/foldory.exe`, and the NSIS installer is written to `src-tauri/target/release/bundle/nsis/`.

Always build through `npm run tauri build`. The wrapper remaps local source and
user-profile paths, strips native symbols, removes PDB files, and fails the build
if a release artifact still contains a developer username or build-machine path.
Calling Cargo or the Tauri CLI directly bypasses these release protections.

Publish only the final executable or installer, never the full `target` directory.
Record the SHA-256 hashes and confirm that a downloaded copy of each published
artifact has the same hash before linking it publicly.

### Publish update information

Upload the Windows installer first, then upload `version.json` to
`https://foldory.reflect.ba/version/version.json`. Use the version embedded in the
installer and the path you gave its file on the website.

```json
{
  "version": "1.2.2",
  "installerPath": "/Foldory_1.2.2_x64-setup.exe"
}
```

`version` is a string in `x.x.x` format. `installerPath` can be a root-relative
path, a path relative to `version.json`, or a full HTTPS URL on
`foldory.reflect.ba`. Publish only after the installer URL serves the final file.
Users who enable **Settings → General → Automatically check for updates**
receive a prompt on startup when the published version is newer. They can then
download the installer to Downloads and choose when to run it.

Run the live check below to verify the published manifest and download its
installer to a temporary folder. The check allows you to test the hosted files
without launching the installer.

```powershell
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib updates::tests::live_manifest_and_installer -- --ignored --nocapture
```

## Tech stack

- [Tauri 2](https://tauri.app/) and Rust for the native application layer
- React 19 and TypeScript for the interface
- SQLite with FTS5 for local metadata and search
- CodeMirror 6 for text and code editing
- Vitest, Testing Library, and Playwright for automated checks

## Current scope

Foldory is currently a single-user Windows application. Git support is read-only, cloud sync is not included, and the Assistant can only write UTF-8 text files under the originating project's access rules. Project folders should still be backed up normally.

---

<p align="center">
  Built by <a href="https://reflect.ba/">Reflect</a>.
</p>
