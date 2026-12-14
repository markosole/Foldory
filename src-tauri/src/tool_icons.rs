use base64::{engine::general_purpose::STANDARD, Engine};
const PREFIX: &str = "data:image/png;base64,";

pub fn valid(value: &str) -> bool {
    let Some(encoded) = value.strip_prefix(PREFIX).filter(|s| s.len() <= 32768) else {
        return false;
    };
    let Ok(bytes) = STANDARD.decode(encoded) else {
        return false;
    };
    bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        && bytes.len() >= 33
        && [16, 20]
            .iter()
            .all(|i| (1..=64).contains(&u32::from_be_bytes(bytes[*i..*i + 4].try_into().unwrap())))
}

#[tauri::command]
pub async fn choose_executable() -> Option<String> {
    rfd::AsyncFileDialog::new()
        .set_title("Choose an executable")
        .add_filter("Applications", &["exe"])
        .pick_file()
        .await
        .map(|p| p.path().to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn tool_icon(executable: String) -> Option<String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || extract(executable.trim()))
        .await
        .ok()
        .flatten();
    #[cfg(not(windows))]
    {
        let _ = executable;
        None
    }
}

#[cfg(windows)]
fn extract(name: &str) -> Option<String> {
    use std::{os::windows::ffi::OsStrExt, path::Path, ptr::null_mut};
    use windows_sys::Win32::{
        Graphics::Gdi::*,
        UI::{Shell::ExtractIconExW, WindowsAndMessaging::*},
    };
    if name.is_empty() || name.contains(['\0', '\r', '\n']) || name.len() > 2048 {
        return None;
    }
    let path = Path::new(name);
    let local =
        |p: &Path| p.is_absolute() && !p.to_string_lossy().starts_with(['\\', '/']) && p.is_file();
    let file = if path.is_absolute() {
        path.to_owned()
    } else {
        if path.components().count() != 1 {
            return None;
        }
        let exe = if path.extension().is_none() {
            format!("{name}.exe")
        } else {
            name.to_string()
        };
        std::env::split_paths(&std::env::var_os("PATH")?)
            .map(|dir| dir.join(&exe))
            .find(|p| local(p))?
    };
    if !file.extension()?.eq_ignore_ascii_case("exe") || !local(&file) {
        return None;
    }
    let wide: Vec<_> = file.as_os_str().encode_wide().chain([0]).collect();
    let mut info = BITMAPINFO::default();
    info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
    info.bmiHeader.biWidth = 32;
    info.bmiHeader.biHeight = -32;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    let mut rgba = [0u8; 32 * 32 * 4];
    // Extract the icon resource without starting the program. Draw on two
    // backgrounds to recover alpha for both mask-based and modern icons.
    unsafe {
        let mut icon = null_mut();
        if ExtractIconExW(wide.as_ptr(), 0, &mut icon, null_mut(), 1) != 1 || icon.is_null() {
            return None;
        }
        let dc = CreateCompatibleDC(null_mut());
        if dc.is_null() {
            DestroyIcon(icon);
            return None;
        }
        let mut bits = null_mut();
        let bmp = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        let mut ok = false;
        if !bmp.is_null() && !bits.is_null() {
            let old = SelectObject(dc, bmp);
            if !old.is_null() {
                let draw = |fill| {
                    std::ptr::write_bytes(bits.cast::<u8>(), fill, 4096);
                    DrawIconEx(dc, 0, 0, icon, 32, 32, 0, null_mut(), DI_NORMAL) != 0
                        && GdiFlush() != 0
                };
                if draw(0) {
                    std::ptr::copy_nonoverlapping(bits.cast::<u8>(), rgba.as_mut_ptr(), 4096);
                    if draw(255) {
                        let white = std::slice::from_raw_parts(bits.cast::<u8>(), 4096);
                        for (pixel, bg) in rgba.chunks_exact_mut(4).zip(white.chunks_exact(4)) {
                            let alpha = 255 - bg[0].saturating_sub(pixel[0]);
                            pixel.swap(0, 2);
                            pixel[3] = alpha;
                            if alpha > 0 {
                                ok = true;
                                for c in &mut pixel[..3] {
                                    *c = ((*c as u16 * 255 / alpha as u16).min(255)) as u8;
                                }
                            }
                        }
                    }
                }
                SelectObject(dc, old);
            }
        }
        if !bmp.is_null() {
            DeleteObject(bmp);
        }
        DeleteDC(dc);
        DestroyIcon(icon);
        if !ok {
            return None;
        }
    }
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, 32, 32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.write_header().ok()?.write_image_data(&rgba).ok()?;
    Some(format!("{PREFIX}{}", STANDARD.encode(bytes)))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn reads_real_windows_icon_without_launching_and_rejects_bad_sources() {
        let exe = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32/cmd.exe");
        let icon = extract(exe.to_str().unwrap()).unwrap();
        assert!(valid(&icon));
        assert!(extract("cmd").is_some());
        assert!(extract(r"\\server\share\tool.exe").is_none());
        assert!(extract("cmd.exe /c").is_none());
        assert!(!valid("https://example.com/image.png"));
        assert!(!valid("data:image/png;base64,YQ=="));
    }
}
