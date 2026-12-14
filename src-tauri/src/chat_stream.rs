// Incrementally decode chat completions. The only output eligible for action
// validation is the final reconstructed message, never a partial preview.
use crate::ai_cli::ChatActivity;
use serde_json::{json, Value};
use std::collections::BTreeMap;

const INVALID: &str = "The endpoint sent a malformed chat stream. No file changes were applied.";
const INCOMPLETE: &str = "The chat stream ended before completion. No file changes were applied.";

pub fn text_content(value: &Value) -> Result<String, String> {
    match value {
        Value::Null => Ok(String::new()),
        Value::String(text) => Ok(text.clone()),
        Value::Array(parts) => parts
            .iter()
            .map(|part| {
                if matches!(part["type"].as_str(), Some("text" | "output_text")) {
                    part["text"].as_str().ok_or_else(|| INVALID.into())
                } else {
                    Err("Unsupported assistant content part.".into())
                }
            })
            .collect(),
        _ => Err("Unsupported assistant content.".into()),
    }
}

#[derive(Default)]
struct Tool {
    name: String,
    arguments: String,
}

#[derive(Default)]
struct Decoder {
    text: String,
    tools: BTreeMap<u64, Tool>,
    reason: Option<String>,
    done: bool,
    reasoning: bool,
    event: String,
}

impl Decoder {
    fn record(&mut self, data: &str, activity: &ChatActivity) -> Result<(), String> {
        if data.trim() == "[DONE]" {
            self.done = true;
            return Ok(());
        }
        let value: Value = serde_json::from_str(data).map_err(|_| INVALID)?;
        if !value["error"].is_null() || value["type"] == "error" {
            return Err(
                "The provider reported an error while streaming. No file changes were applied."
                    .into(),
            );
        }
        let choices = value["choices"].as_array().ok_or(INVALID)?;
        let Some(choice) = choices
            .iter()
            .find(|c| c["index"].is_null() || c["index"] == 0)
        else {
            // Usage-only tail and other completion candidates.
            return Ok(());
        };
        if !choice["error"].is_null() || self.reason.is_some() {
            return Err(INVALID.into());
        }
        let snapshot = choice["message"].is_object();
        let delta = if snapshot {
            &choice["message"]
        } else {
            &choice["delta"]
        };
        if !delta["function_call"].is_null() {
            return Err(
                "Legacy function calls are unsupported. No file changes were applied.".into(),
            );
        }
        if !delta.is_object() && choice["finish_reason"].is_null() {
            return Err(INVALID.into());
        }
        let text = text_content(&delta["content"])?;
        if !self.reasoning
            && self.text.is_empty()
            && text.is_empty()
            && ["reasoning", "reasoning_content", "reasoning_details"]
                .iter()
                .any(|key| !delta[*key].is_null())
        {
            // Show progress without forwarding private reasoning.
            activity.append("Thinking…", true);
            self.reasoning = true;
        }
        let suffix = if snapshot {
            text.strip_prefix(&self.text).ok_or(INVALID)?
        } else {
            &text
        };
        if !suffix.is_empty() {
            activity.append(suffix, self.text.is_empty());
            self.text.push_str(suffix);
        }
        if !delta["tool_calls"].is_null() {
            let calls = delta["tool_calls"].as_array().ok_or(INVALID)?;
            for (position, call) in calls.iter().enumerate() {
                let index = if snapshot {
                    position as u64
                } else {
                    call["index"].as_u64().ok_or(INVALID)?
                };
                if index >= 8 || (!call["type"].is_null() && call["type"] != "function") {
                    return Err(INVALID.into());
                }
                if self.tools.is_empty() {
                    activity.append("Preparing file changes…", true);
                }
                let tool = self.tools.entry(index).or_default();
                let function = &call["function"];
                if !function.is_object() {
                    return Err(INVALID.into());
                }
                for (field, target) in
                    [("name", &mut tool.name), ("arguments", &mut tool.arguments)]
                {
                    if !function[field].is_null() {
                        target.push_str(function[field].as_str().ok_or(INVALID)?);
                    }
                }
            }
        }
        if !choice["finish_reason"].is_null() {
            let reason = choice["finish_reason"].as_str().ok_or(INVALID)?;
            if !matches!(reason, "stop" | "length" | "content_filter" | "tool_calls") {
                return Err(INCOMPLETE.into());
            }
            self.reason = Some(reason.into());
        }
        Ok(())
    }

