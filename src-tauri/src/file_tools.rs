use crate::{
    core::{display_path, Core},
    integrations::{hidden_command, is_shell, spawn_tool},
    models::Settings,
    work, NativeState,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{State, WebviewWindow};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Location {
    Explorer,
    Tabs,
    Search,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct FileRule {
    pub extensions: Vec<String>,
    pub locations: Vec<Location>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Builtins {
    pub notepad: FileRule,
    pub batch: FileRule,
}

impl Default for Builtins {
    fn default() -> Self {
        serde_json::from_str(include_str!("../../src/openWithDefaults.json"))
            .expect("valid bundled Open with defaults")
    }
}

impl FileRule {
    fn validate(&self) -> Result<(), String> {
        if self.locations.len() > 3
            || self.extensions.len() > 200
            || (!self.locations.is_empty() && self.extensions.is_empty())
            || self.extensions.iter().any(|ext| {
                ext.is_empty()
                    || ext.len() > 64
                    || (ext != "*"
                        && !ext
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || b"_+-".contains(&c)))
            })
        {
            return Err(
                "Enter up to 200 file extensions such as txt, md or * for all files.".into(),
            );
        }
        Ok(())
    }

    fn accepts(&self, path: &Path, location: Location) -> bool {
        let ext = path
            .file_name()
            .and_then(|s| s.to_str())
            .and_then(|s| s.rsplit_once('.'))
            .map(|(_, ext)| ext);
        self.locations.contains(&location)
            && self
                .extensions
                .iter()
                .any(|s| s == "*" || ext.is_some_and(|ext| s.eq_ignore_ascii_case(ext)))
    }
}

pub(crate) fn validate(settings: &Settings) -> Result<(), String> {
    let builtin = &settings.open_with;
    builtin.notepad.validate()?;
    builtin.batch.validate()?;
    if builtin
        .batch
        .extensions
        .iter()
        .any(|ext| !matches!(ext.as_str(), "bat" | "cmd"))
    {
        return Err("Command Prompt accepts only .bat and .cmd files.".into());
    }
    for tool in &settings.tools {
        if !tool.folders
            && !tool
                .file
                .as_ref()
                .is_some_and(|rule| !rule.locations.is_empty())
        {
            return Err("Choose a location for this tool.".into());
        }
        if let Some(rule) = &tool.file {
            rule.validate()?;
            let exe = tool.executable.trim();
            if is_shell(exe)
                || exe.is_empty()
                || exe.ends_with('.')
                || exe != tool.executable
                || exe.contains(['\n', '\r', '\0', '"'])
                || (Path::new(exe).components().count() > 1 && !Path::new(exe).is_absolute())
            {
                return Err("For Open with choose an application executable by name or full path. Shells and scripts are not supported.".into());
            }
            if rule.args.len() > 100
                || rule.args.iter().filter(|arg| *arg == "{{file}}").count() != 1
                || rule.args.iter().any(|s| {
                    s.len() > 8192
                        || s.contains('\0')
                        || ["{{file}}", "{{project}}", "{{folder}}"]
                            .iter()
                            .any(|&token| s.contains(token) && s != token)
                })
            {
                return Err("Supply {{file}} exactly once as a separate file argument. Use separate arguments for {{project}} and {{folder}}.".into());
            }
        }
    }
    Ok(())
}

#[derive(Debug)]
struct Launch {
    file: PathBuf,
    folder: PathBuf,
    app: Option<(String, String, Vec<String>)>,
}

fn system_program(name: &str) -> Result<PathBuf, String> {
    let root = std::env::var_os("SystemRoot").ok_or("Windows system directory is unavailable.")?;
    Ok(PathBuf::from(root).join("System32").join(name))
}

fn resolve(
    core: &Core,
    project_id: &str,
    path: &str,
    location: Location,
    tool_id: &str,
) -> Result<Launch, String> {
    let file = core.validated_path(project_id, path)?;
    if !file.is_file() {
        return Err("Choose a regular file inside the project.".into());
    }
    let file = PathBuf::from(display_path(&file));
    let folder = file
        .parent()
        .ok_or("Cannot find the containing folder.")?
        .to_owned();
    let settings = core.settings()?;
    validate(&settings)?;
    let unavailable = "This tool is unavailable for this file. Check Settings → Tools & launchers.";
    let app = match tool_id {
        "batch" if settings.open_with.batch.accepts(&file, location) => {
            if file.to_string_lossy().starts_with(r"\\") {
                return Err("Command Prompt needs a local or mapped drive.".into());
            }
            None
        }
        "notepad" if settings.open_with.notepad.accepts(&file, location) => Some((
            "Notepad".into(),
            display_path(&system_program("notepad.exe")?),
            vec![display_path(&file)],
        )),
        _ => {
            let id = tool_id.strip_prefix("custom:").ok_or(unavailable)?;
            let tool = settings
                .tools
                .iter()
                .find(|t| t.id == id)
                .ok_or(unavailable)?;
            let rule = tool
                .file
                .as_ref()
                .filter(|r| r.accepts(&file, location))
                .ok_or(unavailable)?;
            let root = core.validated_path(project_id, "")?;
            // Substitute only whole arguments. Never re-evaluate tokens in a filename.
            let args = rule
                .args
                .iter()
                .map(|arg| match arg.as_str() {
                    "{{project}}" => display_path(&root),
                    "{{folder}}" => display_path(&folder),
                    "{{file}}" => display_path(&file),
                    _ => arg.clone(),
                })
                .collect();
            Some((tool.name.clone(), tool.executable.clone(), args))
        }
    };
    Ok(Launch { file, folder, app })
}

#[cfg(windows)]
fn batch_command(file: &Path, keep_open: bool) -> Result<std::process::Command, String> {
    use std::os::windows::process::CommandExt;
    let mut cmd = std::process::Command::new(system_program("cmd.exe")?);
    // CMD gets fixed syntax. /S removes the outer quotes and /V:OFF preserves
    // exclamation marks. The inner quotes enclose a single environment expansion.
    cmd.env("FOLDORY_BATCH_FILE", file)
        .args(["/D", "/V:OFF", "/S", if keep_open { "/K" } else { "/C" }])
        .raw_arg(r#"""%FOLDORY_BATCH_FILE%"""#);
    if keep_open {
        cmd.creation_flags(0x00000010);
    } else {
        cmd.creation_flags(0x08000000);
    }
    Ok(cmd)
}

#[tauri::command]
pub(crate) async fn open_with(
    state: State<'_, NativeState>,
    window: WebviewWindow,
    project_id: String,
    path: String,
    location: Location,
    tool_id: String,
) -> Result<(), String> {
    let check = move |core: &Core| resolve(core, &project_id, &path, location, &tool_id);
    let launch = work(state.core.clone(), check.clone()).await?;
    if let Some((name, executable, args)) = launch.app {
        let mut cmd = hidden_command(executable);
        cmd.args(args);
        return spawn_tool(cmd, &launch.folder, &name);
    }
    if !crate::inspector_commands::confirm(
        &window,
        "Run batch file in Command Prompt?",
        format!("This script can change files and run programs with your permissions. Run it only if you trust it.\n\n{}", launch.file.display()),
    ).await? {
        return Ok(());
    }
    let current = work(state.core.clone(), check).await?;
    if launch.file != current.file {
        return Err("The selected file changed. Please select it again.".into());
    }
    #[cfg(windows)]
    {
        crate::integrations::spawn_console(
            batch_command(&current.file, true)?,
            &current.folder,
            "Command Prompt",
        )
    }
    #[cfg(not(windows))]
    Err("Command Prompt requires Windows.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Tool;
    use std::fs;

    #[test]
    fn file_tools_migrate_and_validate_associations() {
        let mut legacy = serde_json::to_value(Settings::default()).unwrap();
        legacy.as_object_mut().unwrap().remove("openWith");
        legacy["tools"] = serde_json::json!([{"id":"a","name":"A","executable":"a.exe","args":[]}]);
        let mut settings: Settings = serde_json::from_value(legacy).unwrap();
        assert!(settings.tools[0].folders && settings.tools[0].file.is_none());
        let txt = Path::new("log.TXT");
        assert!(settings.open_with.notepad.accepts(txt, Location::Tabs));
        assert!(!settings.open_with.batch.accepts(txt, Location::Tabs));
        validate(&settings).unwrap();
        settings.open_with.batch.extensions.push("*".into());
        assert!(validate(&settings).is_err());
        settings.open_with.batch.extensions.pop();
        let mut file = settings.open_with.notepad.clone();
        file.args = vec!["--file={{file}}".into()];
        settings.tools[0].file = Some(file);
        assert!(validate(&settings).is_err());
        settings.tools[0].file.as_mut().unwrap().args = vec!["{{file}}".into()];
        for shell in [
            "CMD.EXE",
            "powershell",
            "run.bat",
            "unsafe.cmd",
            "pwsh.exe",
            "./app.exe",
        ] {
            settings.tools[0].executable = shell.into();
            assert!(validate(&settings).is_err(), "{shell}");
        }
    }

    #[test]
    fn file_tools_resolve_persisted_rules_without_interpreting_names() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("projects");
        let project = source.join("Alpha");
        let folder = project.join("a & b");
        let file = folder.join("{{project}} %TEMP% !.TXT");
        fs::create_dir_all(&folder).unwrap();
        fs::write(&file, "").unwrap();
        fs::write(folder.join("task.BAT"), "").unwrap();
        let db = dir.path().join("data");
        let core = Core::new(db.clone()).unwrap();
        let id = core.add_source(source.to_str().unwrap()).unwrap().projects[0]
            .id
            .clone();
        let mut settings = core.settings().unwrap();
        settings.tools.push(Tool {
            id: "one".into(),
            name: "Editor".into(),
            executable: "editor.exe".into(),
            icon: None,
            folders: false,
            args: vec![],
            file: Some(FileRule {
                extensions: vec!["txt".into()],
                locations: vec![Location::Search],
                args: ["--open", "{{file}}", "{{folder}}", "{{project}}"]
                    .map(String::from)
                    .into(),
            }),
        });
        core.save_settings(settings).unwrap();
        drop(core);
        let core = Core::new(db).unwrap();
        let path = "a & b/{{project}} %TEMP% !.TXT";
        let target = resolve(&core, &id, path, Location::Search, "custom:one").unwrap();
        assert_eq!(target.folder, folder);
        assert_eq!(
            target.app.unwrap().2,
            [
                "--open".to_owned(),
                display_path(&file),
                display_path(&folder),
                display_path(&project)
            ]
        );
        assert!(crate::integrations::launch_tool(&core, &id, "one", None)
            .unwrap_err()
            .contains("only configured"));
        assert!(resolve(&core, &id, path, Location::Explorer, "custom:one").is_err());
        assert!(resolve(&core, &id, path, Location::Search, "custom:missing").is_err());
        assert!(resolve(&core, &id, path, Location::Search, "batch").is_err());
        for invalid in ["a & b/task.BAT", "a & b", "../escape.txt", "missing.txt"] {
            assert!(resolve(&core, &id, invalid, Location::Search, "custom:one").is_err());
        }
        let batch = resolve(&core, &id, "a & b/task.BAT", Location::Explorer, "batch").unwrap();
        assert!(batch.app.is_none());
        assert_eq!(batch.folder, folder);
    }

    #[cfg(windows)]
    #[test]
    fn file_tools_batch_command_treats_metacharacters_as_literal_path() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("a & b (1) %TEMP% !test!.cmd");
        fs::write(&file, "@echo file-tools-test\r\n").unwrap();
        let output = batch_command(&file, false)
            .unwrap()
            .current_dir(temp.path())
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        assert_eq!(
            String::from_utf8_lossy(&output.stdout).trim(),
            "file-tools-test"
        );
    }
}
