use crate::core::{Core, FileOperationKind, FileOperationRequest, FileOperationResult, MAX_EDIT};
use crate::models::{Bootstrap, FileDocument, FileSettings};
use crate::{work, NativeState};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, EventTarget, Manager, State, WebviewUrl, WebviewWindow};
use uuid::Uuid;

const CHANGED: &str = "file-document-changed";
const BINDING_CHANGED: &str = "file-window-binding-changed";
const WINDOW_PREFIX: &str = "file-window-";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    project_id: String,
    path: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Draft {
    content: String,
    revision: String,
    saved_at: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    document_id: String,
    version: u64,
    sequence: u64,
    content: String,
    revision: String,
    dirty: bool,
    error: String,
    unavailable: bool,
    conflict_revision: Option<String>,
    recovery: Option<Draft>,
    draft_error: bool,
}

struct Document {
    key: PathBuf,
    target: Target,
    snapshot: Snapshot,
    saved: String,
}

#[derive(Clone)]
struct View {
    label: String,
    key: PathBuf,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ViewOptions {
    mode: Option<String>,
    wrap: Option<bool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WindowInfo {
    #[serde(flatten)]
    target: Target,
    project_name: String,
    color: String,
    preferences: FileSettings,
    options: ViewOptions,
    project_available: bool,
}

struct FileWindow {
    info: WindowInfo,
    ready: bool,
}

#[derive(Default)]
struct Registry {
    windows: HashMap<String, FileWindow>,
    documents: HashMap<PathBuf, Document>,
    views: HashMap<String, View>,
    shutdown: bool,
    flush_requests:
        HashMap<String, HashMap<String, tokio::sync::oneshot::Sender<Result<(), String>>>>,
}

#[derive(Clone)]
pub(crate) struct FileWindows {
    registry: Arc<Mutex<Registry>>,
    recovery_dir: Arc<PathBuf>,
}

impl FileWindows {
    pub(crate) fn new(data: &Path) -> Self {
        Self {
            registry: Arc::default(),
            recovery_dir: Arc::new(data.join("editor-recovery")),
        }
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Registry>, String> {
        self.registry.lock().map_err(|error| error.to_string())
    }

    fn draft_path(&self, key: &Path) -> PathBuf {
        let hash = Sha256::digest(key.as_os_str().as_encoded_bytes());
        self.recovery_dir.join(format!("{hash:x}.json"))
    }

    fn store(&self, document: &mut Document) {
        let snapshot = &document.snapshot;
        let draft = if snapshot.dirty {
            Some(Draft {
                content: snapshot.content.clone(),
                revision: snapshot.revision.clone(),
                saved_at: SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64,
            })
        } else {
            snapshot.recovery.clone()
        };
        let target = self.draft_path(&document.key);
        let result = if let Some(draft) = draft {
            (|| -> Result<(), std::io::Error> {
                std::fs::create_dir_all(self.recovery_dir.as_ref())?;
                let mut temp = tempfile::NamedTempFile::new_in(self.recovery_dir.as_ref())?;
                serde_json::to_writer(&mut temp, &draft)?;
                temp.flush()?;
                temp.persist(&target)?;
                Ok(())
            })()
        } else {
            std::fs::remove_file(target).or_else(|error| {
                if error.kind() == std::io::ErrorKind::NotFound {
                    Ok(())
                } else {
                    Err(error)
                }
            })
        };
        document.snapshot.draft_error = result.is_err();
    }

    pub(crate) fn authorize_preview(&self, label: &str, project: &str) -> Result<(), String> {
        if label == "main"
            || self.lock()?.windows.get(label).is_some_and(|window| {
                window.info.target.project_id == project && window.info.project_available
            })
        {
            Ok(())
        } else {
            Err("This preview does not belong to the file window’s project.".into())
        }
    }

    pub(crate) fn project_changed(&self, app: &AppHandle, project_id: Option<&str>) {
        if let Ok(registry) = self.lock() {
            for (label, window) in &registry.windows {
                if project_id.is_none_or(|id| id == window.info.target.project_id) {
                    let _ = app.emit_to(EventTarget::webview_window(label), BINDING_CHANGED, ());
                }
            }
        }
    }

    pub(crate) fn cleanup(&self, app: &AppHandle, label: &str) {
        if let Ok(mut registry) = self.lock() {
            registry.windows.remove(label);
            for requests in registry.flush_requests.values_mut() {
                if let Some(request) = requests.remove(label) {
                    let _ = request.send(Ok(()));
                }
            }
            let views: Vec<_> = registry
                .views
                .iter()
                .filter(|(_, view)| view.label == label)
                .map(|(id, _)| id.clone())
                .collect();
            for id in views {
                registry.detach(app, &id);
            }
        }
    }

    pub(crate) fn file_operation(
        &self,
        core: &Core,
        app: &AppHandle,
        project: &str,
        request: &FileOperationRequest,
        confirmation: &str,
    ) -> Result<FileOperationResult, String> {
        let mut registry = self.lock()?;
        let paths: Vec<_> = request
            .paths
            .iter()
            .filter_map(|path| core.validated_path(project, path).ok())
            .collect();
        if request.kind != FileOperationKind::Copy {
            let keys: Vec<_> = registry
                .documents
                .keys()
                .filter(|key| paths.iter().any(|path| key.starts_with(path)))
                .cloned()
                .collect();
            for key in keys {
                self.save(core, app, &mut registry, &key, None)?;
            }
        }
        let result = core.execute_file_operation(project, request, confirmation)?;
        if request.kind != FileOperationKind::Copy {
            for (label, window) in &mut registry.windows {
                if window.info.target.project_id != project {
                    continue;
                }
                for item in &result.completed {
                    let path = &window.info.target.path;
                    if let Some(suffix) = path_suffix(path, &item.source) {
                        if let Some(destination) = &item.destination {
                            window.info.target.path = format!("{destination}{suffix}");
                            let _ = app.emit_to(
                                EventTarget::webview_window(label),
                                BINDING_CHANGED,
                                (),
                            );
                        }
                        break;
                    }
                }
            }
        }
        let keys: Vec<_> = registry
            .documents
            .keys()
            .filter(|key| paths.iter().any(|path| key.starts_with(path)))
            .cloned()
            .collect();
        for key in keys {
            self.reconcile(core, app, &mut registry, &key);
        }
        Ok(result)
    }

    pub(crate) fn change_source(
        &self,
        core: &Core,
        app: &AppHandle,
        source_id: &str,
        change: impl FnOnce() -> Result<Bootstrap, String>,
    ) -> Result<Bootstrap, String> {
        let projects: HashSet<_> = core
            .projects()?
            .into_iter()
            .filter(|project| project.source_id == source_id)
            .map(|project| project.id)
            .collect();
        let mut registry = self.lock()?;
        let keys: Vec<_> = registry
            .documents
            .iter()
            .filter(|(_, doc)| projects.contains(&doc.target.project_id))
            .map(|(key, _)| key.clone())
            .collect();
        for key in &keys {
            self.save(core, app, &mut registry, key, None)?;
        }
        let updated = change()?;
        for key in &keys {
            self.reconcile(core, app, &mut registry, key);
        }
        drop(registry);
        self.project_changed(app, None);
        Ok(updated)
    }

    fn reconcile(&self, core: &Core, app: &AppHandle, registry: &mut Registry, key: &Path) {
        let Some(document) = registry.documents.get_mut(key) else {
            return;
        };
        let snapshot = &mut document.snapshot;
        let target = &document.target;
        match read(core, target) {
            Ok(disk)
                if disk.revision == snapshot.revision
                    && !snapshot.unavailable
                    && snapshot.conflict_revision.is_none() =>
            {
                return
            }
            Ok(disk) => {
                if snapshot.dirty && disk.revision != snapshot.revision {
                    if snapshot.conflict_revision.as_ref() == Some(&disk.revision) {
                        return;
                    }
                    snapshot.conflict_revision = Some(disk.revision);
                    snapshot.error = "The file changed on disk. Your edits are preserved.".into();
                } else {
                    if snapshot.content != disk.content {
                        snapshot.version += 1;
                    }
                    document.saved = disk.content.clone();
                    snapshot.content = disk.content;
                    snapshot.revision = disk.revision;
                    snapshot.error.clear();
                    snapshot.conflict_revision = None;
                    snapshot.dirty = false;
                }
                snapshot.unavailable = false;
            }
            Err(error) => {
                if snapshot.unavailable && snapshot.error == error {
                    return;
                }
                snapshot.unavailable = true;
                snapshot.conflict_revision = None;
                snapshot.error = error;
            }
        }
        snapshot.sequence += 1;
        registry.notify(app, key);
    }

    fn save(
        &self,
        core: &Core,
        app: &AppHandle,
        registry: &mut Registry,
        key: &Path,
        reviewed: Option<&str>,
    ) -> Result<(), String> {
        let Some(document) = registry.documents.get_mut(key) else {
            return Ok(());
        };
        if !document.snapshot.dirty {
            return Ok(());
        }
        let target = &document.target;
        let result = read(core, target).and_then(|disk| {
            let accepted = reviewed.unwrap_or(&document.snapshot.revision);
            if accepted != disk.revision {
                document.snapshot.conflict_revision = Some(disk.revision);
                return Err("The file changed on disk. Your edits are preserved.".into());
            }
            core.write_file(
                &target.project_id,
                &target.path,
                &document.snapshot.content,
                Some(accepted),
                false,
            )
        });
        let snapshot = &mut document.snapshot;
        match &result {
            Ok(saved) => {
                document.saved = saved.content.clone();
                snapshot.revision = saved.revision.clone();
                snapshot.dirty = false;
                snapshot.error.clear();
                snapshot.unavailable = false;
                snapshot.conflict_revision = None;
            }
            Err(error) => snapshot.error = error.clone(),
        }
        snapshot.sequence += 1;
        self.store(document);
        registry.notify(app, key);
        result.map(|_| ())
    }

    pub(crate) fn flush_all(
        &self,
        core: &Core,
        app: &AppHandle,
        shutdown: bool,
    ) -> Result<(), String> {
        let mut registry = self.lock()?;
        let keys: Vec<_> = registry.documents.keys().cloned().collect();
        for key in keys {
            if let Err(error) = self.save(core, app, &mut registry, &key, None) {
                if let Some((label, _)) = registry.windows.iter().find(|(label, _)| {
                    registry
                        .views
                        .values()
                        .any(|view| view.key == key && view.label == **label)
                }) {
                    if let Some(window) = app.get_webview_window(label) {
                        let _ = window.set_focus();
                    }
                }
                return Err(error);
            }
        }
        registry.shutdown |= shutdown;
        Ok(())
    }
}

impl Registry {
    fn key(&self, view_id: &str, label: &str) -> Result<PathBuf, String> {
        self.views
            .get(view_id)
            .filter(|view| view.label == label)
            .map(|view| view.key.clone())
            .ok_or_else(|| "This editor view is no longer connected.".to_string())
    }

    fn notify(&self, app: &AppHandle, key: &Path) {
        let Some(document) = self.documents.get(key) else {
            return;
        };
        let labels: HashSet<_> = self
            .views
            .values()
            .filter(|view| view.key == key)
            .map(|view| &view.label)
            .collect();
        for label in labels {
            let _ = app.emit_to(
                EventTarget::webview_window(label),
                CHANGED,
                &document.snapshot,
            );
        }
    }

    fn detach(&mut self, app: &AppHandle, id: &str) {
        if let Some(view) = self.views.remove(id) {
            if let Some(document) = self.documents.get_mut(&view.key) {
                if !document.snapshot.dirty
                    && !self.views.values().any(|other| other.key == view.key)
                {
                    self.documents.remove(&view.key);
                    return;
                }
            }
            self.notify(app, &view.key);
        }
    }
}

fn path_suffix<'a>(path: &'a str, parent: &str) -> Option<&'a str> {
    let prefix = path.get(..parent.len())?;
    let suffix = &path[parent.len()..];
    let same = if cfg!(windows) {
        prefix.to_lowercase() == parent.to_lowercase()
    } else {
        prefix == parent
    };
    (same && (suffix.is_empty() || suffix.starts_with('/'))).then_some(suffix)
}

fn read(core: &Core, target: &Target) -> Result<FileDocument, String> {
    if !core.project(&target.project_id)?.available {
        return Err("The project is unavailable. Reconnect its source and try again.".into());
    }
    core.read_file(&target.project_id, &target.path)
}

fn title(info: &WindowInfo) -> String {
    format!(
        "{} - {}",
        info.project_name,
        info.target
            .path
            .rsplit('/')
            .next()
            .unwrap_or(&info.target.path)
    )
}

pub(crate) fn is_file_window(label: &str) -> bool {
    label.starts_with(WINDOW_PREFIX)
}

pub(crate) fn allowed(command: &str) -> bool {
    matches!(
        command,
        "file_window_info"
            | "file_window_ready"
            | "file_window_close"
            | "file_window_zoom"
            | "file_window_return"
            | "file_document_join"
            | "file_document_leave"
            | "file_document_snapshot"
            | "file_document_edit"
            | "file_document_save"
            | "file_document_recover"
            | "read_preview_asset"
            | "read_file"
            | "open_external_url"
            | "file_window_flushed"
    )
}

#[cfg(windows)]
fn install_zoom_accelerators(window: &WebviewWindow) {
    use webview2_com::AcceleratorKeyPressedEventHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetKeyState, VK_ADD, VK_CONTROL, VK_MENU, VK_OEM_MINUS, VK_OEM_PLUS, VK_SUBTRACT,
    };
    let app = window.app_handle().clone();
    let label = window.label().to_owned();
    let _ = window.with_webview(move |webview| {
        // The controller sees accelerator keys even when the sandboxed preview has focus.
        let callback = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            unsafe {
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
                let mut key = 0;
                args.KeyEventKind(&mut kind)?;
                args.VirtualKey(&mut key)?;
                if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                    || GetKeyState(i32::from(VK_CONTROL)) >= 0
                    || GetKeyState(i32::from(VK_MENU)) < 0
                {
                    return Ok(());
                }
                let step = match key as u16 {
                    VK_OEM_PLUS | VK_ADD => 10,
                    VK_OEM_MINUS | VK_SUBTRACT => -10,
                    0x30 | 0x60 => 0,
                    _ => return Ok(()),
                };
                args.SetHandled(true)?;
                let app = app.clone();
                let label = label.clone();
                // Post the notification after the native accelerator callback returns.
                tauri::async_runtime::spawn(async move {
                    let _ = app.emit_to(
                        EventTarget::webview_window(label),
                        "file-window-zoom-step",
                        step,
                    );
                });
            }
            Ok(())
        }));
        let mut token = 0;
        unsafe {
            let _ = webview
                .controller()
                .add_AcceleratorKeyPressed(&callback, &mut token);
        }
    });
}