    fn line(&mut self, bytes: &[u8], ndjson: bool, activity: &ChatActivity) -> Result<(), String> {
        let line = std::str::from_utf8(bytes).map_err(|_| INVALID)?.trim();
        if ndjson && !line.is_empty() {
            return self.record(line, activity);
        }
        if let Some(data) = line.strip_prefix("data:") {
            if !self.event.is_empty() {
                self.event.push('\n');
            }
            self.event.push_str(data.trim_start());
        } else if line.is_empty() && !self.event.is_empty() {
            let event = std::mem::take(&mut self.event);
            self.record(&event, activity)?;
        } else if line.starts_with("event:") && line[6..].trim() == "error" {
            return Err(INCOMPLETE.into());
        }
        Ok(())
    }

    fn finish(self) -> Result<Value, String> {
        if (!self.done && self.reason.is_none())
            || (!self.tools.is_empty() && self.reason.as_deref() != Some("tool_calls"))
            || (self.reason.is_none() && self.text.contains("```project-actions"))
        {
            return Err(INCOMPLETE.into());
        }
        let mut calls = vec![];
        for (index, tool) in self.tools {
            if index != calls.len() as u64 {
                return Err(INVALID.into());
            }
            calls.push(json!({"type":"function", "function":{"name":tool.name,"arguments":tool.arguments}}));
        }
        Ok(
            json!({"choices":[{"finish_reason":self.reason,"message":{"content":self.text,"tool_calls":calls}}]}),
        )
    }
}

pub async fn read(
    mut response: reqwest::Response,
    activity: &ChatActivity,
    limit: u64,
) -> Result<Value, String> {
    let mime = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let ndjson = mime.contains("ndjson") || mime.contains("jsonl");
    let mut decoder = Decoder::default();
    let mut bytes = vec![];
    let mut cursor = 0;
    let mut start = 0;
    let mut streaming = ndjson;
    let too_large = "AI response exceeded the 2 MiB response limit.";
    if response.content_length().is_some_and(|size| size > limit) {
        return Err(too_large.into());
    }
    while let Some(chunk) = response.chunk().await.map_err(|_| INCOMPLETE)? {
        if (bytes.len() + chunk.len()) as u64 > limit {
            return Err(too_large.into());
        }
        bytes.extend_from_slice(&chunk);
        // Keep byte offsets until a complete UTF-8 line arrives. Some compatible
        // servers send SSE with an application/json header, or ignore stream.
        while cursor < bytes.len() {
            let end = cursor;
            cursor += 1;
            if bytes[end] != b'\n' {
                continue;
            }
            let line = bytes[start..end].trim_ascii();
            start = cursor;
            streaming |= line.starts_with(b"data:") || line.starts_with(b"event:");
            if streaming {
                decoder.line(line, ndjson, activity)?;
                if decoder.done {
                    return decoder.finish();
                }
            }
        }
    }
    let tail = bytes[start..].trim_ascii();
    if streaming || tail.starts_with(b"data:") {
        decoder.line(tail, ndjson, activity)?;
        decoder.line(b"", ndjson, activity)?;
        decoder.finish()
    } else {
        serde_json::from_slice(&bytes).map_err(|_| {
            "The endpoint returned invalid JSON. Check the base URL and API compatibility.".into()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        sync::Arc,
        time::Duration,
    };

    #[tokio::test]
    async fn preview_arrives_before_final_record_across_split_utf8() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let preview = Arc::new(ChatActivity::default());
        let observer = preview.clone();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut request = [0; 1024];
            assert_ne!(socket.read(&mut request).unwrap(), 0);
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"\xc3").unwrap();
            std::thread::sleep(Duration::from_millis(20));
            socket.write_all(b"\xa9\"}}]}\n\n").unwrap();
            for _ in 0..200 {
                if observer.text().as_deref() == Some("é") {
                    socket.write_all(b"data: {\"choices\":[{\"delta\":{\"content\":\"!\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n").unwrap();
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            panic!("No live preview before the final chunk");
        });
        let response = reqwest::get(format!("http://{addr}")).await.unwrap();
        let value = read(response, &preview, 4096).await.unwrap();
        server.join().unwrap();
        assert_eq!(value["choices"][0]["message"]["content"], "é!");
    }

    #[test]
    fn ndjson_deltas_with_final_snapshot_and_usage_are_not_duplicated() {
        let mut decoder = Decoder::default();
        let activity = ChatActivity::default();
        for item in [
            json!({"choices":[{"index":0,"delta":{"content":"draft"}}]}),
            json!({"choices":[{"index":0,"message":{"content":"draft complete"},"finish_reason":"stop"}]}),
            json!({"choices":[],"usage":{"completion_tokens":2}}),
        ] {
            decoder
                .line(item.to_string().as_bytes(), true, &activity)
                .unwrap();
        }
        assert_eq!(activity.text().unwrap(), "draft complete");
        assert_eq!(
            decoder.finish().unwrap()["choices"][0]["message"]["content"],
            "draft complete"
        );
    }
}
