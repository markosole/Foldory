use super::*;

fn fixture(root: &Path, mode: &str) -> Server {
    let script = root.join("test server.cjs");
    fs::write(&script,r#"
const mode=process.argv[2];
const send=(obj)=>console.log(JSON.stringify({jsonrpc:'2.0',...obj}));
const tool=name=>({name,description:'Test',inputSchema:{type:'object'}});
require('readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line);
 if(method==='initialize'){
  if(params.capabilities.roots||process.env.CODEX_HOME||process.env.USERPROFILE||process.env.HOME)process.exit(1);
  if(mode==='wrong')return send({id:9,result:{}});
  if(mode==='fail')process.exit(1);
  if(mode==='large')return console.log('x'.repeat(1024*1024+1));
  send({method:'ping',id:'ping'});
  send({id,result:{protocolVersion:'2025-06-18',capabilities:{tools:{}}}});
 }
 if(method==='tools/list'){
  send({method:'notifications/message',params:{data:'notice'}});
  send({id,result:params.cursor?{tools:[tool(mode==='duplicate'?'search':'check')]}:{tools:[tool('search')],nextCursor:'two'}});
 }
 if(method==='tools/call'){
  require('fs').appendFileSync(__dirname+'/calls',params.name);
  send({id,result:{content:[{type:'text',text:params.arguments.query}]}});
 }
});
"#).unwrap();
    let node = std::env::split_paths(&std::env::var_os("PATH").unwrap())
        .map(|p| p.join(if cfg!(windows) { "node.exe" } else { "node" }))
        .find(|p| p.is_file())
        .expect("Node runtime used by the frontend");
    Server {
        id: "s".into(),
        revision: "one".into(),
        name: "docs".into(),
        executable: node.to_string_lossy().into(),
        args: vec![script.to_string_lossy().into(), mode.into()],
        tools: vec![],
        allowed: vec!["search".into()],
        enabled: true,
        global: false,
        project_ids: vec!["A".into()],
    }
}
#[tokio::test]
async fn discovery_calls_and_revocation() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mut s = fixture(root, "normal");
    s.validate_command().unwrap();
    s.tools = client::discover(&s).await.unwrap();
    assert_eq!(s.tools.len(), 2);
    config(root, true, |v| {
        v.push(s.clone());
        Ok(())
    })
    .unwrap();
    assert!(permitted(root, "s", "one", Some("A"), "search").is_ok());
    for (rev, scope, name) in [
        ("one", None, "search"),
        ("one", Some("B"), "search"),
        ("old", Some("A"), "search"),
        ("one", Some("A"), "check"),
    ] {
        assert!(permitted(root, "s", rev, scope, name).is_err());
    }
    let args = json!({"query":"@sensitive.txt"});
    let calls = root.join("calls");
    assert!(client::run(&s, "search", &args, || Err("Revoked".into()))
        .await
        .is_err());
    assert!(!calls.exists());
    let text = client::run(&s, "search", &args, || Ok(())).await.unwrap();
    assert_eq!(text, "@sensitive.txt");
    let evidence = || Attachment {
        id: "s".into(),
        revision: "one".into(),
        tool: "search".into(),
        text: text.clone(),
    };
    evidence().validate(root, Some("A")).unwrap();
    assert!(evidence().validate(root, None).is_err());
    let mut messages = vec![
        json!({"role":"system","content":"write"}),
        json!({"role":"user","content":"question"}),
    ];
    evidence().attach(&mut messages);
    assert_eq!(messages[2]["content"], "question");
    assert!(messages[1]["content"].as_str().unwrap().contains(&text));
    assert!(messages[0]["content"]
        .as_str()
        .unwrap()
        .contains("read-only"));
    config(root, true, |v| {
        v[0].enabled = false;
        Ok(())
    })
    .unwrap();
    assert!(evidence().validate(root, Some("A")).is_err());
    s.global = true;
    assert!(s.granted(None, "search"));
    assert!(!s.granted(Some("B"), "search"));
    s.tools[0].input_schema = json!({"type":"object","required":["changed"]});
    assert!(client::run(&s, "search", &args, || Ok(())).await.is_err());
    assert_eq!(fs::read_to_string(calls).unwrap(), "search");
}
#[tokio::test]
async fn rejects_bad_servers() {
    let dir = tempfile::tempdir().unwrap();
    for mode in ["wrong", "fail", "large", "duplicate"] {
        let s = fixture(dir.path(), mode);
        assert!(client::discover(&s).await.is_err(), "{mode}");
    }
    let mut s = fixture(dir.path(), "normal");
    s.executable = "relative.exe".into();
    assert!(s.validate_command().is_err());
}

#[tokio::test]
async fn offline_documentation_example() {
    let dir = tempfile::tempdir().unwrap();
    let mut server = fixture(dir.path(), "");
    let script = dir.path().join("text-stats.cjs");
    fs::write(
        &script,
        include_str!("../../../docs/examples/text-stats.cjs"),
    )
    .unwrap();
    server.args = vec![script.to_string_lossy().into()];
    server.tools = client::discover(&server).await.unwrap();
    let result = client::run(
        &server,
        "text_stats",
        &json!({"text":"Hello from Foldory"}),
        || Ok(()),
    )
    .await
    .unwrap();
    assert_eq!(result, "3 words, 18 code points");
}
