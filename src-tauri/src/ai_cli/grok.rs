//! Grok Build uses ACP over JSON-RPC, not Cursor's stream-json protocol.
//! https://docs.grok.com/build/cli/headless-scripting
use super::*;

async fn start(target: &Target, cwd: &Path) -> Result<Option<(Rpc, bool)>> {
    // ACP has no client file/terminal capabilities, and Grok's own tool calls
    // are denied separately in the isolated temporary workspace.
    let config = cwd.join(".grok");
    fs::create_dir_all(&config).map_err(io_error)?;
    fs::write(
        config.join("config.toml"),
        r#"
[permission]
rules = [{ action = "deny", tool = "any" }]
"#,
    )
    .map_err(io_error)?;
    let mut command = target.command(cwd, false);
    command.args([
        "--no-auto-update",
        "--no-memory",
        "--no-subagents",
        "--disable-web-search",
        "--disallowed-tools",
        "Bash,Read,Edit,Write,Grep,Glob,WebSearch,WebFetch,MCPTool",
    ]);
    if let Some(model) = &target.model {
        command.arg(format!("--model={model}"));
    }
    command.args(["agent", "stdio"]);
    let mut server = Rpc::spawn(command, Provider::Grok)?;
    let init = server
        .call(
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": {}
            }),
        )
        .await?;
    if !init["authMethods"]
        .as_array()
        .is_some_and(|methods| methods.iter().any(|method| method["id"] == "cached_token"))
    {
        return Ok(None);
    }
    server
        .call(
            "authenticate",
            json!({
                "methodId": "cached_token", "_meta": { "headless": true }
            }),
        )
        .await
        .map_err(|_| "Grok could not authenticate. Reauthenticate in Settings → AI connection.")?;
    let images = init["agentCapabilities"]["promptCapabilities"]["image"] == true;
    Ok(Some((server, images)))
}

async fn session(server: &mut Rpc, cwd: &Path) -> Result<Value> {
    server
        .call("session/new", json!({"cwd": cwd, "mcpServers": []}))
        .await
}

fn models(session: &Value) -> Vec<AiModel> {
    let legacy = session
        .pointer("/models/availableModels")
        .and_then(Value::as_array);
    let options = session["configOptions"].as_array().and_then(|options| {
        options
            .iter()
            .find(|opt| opt["category"] == "model" || opt["id"] == "model")
            .and_then(|opt| opt["options"].as_array())
    });
    let mut seen = HashSet::new();
    options
        .or(legacy)
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let id = entry["value"]
                .as_str()
                .or_else(|| entry["modelId"].as_str())?;
            (valid_model(id) && seen.insert(id)).then(|| AiModel {
                id: id.into(),
                label: entry["name"].as_str().unwrap_or(id).to_owned(),
                images: None,
            })
        })
        .take(500)
        .collect()
}

pub(super) async fn catalog(target: &Target, cwd: &Path) -> Result<Catalog> {
    let Some((mut server, images)) = start(target, cwd).await? else {
        return Ok(Catalog::new(Connection::SignIn, None));
    };
    let mut catalog = Catalog::new(Connection::Ready, None);
    catalog.images = Some(images);
    catalog.models = models(&session(&mut server, cwd).await?);
    for model in &mut catalog.models {
        model.images = Some(images);
    }
    server.close().await;
    Ok(catalog)
}

fn chunk<'a>(message: &'a Value, session_id: &str) -> Option<&'a str> {
    let params = &message["params"];
    let update = &params["update"];
    if message["method"] != "session/update"
        || params["sessionId"] != session_id
        || update["sessionUpdate"] != "agent_message_chunk"
        || update["content"]["type"] != "text"
    {
        return None;
    }
    update["content"]["text"].as_str()
}

