use super::{Result, CODEX_PROFILE};
use std::{fs, path::Path};

pub(super) const ADVICE: &str = concat!(
    "Codex could not save encrypted credentials (persist_failed). ",
    "If the secrets file cannot be decrypted, use Repair sign-in storage, then sign in again."
);

// Raw CLI errors may contain tokens or URLs. Only expose a fixed diagnosis.
pub(super) fn persistence_error(error: &serde_json::Value) -> bool {
    let text = error.to_string().to_ascii_lowercase();
    [
        "persist_failed",
        "failed to decrypt secrets file",
        "failed to write oauth tokens to encrypted auth storage",
    ]
    .iter()
    .any(|needle| text.contains(needle))
}

#[tauri::command]
pub(crate) async fn repair_codex_storage(
    state: tauri::State<'_, crate::NativeState>,
    window: tauri::WebviewWindow,
) -> Result<bool> {
    let warning = concat!(
        "Use this only for an unreadable encrypted secrets file. ",
        "Foldory will move its Codex credentials to an encrypted backup in the same folder. ",
        "You will need to sign in again. Your regular Codex profile stays unchanged. Continue?"
    );
    if !crate::inspector_commands::confirm(&window, "Repair Codex sign-in storage?", warning.into())
        .await?
    {
        return Ok(false);
    }
    let _guard = CODEX_PROFILE
        .try_lock()
        .map_err(|_| "Codex is busy. Wait until it finishes and try again.")?;
    backup(&state.ai.dir)?;
    Ok(true)
}

fn backup(root: &Path) -> Result<()> {
    let profile = root.join("codex");
    let secrets = profile.join("secrets");
    let file = secrets.join("codex_auth.age");
    for path in [root, profile.as_path(), secrets.as_path(), file.as_path()] {
        let meta = fs::symlink_metadata(path).map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                "No encrypted Codex credentials found. Try signing in first."
            } else {
                "Cannot access the Codex profile. Check folder permissions."
            }
        })?;
        if crate::core::link_or_reparse(&meta)
            || (if path == file {
                !meta.is_file()
            } else {
                !meta.is_dir()
            })
        {
            return Err("Cannot repair a linked or unexpected Codex profile.".into());
        }
    }
    let target = secrets.join(format!("codex_auth.age.{}.bak", uuid::Uuid::new_v4()));
    fs::rename(file, target).map_err(|_| {
        "Could not back up the credentials. Check folder permissions and close other Codex processes.".to_owned()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn backup_only_moves_the_isolated_encrypted_file() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("codex/secrets");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("other"), "untouched").unwrap();
        assert!(backup(root.path()).is_err());
        fs::write(dir.join("codex_auth.age"), b"encrypted").unwrap();
        backup(root.path()).unwrap();
        assert!(!dir.join("codex_auth.age").exists());
        let copy = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .find(|p| !p.ends_with("other"))
            .unwrap();
        assert_eq!(copy.extension().unwrap(), "bak");
        assert_eq!(fs::read(copy).unwrap(), b"encrypted");
        assert_eq!(fs::read(dir.join("other")).unwrap(), b"untouched");
        fs::create_dir(dir.join("codex_auth.age")).unwrap();
        assert!(backup(root.path()).is_err());
    }
    #[test]
    fn recognises_storage_failures_only() {
        for e in [
            serde_json::json!({"error":{"code":"persist_failed"}}),
            serde_json::json!("Failed to decrypt secrets file"),
        ] {
            assert!(persistence_error(&e));
        }
        assert!(!persistence_error(&serde_json::json!("login cancelled")));
    }
}