#[tauri::command]
pub(crate) async fn show_file_window(
    app: AppHandle,
    state: State<'_, NativeState>,
    project_id: String,
    path: String,
    options: ViewOptions,
) -> Result<(), String> {
    let path = path.replace('\\', "/");
    let target = Target { project_id, path };
    let prepared = target.clone();
    let info = work(state.core.clone(), move |core| {
        read(core, &prepared)?;
        let project = core.project(&prepared.project_id)?;
        Ok(WindowInfo {
            target: prepared,
            project_name: if project.alias.trim().is_empty() {
                project.name
            } else {
                project.alias.trim().to_owned()
            },
            color: project.color,
            preferences: core.settings()?.files,
            options,
            project_available: true,
        })
    })
    .await?;
    let (label, offset) = {
        let mut registry = state.file_windows.lock()?;
        if registry.shutdown || !registry.flush_requests.is_empty() {
            return Err("Foldory is saving or closing its file windows.".into());
        }
        if let Some((label, entry)) = registry.windows.iter().find(|(_, entry)| {
            let existing = &entry.info.target;
            existing.project_id == target.project_id
                && path_suffix(&existing.path, &target.path) == Some("")
        }) {
            let existing = entry.ready.then(|| app.get_webview_window(label)).flatten();
            drop(registry);
            if let Some(window) = existing {
                window.unminimize().map_err(|error| error.to_string())?;
                window.set_focus().map_err(|error| error.to_string())?;
            }
            return Ok(());
        }
        let label = format!("{WINDOW_PREFIX}{}", Uuid::new_v4());
        let offset = registry.windows.len() % 6;
        registry.windows.insert(
            label.clone(),
            FileWindow {
                info: info.clone(),
                ready: false,
            },
        );
        (label, offset)
    };
    let mut builder =
        tauri::WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
            .title(title(&info))
            .visible(false)
            .inner_size(850.0, 620.0)
            .min_inner_size(370.0, 300.0)
            .theme(Some(tauri::Theme::Dark))
            .disable_drag_drop_handler()
            .zoom_hotkeys_enabled(false)
            .background_color(tauri::window::Color(23, 24, 25, 255));
    if let Some(monitor) = app
        .get_webview_window("main")
        .and_then(|window| window.current_monitor().ok().flatten())
    {
        let work = monitor.work_area();
        let scale = monitor.scale_factor();
        let shift = offset as f64 * 24.0;
        let w = work.size.width as f64 / scale;
        let h = work.size.height as f64 / scale;
        builder = builder.position(
            work.position.x as f64 / scale
                + ((w - 850.0) / 2.0 + shift).clamp(0.0, (w - 850.0).max(0.0)),
            work.position.y as f64 / scale
                + ((h - 620.0) / 2.0 + shift).clamp(0.0, (h - 620.0).max(0.0)),
        );
    } else {
        builder = builder.center();
    }
    let window = match builder.build() {
        Ok(window) => window,
        Err(error) => {
            state.file_windows.cleanup(&app, &label);
            return Err(error.to_string());
        }
    };
    #[cfg(windows)]
    install_zoom_accelerators(&window);
    #[cfg(not(windows))]
    let _ = window;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(12)).await;
        let state = app.state::<NativeState>();
        let stalled = state
            .file_windows
            .lock()
            .ok()
            .and_then(|registry| registry.windows.get(&label).map(|entry| !entry.ready))
            .unwrap_or(false);
        if stalled {
            if let Some(window) = app.get_webview_window(&label) {
                let _ = window.destroy();
            }
            let _ = app.emit_to(
                EventTarget::webview_window("main"),
                "file-window-error",
                "The file window could not start. The main tab remains open.",
            );
        }
    });
    Ok(())
}

