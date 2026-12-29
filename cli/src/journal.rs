//! The log of changed files, which Matrix reads to show changes as they happen.
//!
//! It is one file for all workspaces of the user on this machine. Its first line is
//! `{"log":"<id>"}`, with an id of its own each time the log is started over, and each other
//! line is `{"path":"<absolute path>"}`. internal/mcp/changes.go reads it.

use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::json;

/// Where the log is, below the home folder.
const LOG: &str = ".local/state/matrix/mcp-changes.jsonl";

/// The size past which the log is started over.
const MAX_SIZE: u64 = 256 << 10;

pub struct Journal {
    file: Option<PathBuf>,
}

impl Journal {
    /// The log below `home`; without a home folder nothing is logged.
    pub fn new(home: Option<&Path>) -> Self {
        Journal {
            file: home.map(|h| h.join(LOG)),
        }
    }

    /// Notes that `paths` changed. The change is already made, so a log that can't be
    /// written is only mentioned on standard error.
    pub fn record(&self, paths: &[PathBuf]) {
        let Some(file) = &self.file else { return };
        let lines: String = paths
            .iter()
            .map(|p| format!("{}\n", json!({"path": p.to_string_lossy()})))
            .collect();
        if let Err(e) = append(file, &lines) {
            eprintln!("matrix-cli: {}: {e}", file.display());
        }
    }
}

fn append(file: &Path, lines: &str) -> io::Result<()> {
    match fs::metadata(file) {
        Ok(m) if m.len() <= MAX_SIZE => {
            // One write, so lines of several servers don't mix.
            return OpenOptions::new()
                .append(true)
                .open(file)?
                .write_all(lines.as_bytes());
        }
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    // Paths can tell what the user works on, so only they can read it.
    if let Some(dir) = file.parent() {
        DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    }
    let since_epoch = SystemTime::now().duration_since(UNIX_EPOCH);
    let id = format!(
        "{:x}-{:x}",
        since_epoch.unwrap_or_default().as_nanos(),
        std::process::id()
    );
    let new = file.with_extension(format!("{id}.tmp"));
    let written = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&new)
        .and_then(|mut f| f.write_all(format!("{}\n{lines}", json!({"log": id})).as_bytes()))
        .and_then(|()| fs::rename(&new, file));
    if written.is_err() {
        let _ = fs::remove_file(&new);
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn logs_each_path_after_the_logs_id() {
        let home = tempfile::tempdir().unwrap();
        let j = Journal::new(Some(home.path()));
        j.record(&["/w/a".into(), "/w/b \"q\"\n".into()]);
        j.record(&["/w/c".into()]);
        let file = home.path().join(LOG);
        let text = fs::read_to_string(&file).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert!(lines[0].starts_with("{\"log\":\""), "{text}");
        assert_eq!(
            lines[1..],
            [
                r#"{"path":"/w/a"}"#,
                r#"{"path":"/w/b \"q\"\n"}"#,
                r#"{"path":"/w/c"}"#
            ]
        );
        assert_eq!(
            fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    #[test]
    fn starts_over_with_a_new_id_when_it_has_grown() {
        let home = tempfile::tempdir().unwrap();
        let j = Journal::new(Some(home.path()));
        j.record(&["/w/a".into()]);
        let file = home.path().join(LOG);
        let first = fs::read_to_string(&file).unwrap();
        let filler = "x".repeat(MAX_SIZE as usize);
        fs::write(&file, format!("{first}{filler}\n")).unwrap();
        j.record(&["/w/b".into()]);
        let text = fs::read_to_string(&file).unwrap();
        assert_eq!(text.lines().nth(1), Some(r#"{"path":"/w/b"}"#));
        assert_ne!(text.lines().next(), first.lines().next());
        // No temporary file stays behind.
        assert_eq!(fs::read_dir(file.parent().unwrap()).unwrap().count(), 1);
    }

    #[test]
    fn a_log_that_cannot_be_written_is_no_failure() {
        let home = tempfile::tempdir().unwrap();
        fs::write(home.path().join(".local"), "a file in the way").unwrap();
        Journal::new(Some(home.path())).record(&["/w/a".into()]);
        Journal::new(None).record(&["/w/a".into()]);
    }
}
