//! The part of the Model Context Protocol that a server with only tools needs, for clients
//! of both kinds: those that send `initialize` first (up to 2025-11-25), and those that say
//! the version with each request (2026-07-28).

use serde_json::{Map, Value, json};

use crate::tools::{self, Tools};

/// The version whose requests carry the version themselves.
const MODERN: &str = "2026-07-28";

/// The versions that `initialize` can agree on, newest first.
const LEGACY: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const META_VERSION: &str = "io.modelcontextprotocol/protocolVersion";
const META_CAPABILITIES: &str = "io.modelcontextprotocol/clientCapabilities";
const META_SERVER: &str = "io.modelcontextprotocol/serverInfo";

const PARSE_ERROR: i64 = -32700;
const INVALID_REQUEST: i64 = -32600;
const METHOD_NOT_FOUND: i64 = -32601;
const INVALID_PARAMS: i64 = -32602;
const UNSUPPORTED_VERSION: i64 = -32022;

/// How long clients may keep the answers that never change while the server runs.
const TTL_MS: u64 = 3_600_000;

struct Error {
    code: i64,
    message: String,
    data: Option<Value>,
}

fn error(code: i64, message: impl Into<String>) -> Error {
    Error {
        code,
        message: message.into(),
        data: None,
    }
}

pub struct Server {
    tools: Tools,
    /// Whether the client sent `initialize`: its requests don't carry the version.
    initialized: bool,
}

impl Server {
    pub fn new(tools: Tools) -> Self {
        Server {
            tools,
            initialized: false,
        }
    }

    /// Answers one message, or returns None for one that gets no answer.
    pub fn handle(&mut self, line: &[u8]) -> Option<Value> {
        let msg: Value = match serde_json::from_slice(line) {
            Ok(v) => v,
            Err(e) => return Some(failure(Value::Null, error(PARSE_ERROR, e.to_string()))),
        };
        let Some(msg) = msg.as_object() else {
            let e = error(INVALID_REQUEST, "a message must be a JSON object");
            return Some(failure(Value::Null, e));
        };
        // Without an id it is a notification, and without a method an answer. The server asks
        // for nothing, and each request is done before the next is read, so neither matters.
        let id = msg.get("id")?.clone();
        let method = msg.get("method")?.as_str().unwrap_or_default();
        let none = Map::new();
        let params = msg
            .get("params")
            .and_then(Value::as_object)
            .unwrap_or(&none);
        Some(match self.answer(method, params) {
            Ok(result) => json!({"jsonrpc": "2.0", "id": id, "result": result}),
            Err(e) => failure(id, e),
        })
    }

    fn answer(&mut self, method: &str, params: &Map<String, Value>) -> Result<Value, Error> {
        if method == "initialize" {
            self.initialized = true;
            return Ok(self.initialize(params));
        }
        let meta = params.get("_meta").and_then(Value::as_object);
        if let Some(version) = meta.and_then(|m| m.get(META_VERSION)) {
            if version != MODERN {
                let mut supported = vec![MODERN];
                supported.extend(LEGACY);
                return Err(Error {
                    data: Some(json!({"supported": supported, "requested": version})),
                    ..error(UNSUPPORTED_VERSION, "Unsupported protocol version")
                });
            }
            if !meta.is_some_and(|m| m.get(META_CAPABILITIES).is_some_and(Value::is_object)) {
                return Err(error(
                    INVALID_PARAMS,
                    format!("_meta has no {META_CAPABILITIES}"),
                ));
            }
            return self.modern(method, params);
        }
        match method {
            "ping" => Ok(json!({})),
            _ if !self.initialized => Err(error(
                INVALID_PARAMS,
                format!("_meta has no {META_VERSION}, and initialize was not sent"),
            )),
            "tools/list" => Ok(json!({"tools": tools::definitions()})),
            "tools/call" => self.call(params),
            _ => Err(not_found(method)),
        }
    }

    fn initialize(&self, params: &Map<String, Value>) -> Value {
        let asked = params.get("protocolVersion").and_then(Value::as_str);
        let version = LEGACY
            .into_iter()
            .find(|v| Some(*v) == asked)
            .unwrap_or(LEGACY[0]);
        json!({
            "protocolVersion": version,
            "capabilities": {"tools": {}},
            "serverInfo": server_info(),
            "instructions": self.tools.instructions(),
        })
    }

    fn modern(&self, method: &str, params: &Map<String, Value>) -> Result<Value, Error> {
        let mut result = match method {
            "server/discover" => json!({
                "supportedVersions": [MODERN],
                "capabilities": {"tools": {}},
                "instructions": self.tools.instructions(),
                "ttlMs": TTL_MS,
                // The instructions name the folder.
                "cacheScope": "private",
            }),
            "tools/list" => json!({
                "tools": tools::definitions(),
                "ttlMs": TTL_MS,
                "cacheScope": "public",
            }),
            "tools/call" => self.call(params)?,
            _ => return Err(not_found(method)),
        };
        result["resultType"] = json!("complete");
        result["_meta"] = json!({META_SERVER: server_info()});
        Ok(result)
    }

    /// Runs a tool. One that fails is an answer too, for the agent to read.
    fn call(&self, params: &Map<String, Value>) -> Result<Value, Error> {
        let name = params
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let args = params.get("arguments").cloned().unwrap_or(json!({}));
        let (texts, failed) = match self.tools.call(name, args) {
            None => return Err(error(INVALID_PARAMS, format!("Unknown tool: {name}"))),
            Some(Ok(texts)) => (texts, false),
            Some(Err(message)) => (vec![message], true),
        };
        let content: Vec<Value> = texts
            .into_iter()
            .map(|t| json!({"type": "text", "text": t}))
            .collect();
        Ok(json!({"content": content, "isError": failed}))
    }
}

fn server_info() -> Value {
    json!({"name": "matrix", "title": "Matrix", "version": env!("CARGO_PKG_VERSION")})
}

fn not_found(method: &str) -> Error {
    error(METHOD_NOT_FOUND, format!("Method not found: {method}"))
}

fn failure(id: Value, e: Error) -> Value {
    let mut err = json!({"code": e.code, "message": e.message});
    if let Some(data) = e.data {
        err["data"] = data;
    }
    json!({"jsonrpc": "2.0", "id": id, "error": err})
}