pub(super) async fn complete(
    target: &Target,
    cwd: &Path,
    prompt: &str,
    images: &[String],
    activity: Option<&ChatActivity>,
) -> Result<String> {
    let (mut server, supports_images) = start(target, cwd)
        .await?
        .ok_or("Sign in to Grok in Settings → AI connection.")?;
    let mut parts = vec![json!({"type":"text","text":prompt})];
    if !images.is_empty() && !supports_images {
        return Err("The installed Grok CLI does not accept image prompts.".into());
    }
    for url in images {
        let (mime, data) = url
            .strip_prefix("data:")
            .and_then(|s| s.split_once(";base64,"))
            .ok_or("Invalid pasted image.")?;
        parts.push(json!({"type":"image","mimeType":mime,"data":data}));
    }
    let session = session(&mut server, cwd).await?;
    let session_id = session["sessionId"]
        .as_str()
        .ok_or("Grok did not open a session.")?;
    server.next_id += 1;
    let id = server.next_id;
    server
        .send(json!({"id": id, "method":"session/prompt", "params":{
            "sessionId":session_id, "prompt":parts
        }}))
        .await?;
    let mut answer = String::new();
    // The documented ACP example waits for text to stabilize after the
    // response. Late session/update messages can carry the end of the answer.
    let mut drained_by = None;
    let mut quiet_by = None;
    loop {
        let event = if let (Some(deadline), Some(quiet)) = (drained_by, quiet_by) {
            match tokio::time::timeout_at(std::cmp::min(deadline, quiet), server.next_or_closed())
                .await
            {
                Ok(Ok(Some(message))) => message,
                Ok(Ok(None)) => break,
                Ok(Err(err)) => return Err(err),
                Err(_) if deadline <= quiet => {
                    return Err("Grok output did not settle after completion.".into())
                }
                Err(_) => break,
            }
        } else {
            server.next().await?
        };
        if event["id"] == id && drained_by.is_none() {
            if event["result"]["stopReason"] != "end_turn" {
                return Err("Grok did not finish the response. Check your CLI version, account and selected model.".into());
            }
            let done = tokio::time::Instant::now();
            drained_by = Some(done + Duration::from_secs(3));
            quiet_by = Some(done + Duration::from_millis(450));
            continue;
        }
        if let Some(delta) = chunk(&event, session_id) {
            if answer.len() + delta.len() > MAX_OUTPUT as usize {
                return Err("Grok output exceeded the 2 MiB response limit.".into());
            }
            answer.push_str(delta);
            if drained_by.is_some() {
                quiet_by = Some(tokio::time::Instant::now() + Duration::from_millis(300));
            }
            if let Some(activity) = activity {
                activity.append(delta, false);
            }
        }
    }
    server.close().await;
    if answer.trim().is_empty() {
        return Err("Grok returned no final text.".into());
    }
    Ok(answer)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn grok_acp_transport_handles_login_capabilities_and_late_updates() {
        // Use the frontend's Node runtime as a deterministic, offline fake CLI.
        let temp = tempfile::tempdir().unwrap();
        let script = temp.path().join("mock.cjs");
        fs::write(
            &script,
            r#"
const assert = require("node:assert/strict");
const send = value => console.log(JSON.stringify({jsonrpc:'2.0', ...value}));
const mode = process.argv.find(arg => arg.startsWith('--model='));
const update = text => send({method:'session/update',params:{sessionId:'s',update:{
  sessionUpdate:'agent_message_chunk',content:{type:'text',text}
}}});
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {id, method, params, error, jsonrpc} = JSON.parse(line);
  assert.equal(jsonrpc,'2.0');
  if (method === 'initialize') {
    assert.deepEqual(params.clientCapabilities,{});
    assert.equal(process.env.XAI_API_KEY,undefined);
    assert.ok(process.env.GROK_HOME.endsWith('.grok'));
    send({id,result:{authMethods:mode === '--model=signed-out' ? [] : [{id:'cached_token'}],
      agentCapabilities:{promptCapabilities:{image:mode !== '--model=text-only'}}}});
  } else if (method === 'authenticate') {
    assert.equal(params.methodId,'cached_token');
    send({id,result:{}});
  } else if (method === 'session/new') {
    assert.deepEqual(params.mcpServers,[]);
    send({id,result:{sessionId:'s'}});
  } else if (method === 'session/prompt') {
    assert.deepEqual(params.prompt[1],{type:'image',mimeType:'image/png',data:'abc'});
    send({id:91,method:'fs/read_text_file',params:{}});
    update('The ');
    send({id,result:{stopReason:'end_turn'}});
  } else if (id === 91 && error.code === -32601) {
    setTimeout(() => update('answer'), 100);
  }
});
"#,
        )
        .unwrap();
        let mut target = Target {
            cli: Cli {
                executable: "node".into(),
                entry_point: Some(script),
            },
            provider: Provider::Grok,
            dir: temp.path().into(),
            model: Some("signed-out".into()),
        };
        let activity = ChatActivity::default();
        let images = ["data:image/png;base64,abc".to_string()];
        let test = async {
            let workspace = target.workspace().unwrap();
            let cwd = workspace.path();
            assert!(matches!(
                catalog(&target, cwd).await.unwrap().connection,
                Connection::SignIn
            ));
            target.model = Some("text-only".into());
            let err = complete(&target, cwd, "example", &images, None)
                .await
                .unwrap_err();
            assert!(err.contains("does not accept image prompts"));
            target.model = Some("vision".into());
            let catalog = catalog(&target, cwd).await.unwrap();
            assert_eq!(catalog.images, Some(true));
            let text = complete(&target, cwd, "example", &images, Some(&activity))
                .await
                .unwrap();
            assert_eq!(text, "The answer");
            assert_eq!(activity.text(), Some(text));
        };
        timeout(Duration::from_secs(12), test).await.unwrap();
    }

    #[test]
    fn only_current_grok_message_text_reaches_activity() {
        let mut event = json!({"method":"session/update","params":{
            "sessionId":"chat","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Hello"}}}});
        assert_eq!(chunk(&event, "chat"), Some("Hello"));
        assert_eq!(chunk(&event, "other"), None);
        for kind in ["agent_thought_chunk", "user_message_chunk", "tool_call"] {
            event["params"]["update"]["sessionUpdate"] = json!(kind);
            assert_eq!(chunk(&event, "chat"), None);
        }
    }

    #[test]
    fn grok_catalog_accepts_acp_options_and_legacy_models() {
        let legacy = json!({"models":{"availableModels":[{"modelId":"example","name":"Example"}]}});
        let current = json!({"configOptions":[{"category":"model","options":[{"value":"example","name":"Example"}]}]});
        for session in [legacy, current] {
            let options = models(&session);
            assert_eq!(options.len(), 1);
            assert_eq!(options[0].id, "example");
            assert_eq!(options[0].label, "Example");
        }
    }
}
