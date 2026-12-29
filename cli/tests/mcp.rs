//! Talks to the built program the way agents do.

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use serde_json::{Value, json};
use tempfile::TempDir;

struct Client {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

fn command(home: &Path, dir: &Path) -> Command {
    let mut c = Command::new(env!("CARGO_BIN_EXE_matrix-cli"));
    c.env("HOME", home).current_dir(dir);
    c
}

impl Client {
    fn start(home: &Path, dir: &Path) -> Self {
        let mut child = command(home, dir)
            .arg("mcp")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let input = child.stdin.take().unwrap();
        let output = BufReader::new(child.stdout.take().unwrap());
        Client {
            child,
            input,
            output,
        }
    }

    fn send(&mut self, line: &str) {
        writeln!(self.input, "{line}").unwrap();
    }

    fn answer(&mut self) -> Value {
        let mut line = String::new();
        self.output.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }

    fn ask(&mut self, method: &str, params: Value) -> Value {
        let msg = json!({"jsonrpc": "2.0", "id": method, "method": method, "params": params});
        self.send(&msg.to_string());
        let answer = self.answer();
        assert_eq!(answer["id"], method);
        answer
    }

    /// Ends the input, which must end the server too.
    fn finish(self) {
        let Client {
            mut child, input, ..
        } = self;
        drop(input);
        assert!(child.wait().unwrap().success());
    }
}

/// A home folder with a workspace in it.
fn workspace() -> (TempDir, std::path::PathBuf) {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join("w");
    fs::create_dir(&dir).unwrap();
    (home, dir)
}

/// Params of a 2026-07-28 request.
fn modern(mut params: Value) -> Value {
    params["_meta"] = json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
    });
    params
}

const NAMES: [&str; 8] = [
    "list_directory",
    "read_file",
    "create_file",
    "write_file",
    "edit_file",
    "create_directory",
    "move_path",
    "delete_path",
];

fn names(tools: &Value) -> Vec<&str> {
    let tools = tools.as_array().unwrap().iter();
    tools.map(|t| t["name"].as_str().unwrap()).collect()
}

