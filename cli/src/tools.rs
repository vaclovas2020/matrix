//! The tools, as agents see them.

use std::path::PathBuf;

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};

use crate::journal::Journal;
use crate::workspace::{Edit, Workspace};

/// A tool as `tools/list` describes it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Definition {
    pub name: &'static str,
    pub title: &'static str,
    pub description: &'static str,
    pub input_schema: Value,
    pub annotations: Annotations,
}

/// What a tool does to files, for clients to decide when to ask the user.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Annotations {
    read_only_hint: bool,
    destructive_hint: bool,
    idempotent_hint: bool,
    open_world_hint: bool,
}

const READS: Annotations = hints(true, false, true);
const ADDS: Annotations = hints(false, false, false);
const REPLACES: Annotations = hints(false, true, false);

const fn hints(read_only: bool, destructive: bool, idempotent: bool) -> Annotations {
    Annotations {
        read_only_hint: read_only,
        destructive_hint: destructive,
        idempotent_hint: idempotent,
        open_world_hint: false,
    }
}

fn schema(properties: Value, required: &[&str]) -> Value {
    json!({
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": false,
    })
}

fn path(what: &str) -> Value {
    let description = format!("{what}, relative to the workspace folder or absolute inside it");
    json!({"type": "string", "description": description})
}

