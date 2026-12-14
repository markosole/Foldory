use crate::{
    core::{link_or_reparse, Core},
    integrations::hidden_command,
    models::{GitChange, GitCommit, GitInfo, GitRepositories},
};
use std::collections::VecDeque;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const MAX_GIT_OUTPUT: usize = 1024 * 1024;
const GIT_TIMEOUT: Duration = Duration::from_secs(12);

struct Output {
    status: ExitStatus,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

fn drain(mut stream: impl Read, limit: usize) -> Vec<u8> {
    let mut saved = Vec::new();
    let mut buffer = [0u8; 8192];
    loop {
        match stream.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(count) => {
                let keep = count.min(limit.saturating_sub(saved.len()));
                saved.extend_from_slice(&buffer[..keep]);
            }
        }
    }
    saved
}

fn git_output(root: &Path, args: &[&str]) -> Result<Output, String> {
    let mut command = hidden_command(if cfg!(windows) { "git.exe" } else { "git" });
    command
        .args([
            "--no-optional-locks",
            "-c",
            "core.quotepath=false",
            "-c",
            "core.fsmonitor=false",
            "-C",
        ])
        .arg(root)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env_remove("GIT_COMMON_DIR")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|error| {
        format!("Git is unavailable: {error}. Install Git for Windows and restart the app.")
    })?;
    let out = child.stdout.take().ok_or("Could not read Git output.")?;
    let err = child
        .stderr
        .take()
        .ok_or("Could not read Git error output.")?;
    let out_reader = thread::spawn(move || drain(out, MAX_GIT_OUTPUT));
    let err_reader = thread::spawn(move || drain(err, 64 * 1024));
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) if started.elapsed() < GIT_TIMEOUT => thread::sleep(Duration::from_millis(30)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                break Err("Git took too long. Check the repository and try Refresh.".to_string());
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                break Err(format!("Could not read Git process status: {error}"));
            }
        }
    }?;
    // A Git helper can inherit pipes and keep them open after Git exits.
    while !out_reader.is_finished() || !err_reader.is_finished() {
        if started.elapsed() >= GIT_TIMEOUT {
            return Err("Timed out reading Git output. Try Refresh.".into());
        }
        thread::sleep(Duration::from_millis(5));
    }
    let stdout = out_reader
        .join()
        .map_err(|_| "Could not read Git output.")?;
    let stderr = err_reader
        .join()
        .map_err(|_| "Could not read Git errors.")?;
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

// Discover markers only. Running Git on every folder is slow and can mistake
// repositories above the project for repositories belonging to the project.
const MAX_DIRECTORIES: usize = 12_000;
const MAX_ENTRIES: usize = 120_000;
const MAX_REPOSITORIES: usize = 160;
const MAX_CHANGES: usize = 500;
const MAX_BRANCHES: usize = 200;

fn skipped(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        ".git"
            | ".hg"
            | ".svn"
            | "node_modules"
            | ".pnpm"
            | ".yarn"
            | "target"
            | ".venv"
            | "__pycache__"
            | ".next"
            | ".cache"
            | ".gradle"
            | "vendor"
    )
}

fn marker(root: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(root.join(".git")) {
        Ok(meta) => Ok(!link_or_reparse(&meta) && (meta.is_dir() || meta.is_file())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("Could not inspect the Git marker: {error}")),
    }
}

