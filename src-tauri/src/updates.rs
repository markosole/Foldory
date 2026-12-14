use reqwest::{redirect, Client, Response, StatusCode};
use semver::Version;
use serde::Deserialize;
use std::{
    io::Read,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{Manager, State};
use tokio::{io::AsyncWriteExt, sync::Mutex};
use url::Url;

const MANIFEST_URL: &str = "https://foldory.reflect.ba/version/version.json";
const MAX_MANIFEST_BYTES: usize = 16 * 1024;
const MAX_INSTALLER_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    version: String,
    installer_path: String,
}

struct Update {
    version: Version,
    installer_url: Url,
    downloaded: Option<PathBuf>,
}

#[derive(Default)]
pub(crate) struct UpdateState(Mutex<Option<Update>>);

fn release_for(
    manifest: Manifest,
    manifest_url: &Url,
    installed: &Version,
) -> Result<Option<Update>, String> {
    let version = Version::parse(&manifest.version)
        .ok()
        .filter(|version| version.pre.is_empty() && version.build.is_empty())
        .ok_or("The release version must use the format x.x.x.")?;
    if version <= *installed {
        return Ok(None);
    }
    let installer_url = manifest_url
        .join(&manifest.installer_path)
        .map_err(|_| "The release has an invalid installer path.")?;
    if installer_url.origin() != manifest_url.origin()
        || !installer_url.username().is_empty()
        || installer_url.password().is_some()
        || installer_url.fragment().is_some()
        || !installer_url.path().to_ascii_lowercase().ends_with(".exe")
    {
        return Err("The installer must be an HTTPS .exe on the Foldory download site.".into());
    }
    Ok(Some(Update {
        version,
        installer_url,
        downloaded: None,
    }))
}

fn client(site: &Url, timeout: Duration) -> Result<Client, String> {
    let origin = site.origin();
    Client::builder()
        .https_only(true)
        .redirect(redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() >= 5 || attempt.url().origin() != origin {
                attempt.error("Unexpected redirect from the Foldory download site")
            } else {
                attempt.follow()
            }
        }))
        .connect_timeout(Duration::from_secs(8))
        .read_timeout(Duration::from_secs(20))
        .timeout(timeout)
        .build()
        .map_err(|error| error.to_string())
}

async fn get(client: Client, url: Url) -> Result<Response, String> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if response.status() != StatusCode::OK {
        return Err(format!("The server returned HTTP {}.", response.status()));
    }
    Ok(response)
}

async fn fetch_release(installed: &Version) -> Result<Option<Update>, String> {
    let url = Url::parse(MANIFEST_URL).expect("valid update manifest URL");
    let mut response = get(client(&url, Duration::from_secs(12))?, url.clone()).await?;
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
        if body.len() + chunk.len() > MAX_MANIFEST_BYTES {
            return Err("The update manifest is too large.".into());
        }
        body.extend_from_slice(&chunk);
    }
    let manifest = serde_json::from_slice(&body).map_err(|_| "The update manifest is invalid.")?;
    release_for(manifest, &url, installed)
}

#[tauri::command]
pub(crate) async fn check_for_update(
    app: tauri::AppHandle,
    state: State<'_, UpdateState>,
) -> Result<Option<String>, String> {
    let mut pending = state.0.lock().await;
    *pending = fetch_release(&app.package_info().version).await?;
    Ok(pending.as_ref().map(|update| update.version.to_string()))
}

async fn save_installer(
    mut response: Response,
    directory: &Path,
    version: &Version,
) -> Result<PathBuf, String> {
    if response
        .content_length()
        .is_some_and(|size| size > MAX_INSTALLER_BYTES)
    {
        return Err("The installer exceeds the download size limit.".into());
    }
    let save_error = |error: std::io::Error| format!("Could not save the installer: {error}");
    tokio::fs::create_dir_all(directory)
        .await
        .map_err(save_error)?;
    let temporary = tempfile::Builder::new()
        .prefix(".foldory-update-")
        .suffix(".part")
        .tempfile_in(directory)
        .map_err(save_error)?;
    let mut file = tokio::fs::File::from_std(temporary.reopen().map_err(save_error)?);
    let mut bytes = 0;
    while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
        bytes += chunk.len() as u64;
        if bytes > MAX_INSTALLER_BYTES {
            return Err("The installer exceeds the download size limit.".into());
        }
        file.write_all(&chunk).await.map_err(save_error)?;
    }
    file.flush().await.map_err(save_error)?;
    drop(file);

    let mut header = [0; 2];
    if bytes < 2
        || temporary
            .reopen()
            .and_then(|mut file| file.read_exact(&mut header))
            .is_err()
        || &header != b"MZ"
    {
        return Err("The downloaded file is not a Windows executable.".into());
    }
    let path = directory.join(format!("Foldory_{version}_x64-setup.exe"));
    let path = match temporary.persist_noclobber(&path) {
        Ok(_) => path,
        Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
            let path = directory.join(format!(
                "Foldory_{version}_{}-setup.exe",
                uuid::Uuid::new_v4()
            ));
            error
                .file
                .persist_noclobber(&path)
                .map_err(|error| save_error(error.error))?;
            path
        }
        Err(error) => return Err(save_error(error.error)),
    };
    #[cfg(windows)]
    {
        // Keep Windows' Internet-zone handling when the filesystem supports it.
        let mut zone = path.as_os_str().to_os_string();
        zone.push(":Zone.Identifier");
        let _ = tokio::fs::write(zone, "[ZoneTransfer]\r\nZoneId=3\r\n").await;
    }
    Ok(path)
}