#[tauri::command]
pub(crate) async fn file_window_info(
    window: WebviewWindow,
    state: State<'_, NativeState>,
) -> Result<WindowInfo, String> {
    let mut info = state
        .file_windows
        .lock()?
        .windows
        .get(window.label())
        .map(|entry| entry.info.clone())
        .ok_or("Unknown file window.")?;
    let id = info.target.project_id.clone();
    let metadata = work(state.core.clone(), move |core| {
        Ok((core.project(&id).ok(), core.settings()?.files))
    })
    .await?;
    info.project_available = metadata.0.as_ref().is_some_and(|project| project.available);
    if let Some(project) = metadata.0 {
        info.project_name = if project.alias.trim().is_empty() {
            project.name
        } else {
            project.alias.trim().to_owned()
        };
        info.color = project.color;
    }
    info.preferences = metadata.1;
    if let Some(entry) = state.file_windows.lock()?.windows.get_mut(window.label()) {
        // A filesystem operation can update the binding while metadata loads.
        info.target = entry.info.target.clone();
        entry.info = info.clone();
    }
    window
        .set_title(&title(&info))
        .map_err(|error| error.to_string())?;
    Ok(info)
}

#[tauri::command]
pub(crate) fn file_window_ready(
    window: WebviewWindow,
    state: State<'_, NativeState>,
) -> Result<(), String> {
    state
        .file_windows
        .lock()?
        .windows
        .get_mut(window.label())
        .ok_or("Unknown file window.")?
        .ready = true;
    window
        .show()
        .and_then(|_| window.set_focus())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn file_window_close(window: WebviewWindow) -> Result<(), String> {
    if !is_file_window(window.label()) {
        return Err("Select a file window to close.".into());
    }
    window.destroy().map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn file_window_zoom(window: WebviewWindow, percent: u8) -> Result<(), String> {
    if !is_file_window(window.label()) {
        return Err("Select a file window to zoom.".into());
    }
    window
        .set_zoom(f64::from(percent.clamp(75, 175)) / 100.0)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn file_window_return(
    window: WebviewWindow,
    state: State<'_, NativeState>,
) -> Result<(), String> {
    let info = state
        .file_windows
        .lock()?
        .windows
        .get(window.label())
        .map(|entry| entry.info.target.clone())
        .ok_or("Unknown file window.")?;
    window
        .app_handle()
        .emit_to(
            EventTarget::webview_window("main"),
            "file-window-return",
            (&info, window.label()),
        )
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn file_window_returned(
    app: AppHandle,
    label: String,
    accepted: bool,
) -> Result<(), String> {
    if !is_file_window(&label) {
        return Err("Unknown file window.".into());
    }
    if accepted {
        let main = app
            .get_webview_window("main")
            .ok_or("The main window is unavailable.")?;
        main.unminimize()
            .and_then(|_| main.set_focus())
            .map_err(|error| error.to_string())?;
    }
    app.emit_to(
        EventTarget::webview_window(label),
        "file-window-returned",
        accepted,
    )
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn file_window_count(state: State<'_, NativeState>) -> Result<usize, String> {
    Ok(state.file_windows.lock()?.windows.len())
}

#[tauri::command]
pub(crate) fn file_window_flushed(
    window: WebviewWindow,
    state: State<'_, NativeState>,
    request_id: String,
    error: Option<String>,
) -> Result<(), String> {
    if let Some(request) = state
        .file_windows
        .lock()?
        .flush_requests
        .get_mut(&request_id)
        .and_then(|requests| requests.remove(window.label()))
    {
        let _ = request.send(error.map_or(Ok(()), Err));
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn flush_file_windows(
    app: AppHandle,
    state: State<'_, NativeState>,
    shutdown: bool,
) -> Result<(), String> {
    let files = state.file_windows.clone();
    let request_id = Uuid::new_v4().to_string();
    let waiting = {
        let mut registry = files.lock()?;
        if !registry.flush_requests.is_empty() {
            return Err("Foldory is already saving its file windows.".into());
        }
        let mut senders = HashMap::new();
        let mut waiting = Vec::new();
        for (label, window) in &registry.windows {
            if window.ready {
                let (send, receive) = tokio::sync::oneshot::channel();
                senders.insert(label.clone(), send);
                waiting.push((label.clone(), receive));
            }
        }
        registry.flush_requests.insert(request_id.clone(), senders);
        waiting
    };
    let labels: Vec<_> = waiting.iter().map(|(label, _)| label.clone()).collect();
    for label in &labels {
        let _ = app.emit_to(
            EventTarget::webview_window(label),
            "file-window-flush",
            (&request_id, shutdown),
        );
    }
    let acknowledged = tokio::time::timeout(Duration::from_secs(8), async {
        for (_, receiver) in waiting {
            receiver
                .await
                .map_err(|_| "A file window stopped responding while saving.")??;
        }
        Ok::<(), String>(())
    })
    .await
    .unwrap_or_else(|_| {
        Err("A file window did not finish saving. Resolve its edits before closing Foldory.".into())
    });
    let handle = app.clone();
    let result = if acknowledged.is_ok() {
        let files = files.clone();
        work(state.core.clone(), move |core| {
            files.flush_all(core, &handle, shutdown)
        })
        .await
    } else {
        acknowledged
    };
    files.lock()?.flush_requests.remove(&request_id);
    if result.is_err() || !shutdown {
        for label in labels {
            let _ = app.emit_to(
                EventTarget::webview_window(label),
                "file-window-flush-finished",
                &request_id,
            );
        }
    }
    result?;
    if shutdown {
        for (label, window) in app.webview_windows() {
            if is_file_window(&label) {
                window.destroy().map_err(|error| error.to_string())?;
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn file_document_join(
    window: WebviewWindow,
    state: State<'_, NativeState>,
    view_id: String,
    project_id: String,
    path: String,
) -> Result<Snapshot, String> {
    let label = window.label().to_owned();
    let files = state.file_windows.clone();
    work(state.core.clone(), move |core| {
        let target = Target { project_id, path };
        let mut registry = files.lock()?;
        if label != "main"
            && !registry.windows.get(&label).is_some_and(|entry| {
                entry.info.target.project_id == target.project_id
                    && entry.info.target.path == target.path
            })
        {
            return Err("This document is outside the file window’s binding.".into());
        }
        let key = core.validated_path(&target.project_id, &target.path)?;
        if !registry.documents.contains_key(&key) {
            let disk = read(core, &target)?;
            let recovery = std::fs::read(files.draft_path(&key))
                .ok()
                .and_then(|data| serde_json::from_slice::<Draft>(&data).ok())
                .filter(|draft| draft.content != disk.content);
            registry.documents.insert(
                key.clone(),
                Document {
                    key: key.clone(),
                    target,
                    saved: disk.content.clone(),
                    snapshot: Snapshot {
                        document_id: Uuid::new_v4().to_string(),
                        version: 0,
                        sequence: 0,
                        content: disk.content,
                        revision: disk.revision,
                        dirty: false,
                        error: String::new(),
                        unavailable: false,
                        conflict_revision: None,
                        recovery,
                        draft_error: false,
                    },
                },
            );
        }
        if registry.views.contains_key(&view_id) {
            return Err("This editor view is already registered.".into());
        }
        registry.views.insert(
            view_id,
            View {
                label,
                key: key.clone(),
            },
        );
        files.reconcile(core, window.app_handle(), &mut registry, &key);
        Ok(registry.documents[&key].snapshot.clone())
    })
    .await
}

#[tauri::command]
pub(crate) fn file_document_leave(
    window: WebviewWindow,
    state: State<'_, NativeState>,
    view_id: String,
) -> Result<(), String> {
    let mut registry = state.file_windows.lock()?;
    registry.key(&view_id, window.label())?;
    registry.detach(window.app_handle(), &view_id);
    Ok(())
}

#[tauri::command]
pub(crate) async fn file_document_snapshot(
    window: WebviewWindow,
    state: State<'_, NativeState>,
    view_id: String,
    reconcile: bool,
) -> Result<Snapshot, String> {
    let files = state.file_windows.clone();
    work(state.core.clone(), move |core| {
        let mut registry = files.lock()?;
        let key = registry.key(&view_id, window.label())?;
        if reconcile {
            files.reconcile(core, window.app_handle(), &mut registry, &key);
        }
        Ok(registry.documents[&key].snapshot.clone())
    })
    .await
}

#[tauri::command]
pub(crate) async fn file_document_edit(
    window: WebviewWindow,
    state: State<'_, NativeState>,
    view_id: String,
    version: u64,
    content: String,
) -> Result<Snapshot, String> {
    if content.len() > MAX_EDIT as usize || content.contains('\0') {
        return Err("Edits must be UTF-8 text up to 2 MiB.".into());
    }
    let files = state.file_windows.clone();
    let app = window.app_handle().clone();
    let (key, snapshot) = work(state.core.clone(), move |_| {
        let mut registry = files.lock()?;
        let key = registry.key(&view_id, window.label())?;
        if registry.shutdown { return Err("Foldory is closing.".into()); }
        let document = registry.documents.get_mut(&key).ok_or("The document is unavailable.")?;
        let snapshot = &mut document.snapshot;
        if snapshot.unavailable || snapshot.version != version {
            return Err("The shared document changed while you were editing. Your input is available as a local draft.".into());
        }
        snapshot.content = content;
        snapshot.dirty = snapshot.content != document.saved;
        snapshot.version += 1;
        snapshot.sequence += 1;
        files.store(document);
        registry.notify(window.app_handle(), &key);
        let snapshot = registry.documents[&key].snapshot.clone();
        Ok((key, snapshot))
    }).await?;
    let scheduled_version = snapshot.version;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(650)).await;
        let state = app.state::<NativeState>();
        let files = state.file_windows.clone();
        let handle = app.clone();
        let _ = work(state.core.clone(), move |core| {
            let mut registry = files.lock()?;
            if registry.documents.get(&key).is_some_and(|doc| {
                doc.snapshot.version == scheduled_version && doc.snapshot.error.is_empty()
            }) {
                files.save(core, &handle, &mut registry, &key, None)?;
            }
            if !registry.views.values().any(|view| view.key == key)
                && registry
                    .documents
                    .get(&key)
                    .is_some_and(|doc| !doc.snapshot.dirty)
            {
                registry.documents.remove(&key);
            }
            Ok(())
        })
        .await;
    });
    Ok(snapshot)
}

#[tauri::command]
pub(crate) async fn file_document_save(
    window: WebviewWindow,
    state: State<'_, NativeState>,
    view_id: String,
    reviewed: Option<String>,
) -> Result<Snapshot, String> {
    let files = state.file_windows.clone();
    work(state.core.clone(), move |core| {
        let mut registry = files.lock()?;
        let key = registry.key(&view_id, window.label())?;
        files.save(
            core,
            window.app_handle(),
            &mut registry,
            &key,
            reviewed.as_deref(),
        )?;
        Ok(registry.documents[&key].snapshot.clone())
    })
    .await
}

#[tauri::command]
pub(crate) async fn file_document_recover(
    window: WebviewWindow,
    state: State<'_, NativeState>,
    view_id: String,
    reload: bool,
) -> Result<Snapshot, String> {
    let files = state.file_windows.clone();
    work(state.core.clone(), move |core| {
        let mut registry = files.lock()?;
        let key = registry.key(&view_id, window.label())?;
        let document = registry
            .documents
            .get_mut(&key)
            .ok_or("The document is unavailable.")?;
        let snapshot = &mut document.snapshot;
        if reload {
            let disk = read(core, &document.target)?;
            document.saved = disk.content.clone();
            snapshot.content = disk.content;
            snapshot.revision = disk.revision;
            snapshot.version += 1;
            snapshot.error.clear();
            snapshot.dirty = false;
            snapshot.unavailable = false;
            snapshot.conflict_revision = None;
        }
        snapshot.recovery = None;
        snapshot.sequence += 1;
        files.store(document);
        registry.notify(window.app_handle(), &key);
        Ok(registry.documents[&key].snapshot.clone())
    })
    .await
}
