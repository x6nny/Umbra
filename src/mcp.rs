//! MCP server (Streamable HTTP, JSON responses), ported from the Electron app's mcp-server.js:
//! lets AI apps such as Claude Code and Claude Desktop read and edit files in the open project,
//! see problems and types, open files, use git and run Rojo. It listens on 127.0.0.1 only and
//! needs a bearer token. Tool calls run in the editor (workspace/mcp_tools.rs).
//!
//! `umbra --mcp-stdio` is a stdio ↔ HTTP bridge for apps that launch MCP servers as a command
//! (Claude Desktop): it reads the port and token from mcp.json in Umbra's data folder.

use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::settings::data_dir;

pub const DEFAULT_PORT: u16 = 47822;
const SUPPORTED: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];
const INSTRUCTIONS: &str = "Umbra is a Roblox code editor (Luau and roblox-ts). These tools act on the folder currently open in the editor. \
Paths are relative to that folder and use forward slashes. Call get_workspace first. Prefer edit_file for small changes. \
Rojo naming: name.server.luau = Script, name.client.luau = LocalScript, name.luau = ModuleScript, init.luau makes a folder a script.";

pub fn tools() -> Value {
    static T: std::sync::LazyLock<Value> = std::sync::LazyLock::new(|| serde_json::from_str(include_str!("mcp-tools.json")).unwrap());
    T.clone()
}

// ---------------------------------------------------------------------------------------------
// Config (mcp.json: enabled, port, token)

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Config {
    pub enabled: bool,
    pub port: u16,
    pub token: String,
}

fn config_path() -> std::path::PathBuf {
    std::env::var("UMBRA_MCP_CONFIG").map(Into::into).unwrap_or_else(|_| data_dir().join("mcp.json"))
}

pub fn new_token() -> String {
    use std::hash::{BuildHasher, Hasher};
    // RandomState is seeded from the operating system's random source.
    let mut s = String::new();
    for i in 0..3u64 {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(i);
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        h.write_u32(std::process::id());
        s.push_str(&format!("{:016x}", h.finish()));
    }
    s
}

pub fn load_config() -> Config {
    let mut c: Config = std::fs::read_to_string(config_path()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Config {
        enabled: true,
        port: DEFAULT_PORT,
        token: String::new(),
    });
    if c.token.is_empty() {
        c.token = new_token();
        save_config(&c);
    }
    if c.port < 1024 {
        c.port = DEFAULT_PORT;
    }
    c
}

pub fn save_config(c: &Config) {
    let _ = std::fs::create_dir_all(data_dir());
    let _ = std::fs::write(config_path(), serde_json::to_string_pretty(c).unwrap_or_default());
}

// ---------------------------------------------------------------------------------------------
// Server

/// A tool call for the editor to run; the answer goes back on `reply`.
pub struct Call {
    pub name: String,
    pub args: Value,
    pub reply: std::sync::mpsc::Sender<Result<String, String>>,
}

pub enum Event {
    Connected(String),
    Call(Call),
}

pub struct Server {
    pub port: u16,
    stop: Arc<AtomicBool>,
}

impl Server {
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        // Wake the accept() call.
        let _ = TcpStream::connect_timeout(&([127, 0, 0, 1], self.port).into(), Duration::from_millis(300));
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop();
    }
}