pub fn repositories(core: &Core, project_id: &str) -> Result<GitRepositories, String> {
    let root = core.validated_path(project_id, "")?;
    let mut result = GitRepositories {
        paths: vec![],
        partial: false,
    };
    let mut pending = VecDeque::from([root.clone()]);
    let started = Instant::now();
    let mut remaining = MAX_ENTRIES;
    let mut scheduled = 1;
    'scan: while let Some(folder) = pending.pop_front() {
        if started.elapsed() > Duration::from_secs(5) {
            result.partial = true;
            break;
        }
        // Recheck queued folders in case they were replaced during discovery.
        if !fs::symlink_metadata(&folder).is_ok_and(|meta| meta.is_dir() && !link_or_reparse(&meta))
        {
            result.partial = true;
            continue;
        }
        match marker(&folder) {
            Ok(true) => {
                let relative = folder.strip_prefix(&root).expect("queued project path");
                result
                    .paths
                    .push(relative.to_string_lossy().replace('\\', "/"));
                if result.paths.len() == MAX_REPOSITORIES {
                    result.partial = true;
                    break;
                }
            }
            Ok(false) => {}
            Err(_) => result.partial = true,
        }
        let Ok(entries) = fs::read_dir(&folder) else {
            result.partial = true;
            continue;
        };
        for entry in entries {
            if remaining == 0 || started.elapsed() > Duration::from_secs(5) {
                result.partial = true;
                break 'scan;
            }
            remaining -= 1;
            let Ok(entry) = entry else {
                result.partial = true;
                continue;
            };
            let Ok(kind) = entry.file_type() else {
                result.partial = true;
                continue;
            };
            if !kind.is_dir() || skipped(&entry.file_name().to_string_lossy()) {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                result.partial = true;
                continue;
            };
            if link_or_reparse(&meta) {
                continue;
            }
            if scheduled >= MAX_DIRECTORIES {
                result.partial = true;
                continue;
            }
            scheduled += 1;
            pending.push_back(entry.path());
        }
    }
    result.paths.sort_by_cached_key(|path| path.to_lowercase());
    Ok(result)
}

fn parse_changes(output: &[u8]) -> Vec<GitChange> {
    // Porcelain -z puts the destination first and never quotes filenames.
    let mut fields = output.split(|byte| *byte == 0);
    let mut changes = vec![];
    while let Some(record) = fields.next() {
        if record.len() < 4 || changes.len() > MAX_CHANGES {
            break;
        }
        let status = String::from_utf8_lossy(&record[..2]).into_owned();
        let previous_path = if status.contains(['R', 'C']) {
            fields
                .next()
                .map(|value| String::from_utf8_lossy(value).into_owned())
        } else {
            None
        };
        changes.push(GitChange {
            status,
            path: String::from_utf8_lossy(&record[3..]).into_owned(),
            previous_path,
        });
    }
    changes
}

fn parse_commits(log: &str) -> Vec<GitCommit> {
    // NUL separates every field, including the complete multi-line message.
    let mut parts = log.split('\0');
    let mut commits = vec![];
    while let (Some(hash), Some(author), Some(date), Some(subject), Some(message)) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) {
        commits.push(GitCommit {
            hash: hash.into(),
            author: author.into(),
            date: date.into(),
            subject: subject.into(),
            message: message.trim_end().into(),
        });
    }
    commits
}

fn failure(command: &str, output: &Output) -> String {
    format!(
        "Could not read Git {command}: {}",
        String::from_utf8_lossy(&output.stderr)
            .trim()
            .chars()
            .take(400)
            .collect::<String>()
    )
}

