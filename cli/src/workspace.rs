//! File operations confined to one folder.
//!
//! Every access goes through a handle of the folder (cap_std's Dir), which refuses paths and
//! symbolic links that lead out of it, also when they change while a tool runs.

use std::collections::BTreeSet;
use std::io::{self, ErrorKind, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use cap_std::ambient_authority;
use cap_std::fs::{Dir, File, Metadata, MetadataExt, OpenOptions, Permissions, PermissionsExt};

use crate::journal::Journal;

/// The largest file that is read or edited: the largest one Matrix's editor opens.
const MAX_FILE: u64 = 10 << 20;

/// The most text one read returns, in bytes; the rest is left for the next. Claude Code puts
/// results of more than about 50,000 bytes in a file, and shows the model only their start.
/// That counts the note and the JSON around the text, where quotes, backslashes and line
/// breaks take two bytes each, so this leaves room for them.
const MAX_READ: usize = 40_000;

/// The most entries a listing has.
const MAX_ENTRIES: usize = 2000;

pub struct Workspace {
    dir: Dir,
    root: PathBuf,
    journal: Journal,
}

/// Text of a file, and a note when there is more of it.
#[derive(Debug, PartialEq)]
pub struct Part {
    pub text: String,
    pub note: Option<String>,
}

/// A replacement of text in a file.
pub struct Edit {
    pub old: String,
    pub new: String,
    /// Whether every occurrence is replaced, rather than the only one.
    pub all: bool,
}

type Result<T> = std::result::Result<T, String>;

impl Workspace {
    /// Opens `root`, or the current folder. The home folder and the whole disk are taken only
    /// when asked for as `root`: an agent started there is not in a workspace.
    pub fn open(root: Option<PathBuf>, home: Option<&Path>, journal: Journal) -> Result<Self> {
        let given = root.is_some();
        let path = match root {
            Some(p) => p,
            None => std::env::current_dir().map_err(|e| format!("No current folder: {e}"))?,
        };
        let fail = |e: io::Error| format!("Cannot open the workspace {}: {e}", path.display());
        let root = path.canonicalize().map_err(fail)?;
        let home = home.and_then(|h| h.canonicalize().ok());
        if !given && (root.parent().is_none() || Some(&root) == home.as_ref()) {
            return Err(format!(
                "matrix-cli was started in {}, which is not a workspace. Start the agent in a project's folder, or set matrix-cli up with --root DIR.",
                root.display()
            ));
        }
        let dir = Dir::open_ambient_dir(&root, ambient_authority()).map_err(fail)?;
        Ok(Workspace { dir, root, journal })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn list(&self, path: &str) -> Result<String> {
        let at = self.resolve(path)?;
        let fail = |e| failed("list", path, e);
        let mut names = BTreeSet::new();
        for entry in self.dir.read_dir(at.dir_path()).map_err(fail)? {
            let entry = entry.map_err(fail)?;
            let name = entry.file_name();
            if is_git(&name) {
                continue;
            }
            let mut kind = entry.file_type().map_err(fail)?;
            let link = kind.is_symlink();
            // A link that leads nowhere, or out of the workspace, is listed as it is.
            if link && let Ok(m) = self.dir.metadata(at.path.join(&name)) {
                kind = m.file_type();
            }
            let name = name.to_string_lossy();
            let slash = if kind.is_dir() { "/" } else { "" };
            let note = if link { " (link)" } else { "" };
            names.insert((
                !kind.is_dir(),
                name.to_lowercase(),
                format!("{name}{slash}{note}"),
            ));
        }
        if names.is_empty() {
            return Ok("The folder is empty.".into());
        }
        let more = names.len().saturating_sub(MAX_ENTRIES);
        let mut lines: Vec<String> = names
            .into_iter()
            .take(MAX_ENTRIES)
            .map(|(_, _, line)| line)
            .collect();
        if more > 0 {
            lines.push(format!("… and {more} more"));
        }
        Ok(lines.join("\n"))
    }

    pub fn read(&self, path: &str, start: Option<usize>, end: Option<usize>) -> Result<Part> {
        let text = self.text(&self.resolve(path)?, path)?.0;
        let first = start.unwrap_or(1).max(1);
        let last = end.unwrap_or(usize::MAX);
        if last < first {
            return Err(format!("end_line {last} is before start_line {first}"));
        }
        let total = text.split_inclusive('\n').count();
        if first > total.max(1) {
            return Err(format!("{path} has only {total} lines"));
        }
        let mut part = String::new();
        let mut next = first;
        let mut notes = Vec::new();
        for line in text.split_inclusive('\n').skip(first - 1) {
            if next > last || part.len() + line.len() > MAX_READ {
                break;
            }
            part += line;
            next += 1;
        }
        if next == first
            && let Some(line) = text.split_inclusive('\n').nth(first - 1)
        {
            // Not even one line fits. Its start is returned, so that reading on gets further.
            part += &line[..line.floor_char_boundary(MAX_READ)];
            next += 1;
            notes.push(format!(
                "Line {first} is too long and was cut: these are its first {} of {} characters. This tool can't read the rest of it.",
                part.chars().count(),
                line.trim_end_matches(['\r', '\n']).chars().count()
            ));
        }
        if next <= total && next <= last {
            notes.push(format!(
                "These are lines {first} to {} of {total}. Read on with start_line {next}.",
                next - 1
            ));
        }
        let note = (!notes.is_empty()).then(|| notes.join(" "));
        Ok(Part { text: part, note })
    }

    pub fn create(&self, path: &str, content: &str) -> Result<String> {
        let at = self.resolve_change(path)?;
        let fail = |e| failed("create", path, e);
        if at.exists {
            return Err(format!("{path} already exists"));
        }
        if let Some(parent) = at.path.parent().filter(|p| !p.as_os_str().is_empty()) {
            self.dir.create_dir_all(parent).map_err(fail)?;
        }
        let mut options = OpenOptions::new();
        let mut file = self
            .dir
            .open_with(&at.path, options.write(true).create_new(true))
            .map_err(fail)?;
        if let Err(e) = file.write_all(content.as_bytes()) {
            let _ = self.dir.remove_file(&at.path);
            return Err(fail(e));
        }
        self.changed(&[&at.path]);
        Ok(format!("Created {path}"))
    }

    pub fn write(&self, path: &str, content: &str) -> Result<String> {
        let at = self.resolve_change(path)?;
        if !at.exists {
            return Err(format!(
                "{path} doesn't exist. Use create_file for a new file."
            ));
        }
        let meta = self.regular(&at, path)?;
        self.replace(&at, content, &meta)
            .map_err(|e| failed("write", path, e))?;
        self.changed(&[&at.path]);
        Ok(format!("Wrote {path}"))
    }

    pub fn edit(&self, path: &str, edit: &Edit) -> Result<String> {
        let at = self.resolve_change(path)?;
        let (text, meta) = self.text(&at, path)?;
        let (text, n) = apply(&text, edit).map_err(|e| format!("{path}: {e}"))?;
        self.replace(&at, &text, &meta)
            .map_err(|e| failed("write", path, e))?;
        self.changed(&[&at.path]);
        let places = if n == 1 { "place" } else { "places" };
        Ok(format!("Edited {path} in {n} {places}"))
    }

    pub fn create_dir(&self, path: &str) -> Result<String> {
        let at = self.resolve_change(path)?;
        if at.exists {
            return Err(format!("{path} already exists"));
        }
        self.dir
            .create_dir_all(&at.path)
            .map_err(|e| failed("create", path, e))?;
        self.changed(&[&at.path]);
        Ok(format!("Created {path}"))
    }

    pub fn rename(&self, from: &str, to: &str) -> Result<String> {
        let src = self.resolve_entry(from)?;
        let dst = self.resolve_entry(to)?;
        let fail = |e| failed("move", from, e);
        let moved = self.dir.symlink_metadata(&src).map_err(fail)?;
        if let Ok(there) = self.dir.symlink_metadata(&dst) {
            // On a disk that ignores case, "Readme" is there as "README" already; changing
            // only the case is still a rename.
            let same = (there.dev(), there.ino()) == (moved.dev(), moved.ino());
            let lower = |p: &Path| p.to_string_lossy().to_lowercase();
            if !same || src == dst || lower(&src) != lower(&dst) {
                return Err(format!("{to} already exists"));
            }
        }
        if let Some(parent) = dst.parent().filter(|p| !p.as_os_str().is_empty()) {
            self.dir.create_dir_all(parent).map_err(fail)?;
        }
        self.dir.rename(&src, &self.dir, &dst).map_err(fail)?;
        self.changed(&[&src, &dst]);
        Ok(format!("Moved {from} to {to}"))
    }

    pub fn delete(&self, path: &str, recursive: bool) -> Result<String> {
        let at = self.resolve_entry(path)?;
        let fail = |e| failed("delete", path, e);
        let meta = self.dir.symlink_metadata(&at).map_err(fail)?;
        if !meta.is_dir() {
            // A link goes, not what it leads to.
            self.dir.remove_file(&at).map_err(fail)?;
        } else if !recursive {
            self.dir.remove_dir(&at).map_err(|e| match e.kind() {
                ErrorKind::DirectoryNotEmpty => {
                    format!("{path} is not empty. Set recursive to delete everything in it.")
                }
                _ => fail(e),
            })?;
        } else {
            if self.has_git(&at).map_err(fail)? {
                return Err(format!(
                    "{path} has a Git repository in it, which these tools don't delete"
                ));
            }
            self.dir.remove_dir_all(&at).map_err(fail)?;
        }
        self.changed(&[&at]);
        Ok(format!("Deleted {path}"))
    }

    fn changed(&self, paths: &[&Path]) {
        let paths: Vec<PathBuf> = paths.iter().map(|p| self.root.join(p)).collect();
        self.journal.record(&paths);
    }

    /// The path relative to the workspace. An absolute one must be inside it.
    fn relative<'a>(&self, path: &'a str) -> Result<&'a Path> {
        let p = Path::new(path);
        if path.is_empty() {
            return Err("The path is empty".into());
        }
        if !p.is_absolute() {
            return Ok(p);
        }
        if let Ok(rel) = p.strip_prefix(&self.root) {
            return Ok(rel);
        }
        // The folder can have other names, through links: /tmp is /private/tmp on a Mac.
        p.ancestors()
            .find(|a| a.canonicalize().is_ok_and(|a| a == self.root))
            .and_then(|a| p.strip_prefix(a).ok())
            .ok_or_else(|| outside(path, &self.root))
    }

    /// Finds where a path leads, through any links. What doesn't exist yet is kept as given.
    fn resolve(&self, path: &str) -> Result<Place> {
        let mut existing = self.relative(path)?;
        let mut missing: Vec<Component> = Vec::new();
        loop {
            // An empty path is the workspace itself.
            if existing.as_os_str().is_empty() {
                break;
            }
            match self.dir.canonicalize(existing) {
                Ok(p) => {
                    let mut path: PathBuf = p.components().filter(is_name).collect();
                    path.extend(missing.iter().rev());
                    let exists = missing.is_empty();
                    return Ok(Place { path, exists });
                }
                Err(e) if e.kind() == ErrorKind::NotFound => {
                    let last = existing.components().next_back();
                    let Some(last @ Component::Normal(_)) = last else {
                        return Err(failed("find", path, e));
                    };
                    missing.push(last);
                    existing = existing.parent().unwrap_or(Path::new(""));
                }
                Err(e) if e.kind() == ErrorKind::PermissionDenied && self.leaves(existing) => {
                    return Err(outside(path, &self.root));
                }
                Err(e) => return Err(failed("find", path, e)),
            }
        }
        let exists = missing.is_empty();
        let path = missing.iter().rev().collect();
        Ok(Place { path, exists })
    }

    /// Whether a path that couldn't be followed leads out of the workspace, rather than to
    /// something the user has no access to. Only the wording of an error depends on it.
    fn leaves(&self, path: &Path) -> bool {
        match self.root.join(path).canonicalize() {
            Ok(p) => !p.starts_with(&self.root),
            Err(_) => path.components().any(|c| c == Component::ParentDir),
        }
    }

    /// Like resolve, for a file or folder about to change.
    fn resolve_change(&self, path: &str) -> Result<Place> {
        let at = self.resolve(path)?;
        self.check_change(path, &at.path)?;
        Ok(at)
    }

    /// Finds the entry a path names, which may be a link, about to be moved or deleted.
    fn resolve_entry(&self, path: &str) -> Result<PathBuf> {
        let rel = self.relative(path)?;
        let entry = match rel.components().next_back() {
            None | Some(Component::CurDir) => PathBuf::new(),
            Some(Component::Normal(name)) => {
                let parent = rel.parent().unwrap_or(Path::new(""));
                match parent.to_str() {
                    None | Some("") => PathBuf::from(name),
                    Some(parent) => self.resolve(parent)?.path.join(name),
                }
            }
            Some(_) => return Err(format!("{path} doesn't end in a name")),
        };
        self.check_change(path, &entry)?;
        Ok(entry)
    }

    fn check_change(&self, path: &str, at: &Path) -> Result<()> {
        if at.as_os_str().is_empty() {
            return Err("The workspace folder itself can't be changed".into());
        }
        if at.iter().any(is_git) {
            return Err(format!(
                "{path} is Git's own data, which these tools don't change"
            ));
        }
        Ok(())
    }

    /// Whether there is a Git repository in a folder, at any depth.
    fn has_git(&self, dir: &Path) -> io::Result<bool> {
        for entry in self.dir.read_dir(dir)? {
            let entry = entry?;
            let name = entry.file_name();
            if is_git(&name) || (entry.file_type()?.is_dir() && self.has_git(&dir.join(&name))?) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Fails for anything but a regular file: opening a pipe, say, could wait forever.
    fn regular(&self, at: &Place, path: &str) -> Result<Metadata> {
        let meta = self
            .dir
            .metadata(at.dir_path())
            .map_err(|e| failed("open", path, e))?;
        if meta.is_dir() {
            return Err(format!("{path} is a folder"));
        }
        if !meta.is_file() {
            return Err(format!("{path} is not a regular file"));
        }
        Ok(meta)
    }

    fn text(&self, at: &Place, path: &str) -> Result<(String, Metadata)> {
        let meta = self.regular(at, path)?;
        let too_large = || format!("{path} is larger than {} MB", MAX_FILE >> 20);
        if meta.len() > MAX_FILE {
            return Err(too_large());
        }
        let mut data = Vec::new();
        self.dir
            .open(&at.path)
            .and_then(|f| f.take(MAX_FILE + 1).read_to_end(&mut data))
            .map_err(|e| failed("read", path, e))?;
        if data.len() as u64 > MAX_FILE {
            return Err(too_large());
        }
        match String::from_utf8(data) {
            Ok(text) if !text.contains('\0') => Ok((text, meta)),
            _ => Err(format!("{path} is not a UTF-8 text file")),
        }
    }

    /// Replaces a file's content: in a new file that takes its place, so nobody sees it half
    /// written, or in the file itself where a new one can't be just like it.
    fn replace(&self, at: &Place, content: &str, meta: &Metadata) -> io::Result<()> {
        // Opened first: a file the user can't write to is not to be replaced either.
        let mut file = self
            .dir
            .open_with(&at.path, OpenOptions::new().write(true))?;
        // Another name of the file would keep the old content.
        if meta.nlink() == 1 && self.swap(&at.path, content, meta).is_ok() {
            return Ok(());
        }
        file.set_len(0)?;
        file.write_all(content.as_bytes())
    }

    fn swap(&self, path: &Path, content: &str, meta: &Metadata) -> io::Result<()> {
        static COUNT: AtomicU32 = AtomicU32::new(0);
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let n = COUNT.fetch_add(1, Ordering::Relaxed);
        let temp = path.with_file_name(format!(".{name}.matrix-{}-{n}", std::process::id()));
        let file = self
            .dir
            .open_with(&temp, OpenOptions::new().write(true).create_new(true))?;
        let done = fill(file, content, meta).and_then(|()| self.dir.rename(&temp, &self.dir, path));
        if done.is_err() {
            let _ = self.dir.remove_file(&temp);
        }
        done
    }
}

/// Where a path leads, relative to the workspace, through no links.
struct Place {
    path: PathBuf,
    exists: bool,
}

impl Place {
    /// The path for operations on what may be the workspace itself, whose own path is empty.
    fn dir_path(&self) -> &Path {
        if self.path.as_os_str().is_empty() {
            Path::new(".")
        } else {
            &self.path
        }
    }
}

/// Writes a new file that is to replace one with `meta`, with the same owner and mode.
fn fill(mut file: File, content: &str, meta: &Metadata) -> io::Result<()> {
    let new = file.metadata()?;
    if (new.uid(), new.gid()) != (meta.uid(), meta.gid()) {
        return Err(io::Error::other("the new file has another owner"));
    }
    // Before writing, so others can't read a private file's content meanwhile.
    file.set_permissions(Permissions::from_mode(meta.mode() & 0o7777))?;
    file.write_all(content.as_bytes())
}

/// Replaces text, and says in how many places.
fn apply(text: &str, edit: &Edit) -> Result<(String, usize)> {
    if edit.old.is_empty() {
        return Err("old_text is empty".into());
    }
    if edit.old == edit.new {
        return Err("old_text and new_text are the same".into());
    }
    let (mut old, mut new) = (edit.old.clone(), edit.new.clone());
    let mut n = text.matches(&old).count();
    // Agents write line breaks as \n also for files that have \r\n.
    if n == 0 && text.contains("\r\n") {
        let crlf = |s: &str| s.replace("\r\n", "\n").replace('\n', "\r\n");
        (old, new) = (crlf(&old), crlf(&new));
        n = text.matches(&old).count();
    }
    match n {
        0 => Err("old_text is not in the file".into()),
        2.. if !edit.all => Err(format!(
            "old_text is in the file {n} times. Give more of the text around it, or set replace_all."
        )),
        _ => Ok((text.replace(&old, &new), n)),
    }
}

fn is_name(c: &Component) -> bool {
    matches!(c, Component::Normal(_))
}

/// Whether this is the name of Git's own data; some disks ignore case.
fn is_git(name: impl AsRef<std::ffi::OsStr>) -> bool {
    name.as_ref().eq_ignore_ascii_case(".git")
}

fn outside(path: &str, root: &Path) -> String {
    format!("{path} is outside the workspace {}", root.display())
}

fn failed(what: &str, path: &str, e: io::Error) -> String {
    match e.kind() {
        ErrorKind::NotFound => format!("{path} doesn't exist"),
        _ => format!("Cannot {what} {path}: {e}"),
    }
}

#[cfg(test)]
mod tests;
