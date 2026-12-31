//! matrix-cli gives coding agents that run in a terminal (Claude Code, Codex, Devin, Grok) tools
//! to change the files of the folder they work in, over MCP on standard input and output.
//! Matrix installs it where the folder is: on this Mac or on an SSH host.

mod journal;
mod protocol;
mod tools;
mod workspace;

use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::process::ExitCode;

use serde_json::json;

const USAGE: &str = "\
matrix-cli lets coding agents change the files of a Matrix workspace.

Usage:
  matrix-cli mcp [--root DIR]   serve MCP on standard input and output, for the files of
                                DIR, or of the current folder
  matrix-cli tools [--json]     list the tools it offers
  matrix-cli --version          print the version
";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let done = match args[..] {
        ["mcp"] => serve(None),
        ["mcp", "--root", dir] => serve(Some(dir.into())),
        ["tools"] => list_tools(),
        ["tools", "--json"] => print(&format!(
            "{}\n",
            json!({"version": env!("CARGO_PKG_VERSION"), "tools": tools::definitions()})
        )),
        ["--version" | "-V"] => print(&format!("matrix-cli {}\n", env!("CARGO_PKG_VERSION"))),
        ["--help" | "-h" | "help"] => print(USAGE),
        _ => {
            eprint!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        // Whoever read the output has gone.
        Err(e) if e.kind() == io::ErrorKind::BrokenPipe => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("matrix-cli: {e}");
            ExitCode::FAILURE
        }
    }
}

fn print(text: &str) -> io::Result<()> {
    io::stdout().write_all(text.as_bytes())
}

fn list_tools() -> io::Result<()> {
    let mut out = String::new();
    for t in tools::definitions() {
        out += &format!("{}\n    {}\n", t.name, t.description);
    }
    print(&out)
}

/// Answers the messages on standard input, one per line, until it ends.
fn serve(root: Option<PathBuf>) -> io::Result<()> {
    let mut server = protocol::Server::new(tools::Tools::open(root));
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().split(b'\n') {
        let line = line?;
        if line.trim_ascii().is_empty() {
            continue;
        }
        if let Some(answer) = server.handle(&line) {
            // Compact JSON has no line breaks of its own.
            out.write_all(format!("{answer}\n").as_bytes())?;
            out.flush()?;
        }
    }
    Ok(())
}