pub fn git_info(
    core: &Core,
    project_id: &str,
    path: &str,
    history_ref: Option<&str>,
) -> Result<GitInfo, String> {
    let root = core.validated_path(project_id, path)?;
    if path.split(['/', '\\']).any(skipped) || !root.is_dir() {
        return Err("Choose a repository folder inside this project.".into());
    }
    let mut info = GitInfo {
        available: true,
        is_repo: false,
        branch: String::new(),
        branches: vec![],
        branches_limited: false,
        changes: vec![],
        commits: vec![],
        message: String::new(),
    };
    if !marker(&root)? {
        info.message =
            "This folder has no Git repository. Refresh to scan the project again.".into();
        return Ok(info);
    }
    let repo = match git_output(&root, &["rev-parse", "--show-toplevel"]) {
        Ok(output) => output,
        Err(error) => {
            info.available = false;
            info.message = error;
            return Ok(info);
        }
    };
    if !repo.status.success() {
        info.message = failure("repository", &repo);
        return Ok(info);
    }
    let git_root = PathBuf::from(String::from_utf8_lossy(&repo.stdout).trim_end());
    if git_root.canonicalize().as_ref().ok() != Some(&root) {
        info.message = "The selected folder is not the root of this Git working tree.".into();
        return Ok(info);
    }
    info.is_repo = true;
    let branch = git_output(&root, &["symbolic-ref", "--quiet", "--short", "HEAD"])?;
    info.branch = if branch.status.success() {
        String::from_utf8_lossy(&branch.stdout).trim().to_string()
    } else {
        let head = git_output(&root, &["rev-parse", "--short", "HEAD"])?;
        if !head.status.success() {
            return Err(failure("HEAD", &head));
        }
        format!(
            "detached · {}",
            String::from_utf8_lossy(&head.stdout).trim()
        )
    };
    let refs = git_output(
        &root,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            &format!("--count={}", MAX_BRANCHES + 1),
            "--format=%(refname)",
            "refs/heads/",
            "refs/remotes/",
        ],
    )?;
    if !refs.status.success() {
        return Err(failure("branches", &refs));
    }
    info.branches = String::from_utf8_lossy(&refs.stdout)
        .lines()
        .map(str::to_string)
        .collect();
    info.branches_limited = info.branches.len() > MAX_BRANCHES;
    info.branches.truncate(MAX_BRANCHES);
    // Accept only exact refs returned by Git, never revision expressions or flags.
    if history_ref.is_some_and(|name| !info.branches.iter().any(|branch| branch == name)) {
        return Err(
            "That branch is no longer available. Refresh to read the current branch.".into(),
        );
    }
    let status = git_output(
        &root,
        &["status", "--porcelain=v1", "-z", "--untracked-files=normal"],
    )?;
    if !status.status.success() {
        return Err(failure("status", &status));
    }
    info.changes = parse_changes(&status.stdout);
    info.message = if info.changes.len() > MAX_CHANGES || status.stdout.len() == MAX_GIT_OUTPUT {
        info.changes.truncate(MAX_CHANGES);
        format!("Showing the first {} changed paths", info.changes.len())
    } else {
        match info.changes.len() {
            0 => "Working tree clean".into(),
            1 => "1 changed path".into(),
            count => format!("{count} changed paths"),
        }
    };
    let log = git_output(
        &root,
        &[
            "log",
            "-20",
            "-z",
            "--no-show-signature",
            "--format=%h%x00%an%x00%aI%x00%s%x00%B",
            history_ref.unwrap_or("HEAD"),
            "--",
        ],
    )?;
    if log.status.success() {
        info.commits = parse_commits(&String::from_utf8_lossy(&log.stdout));
        if log.stdout.len() == MAX_GIT_OUTPUT {
            info.message.push_str(" · Commit output limited to 1 MiB");
        }
    } else if history_ref.is_some()
        || git_output(&root, &["rev-parse", "--verify", "--quiet", "HEAD"])?
            .status
            .success()
    {
        return Err(failure("history", &log));
    }
    Ok(info)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn commits_preserve_unicode_and_delimit_subject() {
        let commits = parse_commits(
            "a12\0Alex Doe\0date\0First commit\0First commit\0b34\0Sam\0date\0Next Ž\0Next Ž\0",
        );
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].author, "Alex Doe");
        assert_eq!(commits[1].subject, "Next Ž");
        assert!(parse_commits("garbage").is_empty());
    }
    #[test]
    fn drain_is_bounded() {
        assert_eq!(drain(&b"abcdef"[..], 3), b"abc");
    }

    #[test]
    fn git_reads_real_repository_and_uncommitted_changes() {
        let temporary = tempfile::tempdir().unwrap();
        let source = temporary.path().join("sources");
        let project = source.join("Unicode Ž project");
        std::fs::create_dir_all(&project).unwrap();
        let core = Core::new(temporary.path().join("app-data")).unwrap();
        let data = core.add_source(source.to_str().unwrap()).unwrap();
        let id = &data.projects[0].id;
        let empty = git_info(&core, id, "", None).unwrap();
        assert!(!empty.is_repo);
        assert!(git_output(&project, &["init", "-b", "main"])
            .unwrap()
            .status
            .success());
        std::fs::write(project.join("PROJECT.md"), "# A test project\n").unwrap();
        assert!(git_output(&project, &["add", "PROJECT.md"])
            .unwrap()
            .status
            .success());
        assert!(git_output(
            &project,
            &[
                "-c",
                "user.name=Test Author",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-m",
                "First project commit"
            ]
        )
        .unwrap()
        .status
        .success());
        std::fs::write(project.join("notes.txt"), "untracked\n").unwrap();
        assert_eq!(repositories(&core, id).unwrap().paths, [""]);
        let info = git_info(&core, id, "", None).unwrap();
        assert!(info.available && info.is_repo);
        assert_eq!(info.branch, "main");
        assert_eq!(info.commits.len(), 1);
        assert_eq!(info.commits[0].subject, "First project commit");
        assert!(info
            .changes
            .iter()
            .any(|change| change.path.contains("notes.txt")));
    }

    fn run(root: &Path, args: &[&str]) {
        let output = git_output(root, args).unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[test]
    fn discovery_handles_siblings_nested_worktrees_and_invalid_selections() {
        let temporary = tempfile::tempdir().unwrap();
        let source = temporary.path().join("sources");
        let project = source.join("Demo");
        let app = project.join("App");
        let nested = app.join("modules/empty");
        fs::create_dir_all(&nested).unwrap();
        let core = Core::new(temporary.path().join("app-data")).unwrap();
        let data = core.add_source(source.to_str().unwrap()).unwrap();
        let id = &data.projects[0].id;
        assert!(repositories(&core, id).unwrap().paths.is_empty());
        run(&app, &["init", "-b", "main"]);
        run(&nested, &["init", "-b", "new"]);
        run(
            &app,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "--allow-empty",
                "-m",
                "Subject",
                "-m",
                "Full message",
            ],
        );
        run(&app, &["worktree", "add", "-b", "other", "../Landing"]);
        fs::create_dir_all(app.join("node_modules/ignored/.git")).unwrap();
        fs::create_dir_all(app.join(".git/internal/.git")).unwrap();
        let result = repositories(&core, id).unwrap();
        assert_eq!(result.paths, ["App", "App/modules/empty", "Landing"]);
        assert!(!result.partial);
        let empty = git_info(&core, id, "App/modules/empty", None).unwrap();
        assert_eq!(empty.branch, "new");
        assert!(empty.commits.is_empty());
        let worktree = git_info(&core, id, "Landing", Some("refs/heads/main")).unwrap();
        assert_eq!(worktree.branch, "other");
        assert!(worktree.branches.contains(&"refs/heads/main".to_string()));
        assert_eq!(worktree.commits[0].message, "Subject\n\nFull message");
        assert!(!git_info(&core, id, "App/modules", None).unwrap().is_repo);
        for path in [
            "../Demo",
            "/outside",
            "App/.git",
            "App\\node_modules\\ignored",
        ] {
            assert!(git_info(&core, id, path, None).is_err());
        }
        assert!(git_info(&core, id, "App", Some("--all")).is_err());
        run(&app, &["checkout", "--detach"]);
        assert!(git_info(&core, id, "App", None)
            .unwrap()
            .branch
            .starts_with("detached"));
    }

    #[test]
    fn partial_discovery_reports_when_the_repository_limit_is_reached() {
        let temporary = tempfile::tempdir().unwrap();
        let source = temporary.path().join("sources");
        let project = source.join("Demo");
        fs::create_dir_all(&project).unwrap();
        let core = Core::new(temporary.path().join("app-data")).unwrap();
        let data = core.add_source(source.to_str().unwrap()).unwrap();
        for n in 0..=MAX_REPOSITORIES {
            fs::create_dir_all(project.join(n.to_string()).join(".git")).unwrap();
        }
        let result = repositories(&core, &data.projects[0].id).unwrap();
        assert_eq!(result.paths.len(), MAX_REPOSITORIES);
        assert!(result.partial);
    }

    #[test]
    fn parse_renames_and_multiline_history() {
        let changes = parse_changes(b"R  dest/sub file\0old file\0?? untracked/\0 M path\0");
        assert_eq!(changes.len(), 3);
        assert_eq!(changes[0].previous_path.as_deref(), Some("old file"));
        assert_eq!(changes[0].path, "dest/sub file");
        assert_eq!(changes[2].status, " M");
        let commits =
            parse_commits("aaa\0A\0date\0one\0one\n\ndetails\n\0bbb\0B\0date\0two\0two\n\0");
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[1].hash, "bbb");
    }
}
