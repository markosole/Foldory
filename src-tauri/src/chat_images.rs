use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

const MAX_BYTES: usize = 5 * 1024 * 1024;
const MAX_IMAGES: usize = 4;
const LIMIT_ERROR: &str = "Paste up to four images, 5 MiB total.";
const TYPE_ERROR: &str = "Paste a valid PNG, JPEG or WebP image.";

pub fn advertised_support(model: &Value) -> Option<bool> {
    model
        .pointer("/capabilities/vision")
        .and_then(Value::as_bool)
        .or_else(|| {
            [
                "/architecture/input_modalities",
                "/input_modalities",
                "/inputModalities",
            ]
            .iter()
            .find_map(|path| model.pointer(path)?.as_array().filter(|v| !v.is_empty()))
            .map(|items| items.iter().any(|item| item == "image"))
        })
}

// Only inline, size-bounded raster data can reach the provider. Never resolve a
// clipboard path, file URL or external resource on the user's behalf.
pub fn validate(images: &[String], supported: bool) -> Result<(), String> {
    if !images.is_empty() && !supported {
        return Err("Choose a model with image input before sending pasted images.".into());
    }
    if images.len() > MAX_IMAGES {
        return Err(LIMIT_ERROR.into());
    }
    let mut remaining = MAX_BYTES;
    for url in images {
        let (prefix, data) = url.split_once(',').ok_or(TYPE_ERROR)?;
        if data.len() > remaining.div_ceil(3) * 4 {
            return Err(LIMIT_ERROR.into());
        }
        let bytes = STANDARD.decode(data).map_err(|_| TYPE_ERROR)?;
        remaining = remaining.checked_sub(bytes.len()).ok_or(LIMIT_ERROR)?;
        let valid = match prefix {
            "data:image/png;base64" => {
                bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.get(12..16) == Some(b"IHDR")
            }
            "data:image/jpeg;base64" => {
                bytes.starts_with(b"\xff\xd8\xff") && bytes.ends_with(b"\xff\xd9")
            }
            "data:image/webp;base64" => {
                bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP")
            }
            _ => false,
        };
        if !valid {
            return Err(TYPE_ERROR.into());
        }
    }
    Ok(())
}

pub fn attach(messages: &mut [Value], images: Vec<String>) -> Result<(), String> {
    if images.is_empty() {
        return Ok(());
    }
    let last = messages
        .last_mut()
        .filter(|m| m["role"] == "user")
        .ok_or("Could not attach the image to the current message.")?;
    let mut parts = vec![json!({"type":"text","text":last["content"]})];
    parts.extend(
        images
            .into_iter()
            .map(|url| json!({"type":"image_url","image_url":{"url":url}})),
    );
    last["content"] = Value::Array(parts);
    Ok(())
}

// The app-server accepts image inputs separately from the text prompt.
pub fn take_images(messages: &mut [Value]) -> Vec<String> {
    let Some(last) = messages.last_mut().filter(|m| m["role"] == "user") else {
        return Vec::new();
    };
    let Some(parts) = last["content"].as_array() else {
        return Vec::new();
    };
    let images = parts
        .iter()
        .filter_map(|v| v.pointer("/image_url/url")?.as_str().map(str::to_owned))
        .collect();
    last["content"] = parts.first().map_or(Value::Null, |v| v["text"].clone());
    images
}

#[cfg(test)]
mod tests {
    use super::*;
    const PIXEL: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

    #[test]
    fn inline_images_only_reach_the_current_user_turn() {
        let mut messages = vec![
            json!({"role":"user","content":"earlier"}),
            json!({"role":"user","content":"describe"}),
        ];
        let text = messages.clone();
        let urls = vec![PIXEL.to_owned()];
        validate(&urls, true).unwrap();
        attach(&mut messages, urls.clone()).unwrap();
        assert_eq!(messages[0], text[0]);
        assert_eq!(messages[1]["content"][1]["image_url"]["url"], PIXEL);
        assert_eq!(take_images(&mut messages), urls);
        assert_eq!(messages, text);
    }

    #[test]
    fn rejects_bad_images_before_sending() {
        for bad in [
            "https://example.com/image.jpg",
            "file:///C:/test",
            "data:image/png;base64,eA==",
            "data:image/svg+xml;base64,AAAA",
            "data:image/jpeg;base64,!!",
        ] {
            assert!(validate(&[bad.into()], true).is_err());
        }
        assert!(validate(&[PIXEL.into()], false).is_err());
        assert!(validate(&vec![PIXEL.into(); 5], true).is_err());
        assert!(validate(
            &[format!("data:image/png;base64,{}", "A".repeat(7_000_000))],
            true
        )
        .is_err());
        assert_eq!(
            advertised_support(&json!({"architecture":{"input_modalities":["text","image"]}})),
            Some(true)
        );
        assert_eq!(
            advertised_support(&json!({"input_modalities":["text"]})),
            Some(false)
        );
        assert_eq!(advertised_support(&json!({"id":"custom"})), None);
    }
}