pub fn definitions() -> Vec<Definition> {
    let text = |description: &str| json!({"type": "string", "description": description});
    let flag = |description: &str| json!({"type": "boolean", "default": false, "description": description});
    let line =
        |description: &str| json!({"type": "integer", "minimum": 1, "description": description});
    vec![
        Definition {
            name: "list_directory",
            title: "List a folder",
            description: "Lists the files and folders in a folder of the workspace, folders first. Names of folders end with a slash.",
            input_schema: schema(
                json!({"path": path("The folder; the workspace folder itself when left out")}),
                &[],
            ),
            annotations: READS,
        },
        Definition {
            name: "read_file",
            title: "Read a file",
            description: "Reads a text file of the workspace, whole or from one line to another. A long file comes in parts, with a note on where to go on; a line too long for one part is cut, and the note says so.",
            input_schema: schema(
                json!({
                    "path": path("The file"),
                    "start_line": line("The first line to read, counted from 1"),
                    "end_line": line("The last line to read"),
                }),
                &["path"],
            ),
            annotations: READS,
        },
        Definition {
            name: "create_file",
            title: "Create a file",
            description: "Creates a text file in the workspace, and the folders it goes in. Fails if there is one already.",
            input_schema: schema(
                json!({"path": path("The new file"), "content": text("Its text; empty when left out")}),
                &["path"],
            ),
            annotations: ADDS,
        },
        Definition {
            name: "write_file",
            title: "Replace a file's text",
            description: "Replaces the whole text of an existing file of the workspace. To change only a part of it, use edit_file.",
            input_schema: schema(
                json!({"path": path("The file"), "content": text("Its new text")}),
                &["path", "content"],
            ),
            annotations: REPLACES,
        },
        Definition {
            name: "edit_file",
            title: "Edit a file",
            description: "Replaces a piece of text in a file of the workspace. The text must be in the file exactly as given, once, unless replace_all is set.",
            input_schema: schema(
                json!({
                    "path": path("The file"),
                    "old_text": text("The text to replace, with enough around it to be the only such place"),
                    "new_text": text("What to put in its place; empty to delete it"),
                    "replace_all": flag("Replace every occurrence"),
                }),
                &["path", "old_text", "new_text"],
            ),
            annotations: REPLACES,
        },
        Definition {
            name: "create_directory",
            title: "Create a folder",
            description: "Creates a folder in the workspace, and the folders it goes in.",
            input_schema: schema(json!({"path": path("The new folder")}), &["path"]),
            annotations: ADDS,
        },
        Definition {
            name: "move_path",
            title: "Move or rename",
            description: "Moves or renames a file or folder of the workspace. Fails if there is something at the new place.",
            input_schema: schema(
                json!({"from": path("The file or folder"), "to": path("Its new path, with its name")}),
                &["from", "to"],
            ),
            annotations: REPLACES,
        },
        Definition {
            name: "delete_path",
            title: "Delete a file or folder",
            description: "Deletes a file or folder of the workspace for good. A folder that isn't empty is deleted only when recursive is set.",
            input_schema: schema(
                json!({"path": path("The file or folder"), "recursive": flag("Delete a folder with everything in it")}),
                &["path"],
            ),
            annotations: REPLACES,
        },
    ]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListArgs {
    path: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadArgs {
    path: String,
    start_line: Option<usize>,
    end_line: Option<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateArgs {
    path: String,
    #[serde(default)]
    content: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WriteArgs {
    path: String,
    content: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditArgs {
    path: String,
    old_text: String,
    new_text: String,
    #[serde(default)]
    replace_all: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PathArgs {
    path: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MoveArgs {
    from: String,
    to: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DeleteArgs {
    path: String,
    #[serde(default)]
    recursive: bool,
}

/// The texts a tool answers with, or why it failed.
type Answer = Result<Vec<String>, String>;

/// The tools for the files of one workspace.
pub struct Tools {
    /// Why no tool can work, when there is no workspace to work in.
    workspace: Result<Workspace, String>,
}

impl Tools {
    /// The tools for the files of `root`, or of the current folder. Without a usable folder
    /// the server still runs, so the agent can read why its tools fail.
    pub fn open(root: Option<PathBuf>) -> Self {
        let home = std::env::home_dir().filter(|h| h.is_absolute());
        let journal = Journal::new(home.as_deref());
        Tools {
            workspace: Workspace::open(root, home.as_deref(), journal),
        }
    }

    /// What agents are told about the server.
    pub fn instructions(&self) -> String {
        match &self.workspace {
            Ok(w) => format!(
                "Files of {}, the workspace open in the Matrix code editor. Prefer these tools for creating, editing, moving and deleting files there: the editor shows such changes at once.",
                w.root().display()
            ),
            Err(e) => e.clone(),
        }
    }

    /// Runs a tool, or returns None when there is none of that name.
    pub fn call(&self, name: &str, args: Value) -> Option<Answer> {
        let run: fn(&Workspace, Value) -> Answer = match name {
            "list_directory" => |w, v| {
                let a: ListArgs = parse(v)?;
                // Some agents send an empty path rather than none. Only here does that mean the
                // workspace folder: the other tools refuse it.
                let path = a.path.filter(|p| !p.is_empty());
                one(w.list(path.as_deref().unwrap_or(".")))
            },
            "read_file" => |w, v| {
                let a: ReadArgs = parse(v)?;
                let part = w.read(&a.path, a.start_line, a.end_line)?;
                Ok([Some(part.text), part.note].into_iter().flatten().collect())
            },
            "create_file" => |w, v| {
                let a: CreateArgs = parse(v)?;
                one(w.create(&a.path, &a.content))
            },
            "write_file" => |w, v| {
                let a: WriteArgs = parse(v)?;
                one(w.write(&a.path, &a.content))
            },
            "edit_file" => |w, v| {
                let a: EditArgs = parse(v)?;
                one(w.edit(
                    &a.path,
                    &Edit {
                        old: a.old_text,
                        new: a.new_text,
                        all: a.replace_all,
                    },
                ))
            },
            "create_directory" => |w, v| {
                let a: PathArgs = parse(v)?;
                one(w.create_dir(&a.path))
            },
            "move_path" => |w, v| {
                let a: MoveArgs = parse(v)?;
                one(w.rename(&a.from, &a.to))
            },
            "delete_path" => |w, v| {
                let a: DeleteArgs = parse(v)?;
                one(w.delete(&a.path, a.recursive))
            },
            _ => return None,
        };
        Some(match &self.workspace {
            Ok(w) => run(w, args),
            Err(e) => Err(e.clone()),
        })
    }
}

fn parse<T: DeserializeOwned>(args: Value) -> Result<T, String> {
    serde_json::from_value(args).map_err(|e| format!("Invalid arguments: {e}"))
}

fn one(text: Result<String, String>) -> Answer {
    text.map(|t| vec![t])
}