fn rpc_error(id: &Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

/// Answers one JSON-RPC message (None for notifications).
pub fn handle_message(msg: &Value, events: &smol::channel::Sender<Event>) -> Option<Value> {
    let id = msg.get("id").cloned();
    let method = msg.get("method").and_then(Value::as_str);
    if msg.get("jsonrpc").and_then(Value::as_str) != Some("2.0") || method.is_none() {
        return id.map(|id| rpc_error(&id, -32600, "Invalid request"));
    }
    let id = id?;
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    let ok = |result: Value| Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    match method.unwrap() {
        "initialize" => {
            let requested = params["protocolVersion"].as_str().unwrap_or("");
            let version = if SUPPORTED.contains(&requested) { requested } else { SUPPORTED[0] };
            let client = params["clientInfo"]["title"].as_str().or(params["clientInfo"]["name"].as_str()).unwrap_or("AI app").to_string();
            let _ = events.try_send(Event::Connected(client));
            ok(json!({
                "protocolVersion": version,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": "umbra", "title": "Umbra", "version": env!("CARGO_PKG_VERSION") },
                "instructions": INSTRUCTIONS,
            }))
        }
        "ping" => ok(json!({})),
        "tools/list" => ok(json!({ "tools": tools() })),
        "resources/list" => ok(json!({ "resources": [] })),
        "prompts/list" => ok(json!({ "prompts": [] })),
        "tools/call" => {
            let name = params["name"].as_str().unwrap_or("").to_string();
            let all = tools();
            let Some(tool) = all.as_array().and_then(|a| a.iter().find(|t| t["name"] == name.as_str())) else {
                return Some(rpc_error(&id, -32602, &format!("Unknown tool: {name}")));
            };
            let args = if params["arguments"].is_object() { params["arguments"].clone() } else { json!({}) };
            for r in tool["inputSchema"]["required"].as_array().into_iter().flatten() {
                if let Some(r) = r.as_str() {
                    if args.get(r).is_none() {
                        return ok(
                            json!({ "content": [{ "type": "text", "text": format!("Missing required argument \"{r}\".") }], "isError": true }),
                        );
                    }
                }
            }
            let (tx, rx) = std::sync::mpsc::channel();
            if events.send_blocking(Event::Call(Call { name, args, reply: tx })).is_err() {
                return ok(json!({ "content": [{ "type": "text", "text": "Error: Umbra is closing." }], "isError": true }));
            }
            let res = rx.recv_timeout(Duration::from_secs(120)).unwrap_or_else(|_| Err("Timed out waiting for the editor.".into()));
            match res {
                Ok(text) => ok(json!({ "content": [{ "type": "text", "text": text }], "isError": false })),
                Err(e) => ok(json!({ "content": [{ "type": "text", "text": format!("Error: {e}") }], "isError": true })),
            }
        }
        m => Some(rpc_error(&id, -32601, &format!("Method not found: {m}"))),
    }
}

fn origin_ok(origin: Option<&str>) -> bool {
    let Some(o) = origin else { return true };
    if o == "null" {
        return true;
    }
    static RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?i)^(https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?|vscode-webview://.*)$").unwrap()
    });
    RE.is_match(o)
}

fn respond(stream: &mut TcpStream, status: u16, body: &str, extra: &[(&str, &str)]) {
    let reason = match status {
        200 => "OK",
        202 => "Accepted",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        _ => "Error",
    };
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in extra {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body.as_bytes());
    let _ = stream.flush();
}

