use super::{json, Result, Server, Tool, Value, MAX_RESULT};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::Semaphore,
    time::timeout,
};
static SLOTS: Semaphore = Semaphore::const_new(3);
const BUSY: &str = "Three MCP operations are running. Wait for one to finish.";
const INVALID: &str = "Invalid or incompatible MCP response.";
const IO_ERROR: &str =
    "MCP server stopped responding. Check its executable, arguments and stdio transport.";
const MAX_BYTES: usize = 1024 * 1024;
const REVISIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

struct Client {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    _cwd: tempfile::TempDir,
    remaining: usize,
    next: u32,
}

impl Client {
    async fn connect(server: &Server) -> Result<Self> {
        let cwd = tempfile::tempdir().map_err(|_| "Cannot create MCP working folder.")?;
        let mut cmd = Command::new(&server.executable);
        cmd.args(&server.args)
            .current_dir(cwd.path())
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        for key in ["SYSTEMROOT", "WINDIR", "TEMP", "TMP", "PATH", "LANG"] {
            if let Some(value) = std::env::var_os(key) {
                cmd.env(key, value);
            }
        }
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        let mut child = cmd.spawn().map_err(|_| "Cannot start MCP executable.")?;
        let mut c = Self {
            input: child.stdin.take().ok_or(IO_ERROR)?,
            output: BufReader::new(child.stdout.take().ok_or(IO_ERROR)?),
            child,
            _cwd: cwd,
            remaining: MAX_BYTES,
            next: 0,
        };
        let info = c
            .request(
                "initialize",
                json!({
                    "protocolVersion": REVISIONS[0], "capabilities": {},
                    "clientInfo": {"name": "Foldory", "version": env!("CARGO_PKG_VERSION")}
                }),
            )
            .await?;
        if !REVISIONS.contains(&info["protocolVersion"].as_str().unwrap_or_default())
            || !info["capabilities"]["tools"].is_object()
        {
            return Err(
                "This MCP server needs a compatible protocol version and tools capability.".into(),
            );
        }
        c.write(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await?;
        Ok(c)
    }

    async fn write(&mut self, msg: Value) -> Result<()> {
        let mut bytes = msg.to_string().into_bytes();
        bytes.push(b'\n');
        self.input
            .write_all(&bytes)
            .await
            .map_err(|_| IO_ERROR.to_string())
    }
    async fn request(&mut self, method: &str, params: Value) -> Result<Value> {
        self.next += 1;
        self.write(json!({"jsonrpc":"2.0","id":self.next,"method":method,"params":params}))
            .await?;
        for _ in 0..128 {
            let mut line = vec![];
            let n = (&mut self.output)
                .take((self.remaining + 1) as u64)
                .read_until(b'\n', &mut line)
                .await
                .map_err(|_| IO_ERROR)?;
            if n == 0 {
                return Err(IO_ERROR.into());
            }
            if n > self.remaining {
                return Err("MCP response exceeded 1 MiB.".into());
            }
            self.remaining -= n;
            let msg: Value = serde_json::from_slice(&line).map_err(|_| INVALID)?;
            if msg["jsonrpc"] != "2.0" {
                return Err(INVALID.into());
            }
            if let Some(m) = msg["method"].as_str() {
                if let Some(id) = msg.get("id") {
                    let reply = if m == "ping" {
                        json!({"jsonrpc":"2.0","id":id,"result":{}})
                    } else {
                        json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unsupported client method"}})
                    };
                    self.write(reply).await?;
                }
                continue;
            }
            if msg["id"] != self.next {
                return Err(INVALID.into());
            }
            if msg.get("error").is_some() {
                return Err(format!(
                    "MCP server rejected {method}. Check the server and inputs."
                ));
            }
            return msg
                .get("result")
                .filter(|v| v.is_object())
                .cloned()
                .ok_or_else(|| INVALID.into());
        }
        Err("Too many MCP messages.".into())
    }

    async fn list(&mut self) -> Result<Vec<Tool>> {
        let mut tools: Vec<Tool> = vec![];
        let mut params = json!({});
        for _ in 0..16 {
            let page = self.request("tools/list", params).await?;
            for raw in page["tools"].as_array().ok_or(INVALID)? {
                let name = raw["name"].as_str().ok_or(INVALID)?;
                let schema = &raw["inputSchema"];
                if tools.len() >= 128
                    || name.is_empty()
                    || name.len() > 128
                    || !name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
                    || tools.iter().any(|t| t.name == name)
                    || schema["type"] != "object"
                    || schema.to_string().len() > 65536
                {
                    return Err("Unsupported, duplicate or excessive MCP tool definitions.".into());
                }
                tools.push(Tool {
                    name: name.into(),
                    description: raw["description"]
                        .as_str()
                        .unwrap_or_default()
                        .chars()
                        .take(2048)
                        .collect(),
                    input_schema: schema.clone(),
                });
            }
            if page["nextCursor"].is_null() {
                return Ok(tools);
            }
            params = json!({"cursor":page["nextCursor"].as_str().filter(|s|!s.is_empty() && s.len()<=4096).ok_or(INVALID)?});
        }
        Err("MCP tool discovery exceeded 16 pages.".into())
    }
    async fn close(mut self) {
        drop(self.input);
        if timeout(Duration::from_millis(300), self.child.wait())
            .await
            .is_err()
        {
            let _ = self.child.kill().await;
        }
    }
}

pub(super) async fn discover(server: &Server) -> Result<Vec<Tool>> {
    let _slot = SLOTS.try_acquire().map_err(|_| BUSY)?;
    timeout(Duration::from_secs(20), async {
        let mut cli = Client::connect(server).await?;
        let list = cli.list().await;
        cli.close().await;
        list
    })
    .await
    .map_err(|_| "MCP discovery timed out.")?
}
pub(super) async fn run(
    server: &Server,
    name: &str,
    args: &Value,
    check: impl FnOnce() -> Result<()>,
) -> Result<String> {
    let _slot = SLOTS.try_acquire().map_err(|_| BUSY)?;
    timeout(Duration::from_secs(60), async {
        let mut cli = Client::connect(server).await?;
        let tools = cli.list().await?;
        let live = tools
            .iter()
            .find(|t| t.name == name)
            .ok_or("Tool no longer available.")?;
        if !server.tools.contains(live) {
            return Err("Tool definition changed. Remove and discover the server again.".into());
        }
        check()?;
        let response = cli
            .request("tools/call", json!({"name":name,"arguments":args}))
            .await;
        cli.close().await;
        response
            .and_then(decode)
            .map_err(|e| format!("{e} Check external changes before retrying."))
    })
    .await
    .map_err(|_| "MCP operation timed out. Check external changes before retrying.")?
}
fn decode(result: Value) -> Result<String> {
    if result["isError"] == true {
        return Err("The MCP tool reported an error.".into());
    }
    let mut parts = vec![];
    if let Some(content) = result.get("content") {
        for block in content.as_array().ok_or(INVALID)? {
            if block["type"] != "text" {
                return Err("Only text and structured JSON results are supported.".into());
            }
            parts.push(block["text"].as_str().ok_or(INVALID)?.to_string());
        }
    }
    if result["structuredContent"].is_object() {
        parts.push(result["structuredContent"].to_string())
    }
    let text = parts.join("\n");
    if text.trim().is_empty() || text.len() > MAX_RESULT {
        return Err("Expected a non-empty MCP result up to 32 KiB.".into());
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn result_limits_and_types() {
        assert_eq!(
            decode(json!({"structuredContent":{"count":5}})).unwrap(),
            r#"{"count":5}"#
        );
        for v in [
            json!({"isError":true,"content":[{"type":"text","text":"failed"}]}),
            json!({"content":[{"type":"image","data":"invalid"}]}),
            json!({"content":[{"type":"text","text":"x".repeat(MAX_RESULT+1)}]}),
        ] {
            assert!(decode(v).is_err());
        }
    }
}