#[test]
fn serves_clients_that_initialize() {
    let (home, dir) = workspace();
    let mut c = Client::start(home.path(), &dir);
    // Before anything was agreed on.
    assert_eq!(c.ask("ping", json!({}))["result"], json!({}));
    assert_eq!(c.ask("tools/list", json!({}))["error"]["code"], -32602);

    let hello = c.ask("initialize", json!({"protocolVersion": "2025-06-18"}));
    assert_eq!(hello["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(hello["result"]["capabilities"], json!({"tools": {}}));
    let about = hello["result"]["instructions"].as_str().unwrap();
    assert!(about.contains(dir.canonicalize().unwrap().to_str().unwrap()));
    c.send(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#);
    c.send("");

    let list = c.ask("tools/list", json!({"_meta": {"progressToken": 0}}));
    assert_eq!(names(&list["result"]["tools"]), NAMES);
    assert_eq!(list["result"].as_object().unwrap().len(), 1);

    let done = c.ask(
        "tools/call",
        json!({"name": "create_file", "arguments": {"path": "a/b.txt", "content": "hi\n"}}),
    );
    assert_eq!(
        done["result"],
        json!({"content": [{"type": "text", "text": "Created a/b.txt"}], "isError": false})
    );
    assert_eq!(fs::read_to_string(dir.join("a/b.txt")).unwrap(), "hi\n");
    let log = home.path().join(".local/state/matrix/mcp-changes.jsonl");
    assert!(fs::read_to_string(log).unwrap().contains("/w/a/b.txt"));

    assert_eq!(c.ask("resources/list", json!({}))["error"]["code"], -32601);
    c.finish();
}

#[test]
fn agrees_on_its_newest_version_with_clients_it_does_not_know() {
    let (home, dir) = workspace();
    let mut c = Client::start(home.path(), &dir);
    let hello = c.ask("initialize", json!({"protocolVersion": "2030-01-01"}));
    assert_eq!(hello["result"]["protocolVersion"], "2025-11-25");
    c.finish();
}

#[test]
fn serves_clients_that_say_the_version_each_time() {
    let (home, dir) = workspace();
    let mut c = Client::start(home.path(), &dir);
    let about = c.ask("server/discover", modern(json!({})));
    let about = &about["result"];
    assert_eq!(about["supportedVersions"], json!(["2026-07-28"]));
    assert_eq!(about["resultType"], "complete");
    assert_eq!(about["cacheScope"], "private");
    assert!(about["ttlMs"].is_u64());
    let server = &about["_meta"]["io.modelcontextprotocol/serverInfo"];
    assert_eq!(server["name"], "matrix");

    let list = c.ask("tools/list", modern(json!({})));
    assert_eq!(names(&list["result"]["tools"]), NAMES);
    assert_eq!(list["result"]["cacheScope"], "public");
    assert_eq!(list["result"]["resultType"], "complete");

    fs::write(dir.join("a.txt"), "one\n").unwrap();
    let read = c.ask(
        "tools/call",
        modern(json!({"name": "read_file", "arguments": {"path": "a.txt"}})),
    );
    assert_eq!(read["result"]["content"][0]["text"], "one\n");
    assert_eq!(read["result"]["resultType"], "complete");

    assert_eq!(c.ask("ping", modern(json!({})))["error"]["code"], -32601);
    c.finish();
}

#[test]
fn refuses_requests_it_cannot_serve() {
    let (home, dir) = workspace();
    let mut c = Client::start(home.path(), &dir);
    let mut params = modern(json!({}));
    params["_meta"]["io.modelcontextprotocol/protocolVersion"] = json!("1900-01-01");
    let e = &c.ask("server/discover", params)["error"];
    assert_eq!(e["code"], -32022);
    assert_eq!(e["data"]["requested"], "1900-01-01");
    assert_eq!(e["data"]["supported"][0], "2026-07-28");

    let mut params = modern(json!({}));
    let meta = params["_meta"].as_object_mut().unwrap();
    meta.remove("io.modelcontextprotocol/clientCapabilities");
    assert_eq!(c.ask("tools/list", params)["error"]["code"], -32602);

    c.send("{nonsense");
    let e = c.answer();
    assert_eq!(
        (&e["id"], &e["error"]["code"]),
        (&json!(null), &json!(-32700))
    );
    c.send("[]");
    assert_eq!(c.answer()["error"]["code"], -32600);

    let unknown = modern(json!({"name": "format_disk", "arguments": {}}));
    let e = &c.ask("tools/call", unknown)["error"];
    assert_eq!(e["code"], -32602);
    assert_eq!(e["message"], "Unknown tool: format_disk");
    c.finish();
}

#[test]
fn every_tool_works_and_says_why_it_fails() {
    let (home, dir) = workspace();
    let mut c = Client::start(home.path(), &dir);
    let mut call = |name: &str, args: Value| {
        let answer = c.ask(
            "tools/call",
            modern(json!({"name": name, "arguments": args})),
        );
        let result = &answer["result"];
        let text = result["content"][0]["text"].as_str().unwrap().to_string();
        (text, result["isError"].as_bool().unwrap())
    };
    let ok = |t: &str| (t.to_string(), false);
    assert_eq!(
        call("create_directory", json!({"path": "d"})),
        ok("Created d")
    );
    assert_eq!(
        call("create_file", json!({"path": "d/a"})),
        ok("Created d/a")
    );
    assert_eq!(
        call("write_file", json!({"path": "d/a", "content": "x y"})),
        ok("Wrote d/a")
    );
    assert_eq!(
        call(
            "edit_file",
            json!({"path": "d/a", "old_text": "x", "new_text": "z"})
        ),
        ok("Edited d/a in 1 place")
    );
    assert_eq!(call("read_file", json!({"path": "d/a"})), ok("z y"));
    assert_eq!(
        call("move_path", json!({"from": "d/a", "to": "b"})),
        ok("Moved d/a to b")
    );
    assert_eq!(call("list_directory", json!({})), ok("d/\nb"));
    assert_eq!(
        call("delete_path", json!({"path": "d", "recursive": true})),
        ok("Deleted d")
    );
    assert_eq!(
        call("read_file", json!({"path": "d/a"})),
        ("d/a doesn't exist".into(), true)
    );
    let (text, failed) = call("write_file", json!({"path": "b"}));
    assert!(failed && text.contains("missing field `content`"), "{text}");
    let (text, failed) = call("delete_path", json!({"path": "b", "force": true}));
    assert!(failed && text.contains("unknown field `force`"), "{text}");
    c.finish();
}

#[test]
fn an_empty_path_is_the_workspace_only_for_listing() {
    let (home, dir) = workspace();
    fs::create_dir(dir.join("d")).unwrap();
    fs::write(dir.join("a"), "text").unwrap();
    let mut c = Client::start(home.path(), &dir);
    let mut call = |name: &str, args: Value| {
        let params = modern(json!({"name": name, "arguments": args}));
        let result = c.ask("tools/call", params)["result"].clone();
        let text = result["content"][0]["text"].as_str().unwrap().to_string();
        (text, result["isError"].as_bool().unwrap())
    };
    let listing = call("list_directory", json!({}));
    assert_eq!(listing, ("d/\na".to_string(), false));
    assert_eq!(call("list_directory", json!({"path": ""})), listing);

    for (name, args) in [
        ("read_file", json!({"path": ""})),
        ("create_file", json!({"path": "", "content": "x"})),
        ("write_file", json!({"path": "", "content": "x"})),
        (
            "edit_file",
            json!({"path": "", "old_text": "text", "new_text": "x"}),
        ),
        ("create_directory", json!({"path": ""})),
        ("move_path", json!({"from": "", "to": "b"})),
        ("move_path", json!({"from": "a", "to": ""})),
        ("delete_path", json!({"path": ""})),
        ("delete_path", json!({"path": "", "recursive": true})),
    ] {
        let refused = ("The path is empty".to_string(), true);
        assert_eq!(call(name, args.clone()), refused, "{name} {args}");
    }

    // The workspace folder by its other names can't go either.
    let root = dir.canonicalize().unwrap();
    for path in [".", root.to_str().unwrap(), dir.to_str().unwrap()] {
        for (name, args) in [
            ("delete_path", json!({"path": path})),
            ("delete_path", json!({"path": path, "recursive": true})),
            ("move_path", json!({"from": path, "to": "b"})),
            ("move_path", json!({"from": "a", "to": path})),
        ] {
            let refused = "The workspace folder itself can't be changed".to_string();
            assert_eq!(call(name, args.clone()), (refused, true), "{name} {args}");
        }
    }
    assert_eq!(call("list_directory", json!({})), listing);
    assert_eq!(fs::read_to_string(dir.join("a")).unwrap(), "text");
    c.finish();
}

#[test]
fn the_workspace_folder_is_not_moved_or_deleted_by_any_name() {
    let (home, dir) = workspace();
    fs::create_dir(dir.join("src")).unwrap();
    fs::write(dir.join("src/a"), "text").unwrap();
    // As the system names it, and through a link: /var is /private/var on a Mac.
    let real = dir.canonicalize().unwrap().display().to_string();
    let given = dir.display().to_string();
    let itself = "The workspace folder itself can't be changed".to_string();
    let mut forms = vec![
        (".".to_string(), itself.clone()),
        ("./".into(), itself.clone()),
    ];
    for root in [&real, &given] {
        forms.push((root.clone(), itself.clone()));
        forms.push((format!("{root}/"), itself.clone()));
    }
    let up = [
        "src/..".to_string(),
        "./src/..".into(),
        format!("{real}/src/.."),
    ];
    for path in up.iter().flat_map(|p| [p.clone(), format!("{p}/")]) {
        let why = format!("{path} doesn't end in a name");
        forms.push((path, why));
    }

    let mut c = Client::start(home.path(), &dir);
    for (path, why) in forms {
        for (name, args) in [
            ("delete_path", json!({"path": path})),
            ("delete_path", json!({"path": path, "recursive": true})),
            ("move_path", json!({"from": path, "to": "moved"})),
            ("move_path", json!({"from": "src", "to": path})),
        ] {
            let params = modern(json!({"name": name, "arguments": args}));
            let result = c.ask("tools/call", params)["result"].clone();
            assert_eq!(result["isError"], true, "{name} {args}");
            assert_eq!(result["content"][0]["text"], why, "{name} {args}");
            assert_eq!(fs::read_to_string(dir.join("src/a")).unwrap(), "text");
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 1, "{name} {args}");
        }
    }
    // Nothing was logged as changed either.
    assert!(!home.path().join(".local").exists());
    c.finish();
}

#[test]
fn started_in_the_home_folder_it_explains_itself() {
    let (home, _) = workspace();
    let mut c = Client::start(home.path(), home.path());
    let list = c.ask("tools/list", modern(json!({})));
    assert_eq!(names(&list["result"]["tools"]), NAMES);
    let read = c.ask(
        "tools/call",
        modern(json!({"name": "list_directory", "arguments": {}})),
    );
    assert_eq!(read["result"]["isError"], true);
    let text = read["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("not a workspace"), "{text}");
    c.finish();
}

#[test]
fn prints_its_tools_and_version() {
    let (home, dir) = workspace();
    let run = |args: &[&str]| {
        let out = command(home.path(), &dir).args(args).output().unwrap();
        (
            out.status.code().unwrap(),
            String::from_utf8(out.stdout).unwrap(),
        )
    };
    let version = env!("CARGO_PKG_VERSION");
    let (code, out) = run(&["tools", "--json"]);
    let info: Value = serde_json::from_str(&out).unwrap();
    assert_eq!((code, &info["version"]), (0, &json!(version)));
    assert_eq!(names(&info["tools"]), NAMES);
    for t in info["tools"].as_array().unwrap() {
        assert_eq!(t["inputSchema"]["type"], "object");
        assert!(t["annotations"]["readOnlyHint"].is_boolean());
    }
    assert_eq!(run(&["--version"]), (0, format!("matrix-cli {version}\n")));
    assert!(run(&["tools"]).1.starts_with("list_directory\n"));
    assert!(run(&["--help"]).1.contains("Usage:"));
    assert_eq!(run(&["mcp", "--root"]), (2, String::new()));
    let gone = dir.join("gone");
    let gone = gone.to_str().unwrap();
    assert_eq!(run(&["mcp", "--root", gone]), (0, String::new()));
}