#[tauri::command]
pub(crate) async fn download_update(
    app: tauri::AppHandle,
    state: State<'_, UpdateState>,
) -> Result<String, String> {
    let mut pending = state.0.lock().await;
    let update = pending
        .as_mut()
        .ok_or("No update is available to download.")?;
    if let Some(path) = update.downloaded.as_ref().filter(|path| path.is_file()) {
        return Ok(path.to_string_lossy().into_owned());
    }
    let directory = app
        .path()
        .download_dir()
        .map_err(|error| error.to_string())?;
    let url = &update.installer_url;
    let response = get(client(url, Duration::from_secs(300))?, url.clone()).await?;
    let path = save_installer(response, &directory, &update.version).await?;
    let display = path.to_string_lossy().into_owned();
    update.downloaded = Some(path);
    Ok(display)
}

#[tauri::command]
pub(crate) async fn run_update_installer(state: State<'_, UpdateState>) -> Result<(), String> {
    let pending = state.0.lock().await;
    let path = pending
        .as_ref()
        .and_then(|update| update.downloaded.as_ref())
        .filter(|path| path.is_file())
        .ok_or("The installer is missing. Download the update again.")?;
    #[cfg(windows)]
    return crate::integrations::shell_open(path.as_os_str(), path.parent());
    #[cfg(not(windows))]
    {
        let _ = path;
        Err("This installer runs on Windows.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Write},
        net::TcpListener,
    };

    #[test]
    fn only_a_newer_numeric_release_with_a_foldory_installer_is_offered() {
        let url = Url::parse(MANIFEST_URL).unwrap();
        let installed = Version::new(1, 2, 2);
        let release = |version: &str, installer_path: &str| {
            release_for(
                Manifest {
                    version: version.into(),
                    installer_path: installer_path.into(),
                },
                &url,
                &installed,
            )
        };
        let path = "/releases/custom name.EXE";
        assert!(release("1.2.1", path).unwrap().is_none());
        assert!(release("1.2.2", path).unwrap().is_none());
        assert_eq!(
            release("1.10.0", path)
                .unwrap()
                .unwrap()
                .installer_url
                .as_str(),
            "https://foldory.reflect.ba/releases/custom%20name.EXE"
        );
        assert_eq!(
            release("1.2.3", "setup.exe")
                .unwrap()
                .unwrap()
                .installer_url
                .as_str(),
            "https://foldory.reflect.ba/version/setup.exe"
        );
        for invalid in ["1.3", "1.3.0-beta.1", "1.03.0", "1.3.0+build"] {
            assert!(release(invalid, path).is_err());
        }
        for invalid in [
            "http://foldory.reflect.ba/setup.exe",
            "https://example.com/setup.exe",
            "https://user:pass@foldory.reflect.ba/setup.exe",
            "/releases/setup.zip",
        ] {
            assert!(release("1.2.3", invalid).is_err());
        }
        assert!(serde_json::from_str::<Manifest>(
            r#"{"version":123,"installerPath":"/setup.exe"}"#
        )
        .is_err());
    }

    async fn local_download(body: &'static [u8], content_length: usize) -> Response {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!(
            "http://{}/setup.exe",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            for line in BufReader::new(&stream).lines() {
                if line.unwrap().is_empty() {
                    break;
                }
            }
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {content_length}\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
            stream.write_all(body).unwrap();
        });
        get(
            Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap(),
            url,
        )
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn downloads_only_complete_executables_and_preserves_existing_files() {
        let directory = tempfile::tempdir().unwrap();
        let version = Version::new(1, 2, 3);
        let existing = directory.path().join("Foldory_1.2.3_x64-setup.exe");
        std::fs::write(&existing, b"existing installer").unwrap();
        for (body, length) in [(&b"<html>"[..], 6), (&b"MZ"[..], 10)] {
            let response = local_download(body, length).await;
            assert!(save_installer(response, directory.path(), &version)
                .await
                .is_err());
            assert_eq!(directory.path().read_dir().unwrap().count(), 1);
        }
        let body = b"MZtest installer";
        let response = local_download(body, body.len()).await;
        let saved = save_installer(response, directory.path(), &version)
            .await
            .unwrap();
        assert_ne!(saved, existing);
        assert_eq!(std::fs::read(saved).unwrap(), body);
        assert_eq!(std::fs::read(existing).unwrap(), b"existing installer");
        assert_eq!(directory.path().read_dir().unwrap().count(), 2);
    }

    #[tokio::test]
    #[ignore = "Downloads the live Windows installer to a temporary directory"]
    async fn live_manifest_and_installer() {
        let installed = Version::parse(env!("CARGO_PKG_VERSION")).unwrap();
        let update = fetch_release(&Version::new(0, 0, 0))
            .await
            .expect("fetch live manifest")
            .expect("manifest advertises a release");
        let offered = fetch_release(&installed).await.unwrap();
        assert_eq!(
            offered.as_ref().map(|release| &release.version),
            (update.version > installed).then_some(&update.version)
        );

        let directory = tempfile::tempdir().unwrap();
        let response = get(
            client(&update.installer_url, Duration::from_secs(60)).unwrap(),
            update.installer_url.clone(),
        )
        .await
        .expect("download the installer advertised by the manifest");
        let saved = save_installer(response, directory.path(), &update.version)
            .await
            .expect("save the downloaded Windows installer");
        println!(
            "Installed version: {installed}. Advertised version: {}. Update offered: {}. Downloaded {} ({} bytes).",
            update.version,
            offered.is_some(),
            update.installer_url,
            std::fs::metadata(saved).unwrap().len()
        );
    }
}