fn serve_connection(mut stream: TcpStream, token: &Mutex<String>, events: &smol::channel::Sender<Event>) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut first = String::new();
    if reader.read_line(&mut first).is_err() {
        return;
    }
    let mut parts = first.split_whitespace();
    let (method, path) = (parts.next().unwrap_or("").to_string(), parts.next().unwrap_or("/").to_string());
    let mut headers: Vec<(String, String)> = Vec::new();
    loop {
        let mut l = String::new();
        if reader.read_line(&mut l).is_err() || l == "\r\n" || l == "\n" || l.is_empty() {
            break;
        }
        if let Some((k, v)) = l.split_once(':') {
            headers.push((k.trim().to_ascii_lowercase(), v.trim().to_string()));
        }
    }
    let header = |k: &str| headers.iter().find(|(h, _)| h == k).map(|(_, v)| v.as_str());
    let path = path.split('?').next().unwrap_or("/");
    if path != "/mcp" {
        if path == "/" || path == "/health" {
            return respond(&mut stream, 200, r#"{"name":"umbra-mcp","ok":true}"#, &[]);
        }
        return respond(&mut stream, 404, r#"{"error":"Not found"}"#, &[]);
    }
    if !origin_ok(header("origin")) {
        return respond(&mut stream, 403, r#"{"error":"Forbidden origin"}"#, &[]);
    }
    let want = format!("Bearer {}", token.lock().unwrap());
    if header("authorization") != Some(want.as_str()) {
        let body = rpc_error(
            &Value::Null,
            -32001,
            "Unauthorized: missing or wrong token. Copy the setup command from Umbra → Settings → AI (MCP).",
        );
        return respond(&mut stream, 401, &body.to_string(), &[("WWW-Authenticate", "Bearer")]);
    }
    match method.as_str() {
        "GET" => return respond(&mut stream, 405, r#"{"error":"This server does not offer an SSE stream."}"#, &[("Allow", "POST")]),
        "DELETE" => return respond(&mut stream, 200, "{}", &[]),
        "POST" => {}
        _ => return respond(&mut stream, 405, r#"{"error":"Method not allowed"}"#, &[("Allow", "POST")]),
    }
    let len: usize = header("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    if len > 20 * 1024 * 1024 {
        return respond(&mut stream, 413, &rpc_error(&Value::Null, -32600, "Request too large").to_string(), &[]);
    }
    let mut body = vec![0u8; len];
    if reader.read_exact(&mut body).is_err() {
        return respond(&mut stream, 400, &rpc_error(&Value::Null, -32700, "Parse error").to_string(), &[]);
    }
    let Ok(msg) = serde_json::from_slice::<Value>(&body) else {
        return respond(&mut stream, 400, &rpc_error(&Value::Null, -32700, "Parse error").to_string(), &[]);
    };
    let answer = match &msg {
        Value::Array(list) => {
            let out: Vec<Value> = list.iter().filter_map(|m| handle_message(m, events)).collect();
            (!out.is_empty()).then(|| Value::Array(out))
        }
        m => handle_message(m, events),
    };
    match answer {
        Some(v) => respond(&mut stream, 200, &v.to_string(), &[]),
        None => respond(&mut stream, 202, "", &[]),
    }
}

/// Starts listening on 127.0.0.1:`port`.
pub fn start(port: u16, token: Arc<Mutex<String>>, events: smol::channel::Sender<Event>) -> Result<Server, String> {
    let listener = TcpListener::bind(("127.0.0.1", port)).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AddrInUse { format!("Port {port} is already in use. Pick another port.") } else { e.to_string() }
    })?;
    let stop = Arc::new(AtomicBool::new(false));
    let s2 = stop.clone();
    std::thread::spawn(move || {
        for conn in listener.incoming() {
            if s2.load(Ordering::SeqCst) {
                break;
            }
            let Ok(stream) = conn else { continue };
            let (token, events) = (token.clone(), events.clone());
            std::thread::spawn(move || serve_connection(stream, &token, &events));
        }
    });
    Ok(Server { port, stop })
}

// ---------------------------------------------------------------------------------------------
// stdio bridge (`umbra --mcp-stdio`)

fn post(port: u16, token: &str, payload: &Value) -> Result<Option<Value>, String> {
    let body = payload.to_string();
    let mut s = TcpStream::connect(("127.0.0.1", port))
        .map_err(|_| "Umbra isn't running. Open Umbra (and your project folder), then try again.".to_string())?;
    let _ = s.set_read_timeout(Some(Duration::from_secs(150)));
    let req = format!(
        "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    s.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    let mut resp = String::new();
    s.read_to_string(&mut resp).map_err(|e| e.to_string())?;
    let (head, body) = resp.split_once("\r\n\r\n").unwrap_or((&resp, ""));
    let status: u16 = head.split_whitespace().nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
    if status == 401 {
        return Err("Umbra rejected the token. Copy the setup again from Umbra → Settings → AI (MCP).".into());
    }
    if status == 202 || body.trim().is_empty() {
        return Ok(None);
    }
    serde_json::from_str(body).map(Some).map_err(|_| format!("Bad response from Umbra ({status})"))
}

/// Runs the stdio bridge until stdin closes.
pub fn run_stdio_bridge() {
    let stdin = std::io::stdin();
    let mut out = std::io::stdout();
    let mut write = |v: &Value| {
        let _ = writeln!(out, "{v}");
        let _ = out.flush();
    };
    for line in stdin.lock().lines().map_while(Result::ok) {
        let Ok(msg) = serde_json::from_str::<Value>(line.trim()) else { continue };
        let id = msg.get("id").cloned();
        let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
        // Answer the handshake here so Umbra's tools show up even while the editor is closed.
        if method == "initialize" {
            let requested = msg["params"]["protocolVersion"].as_str().unwrap_or("");
            let version = if SUPPORTED.contains(&requested) { requested } else { SUPPORTED[0] };
            write(&json!({ "jsonrpc": "2.0", "id": id, "result": {
                "protocolVersion": version, "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": "umbra", "title": "Umbra", "version": env!("CARGO_PKG_VERSION") }, "instructions": INSTRUCTIONS } }));
            continue;
        }
        if method == "tools/list" {
            write(&json!({ "jsonrpc": "2.0", "id": id, "result": { "tools": tools() } }));
            continue;
        }
        if id.is_none() {
            continue; // notification
        }
        let cfg = load_config();
        let res = if !cfg.enabled {
            Err("The MCP server is turned off in Umbra → Settings → AI (MCP).".to_string())
        } else {
            post(cfg.port, &cfg.token, &msg)
        };
        match res {
            Ok(Some(v)) => write(&v),
            Ok(None) => {}
            Err(e) if method == "tools/call" => {
                write(&json!({ "jsonrpc": "2.0", "id": id, "result": { "content": [{ "type": "text", "text": e }], "isError": true } }))
            }
            Err(e) => write(&rpc_error(id.as_ref().unwrap(), -32603, &e)),
        }
    }
}

/// Setup text for the Settings page.
pub fn claude_code_cmd(port: u16, token: &str) -> String {
    format!("claude mcp add --transport http umbra http://127.0.0.1:{port}/mcp --header \"Authorization: Bearer {token}\"")
}

pub fn claude_desktop_json() -> String {
    let exe = std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|_| "umbra".into());
    serde_json::to_string_pretty(&json!({ "mcpServers": { "umbra": { "command": exe, "args": ["--mcp-stdio"] } } })).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn json_rpc() {
        let (tx, rx) = smol::channel::unbounded();
        let init = handle_message(&json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-03-26", "clientInfo": { "name": "claude" } } }), &tx).unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert!(matches!(rx.try_recv(), Ok(Event::Connected(n)) if n == "claude"));
        let list = handle_message(&json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }), &tx).unwrap();
        assert_eq!(list["result"]["tools"].as_array().unwrap().len(), 22);
        assert!(handle_message(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }), &tx).is_none());
        let missing = handle_message(
            &json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "read_file", "arguments": {} } }),
            &tx,
        )
        .unwrap();
        assert_eq!(missing["result"]["isError"], true);
        // A call is answered by whoever reads the events (the editor).
        std::thread::spawn(move || {
            if let Ok(Event::Call(c)) = rx.recv_blocking() {
                let _ = c.reply.send(Ok(format!("hello from {}", c.name)));
            }
        });
        let r = handle_message(&json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": "get_workspace" } }), &tx)
            .unwrap();
        assert_eq!(r["result"]["content"][0]["text"], "hello from get_workspace");
        assert_eq!(handle_message(&json!({ "jsonrpc": "2.0", "id": 5, "method": "nope" }), &tx).unwrap()["error"]["code"], -32601);
        assert!(origin_ok(Some("http://localhost:3000")) && !origin_ok(Some("https://evil.example")));
        assert_eq!(new_token().len(), 48);
    }

    #[::core::prelude::v1::test]
    fn http_roundtrip() {
        let (tx, rx) = smol::channel::unbounded();
        let token = Arc::new(Mutex::new("secret".to_string()));
        let port = 47900 + (std::process::id() % 90) as u16;
        let server = start(port, token, tx).unwrap();
        std::thread::spawn(move || {
            while let Ok(ev) = rx.recv_blocking() {
                if let Event::Call(c) = ev {
                    let _ = c.reply.send(Ok("ok".into()));
                }
            }
        });
        let r = post(port, "secret", &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "git_status" } }))
            .unwrap()
            .unwrap();
        assert_eq!(r["result"]["content"][0]["text"], "ok");
        assert!(post(port, "wrong", &json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" })).is_err());
        server.stop();
    }
}
