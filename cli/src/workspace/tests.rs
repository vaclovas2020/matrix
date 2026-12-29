use super::*;
use std::fs;
use std::os::unix::fs::{PermissionsExt as _, symlink};
use tempfile::TempDir;

/// A workspace `w` next to a folder `out` that nothing may reach, in a home folder.
struct Fixture {
    home: TempDir,
    w: Workspace,
}

impl Fixture {
    fn new() -> Self {
        let home = tempfile::tempdir().unwrap();
        fs::create_dir_all(home.path().join("w/.git")).unwrap();
        fs::create_dir(home.path().join("out")).unwrap();
        fs::write(home.path().join("out/secret"), "secret").unwrap();
        fs::write(home.path().join("w/.git/config"), "git").unwrap();
        fs::write(home.path().join("w/a.txt"), "one\ntwo\nthree\n").unwrap();
        let journal = Journal::new(Some(home.path()));
        let root = Some(home.path().join("w"));
        let w = Workspace::open(root, Some(home.path()), journal).unwrap();
        Fixture { home, w }
    }

    fn path(&self, p: &str) -> PathBuf {
        self.home.path().join("w").join(p)
    }

    fn content(&self, p: &str) -> String {
        fs::read_to_string(self.path(p)).unwrap()
    }

    /// The paths in the change log, relative to the workspace.
    fn log(&self) -> Vec<String> {
        let log = self
            .home
            .path()
            .join(".local/state/matrix/mcp-changes.jsonl");
        let prefix = format!("{}/", self.w.root().display());
        fs::read_to_string(log)
            .unwrap_or_default()
            .lines()
            .skip(1)
            .map(|l| {
                let v: serde_json::Value = serde_json::from_str(l).unwrap();
                let p = v["path"].as_str().unwrap();
                p.strip_prefix(&prefix).unwrap().to_string()
            })
            .collect()
    }
}

fn edit(old: &str, new: &str, all: bool) -> Edit {
    let (old, new) = (old.into(), new.into());
    Edit { old, new, all }
}

fn error<T>(r: Result<T>) -> String {
    r.err().expect("it worked")
}

#[test]
fn lists_folders_first_and_leaves_git_out() {
    let f = Fixture::new();
    fs::create_dir(f.path("src")).unwrap();
    fs::write(f.path("B.txt"), "").unwrap();
    symlink("src", f.path("link")).unwrap();
    symlink("../out", f.path("way-out")).unwrap();
    let all = "link/ (link)\nsrc/\na.txt\nB.txt\nway-out (link)";
    assert_eq!(f.w.list(".").unwrap(), all);
    assert_eq!(f.w.list(f.w.root().to_str().unwrap()).unwrap(), all);
    assert_eq!(f.w.list("src").unwrap(), "The folder is empty.");
    assert_eq!(error(f.w.list("nope")), "nope doesn't exist");
    assert!(error(f.w.list("a.txt")).starts_with("Cannot list a.txt"));
    for i in 0..=MAX_ENTRIES {
        fs::write(f.path(&format!("src/{i:05}")), "").unwrap();
    }
    assert!(f.w.list("src").unwrap().ends_with("\n… and 1 more"));
}

#[test]
fn reads_a_file_whole_or_in_parts() {
    let f = Fixture::new();
    let whole = f.w.read("a.txt", None, None).unwrap();
    assert_eq!(whole.text, "one\ntwo\nthree\n");
    assert_eq!(whole.note, None);
    let abs = f.w.root().join("a.txt");
    let part = f.w.read(abs.to_str().unwrap(), Some(2), Some(2)).unwrap();
    assert_eq!((part.text.as_str(), part.note), ("two\n", None));
    assert_eq!(
        error(f.w.read("a.txt", Some(4), None)),
        "a.txt has only 3 lines"
    );
    assert!(error(f.w.read("a.txt", Some(3), Some(2))).contains("before start_line"));
    fs::write(f.path("empty"), "").unwrap();
    assert_eq!(f.w.read("empty", None, None).unwrap().text, "");
}

#[test]
fn takes_absolute_paths_by_any_name_of_the_folder() {
    let f = Fixture::new();
    symlink(f.w.root(), f.home.path().join("alias")).unwrap();
    let path = f.home.path().join("alias/new/b.txt");
    f.w.create(path.to_str().unwrap(), "b").unwrap();
    assert_eq!(f.content("new/b.txt"), "b");
    let path = f.home.path().join("alias/../out/secret");
    assert!(f.w.read(path.to_str().unwrap(), None, None).is_err());
}

/// Reads a file from `start` on the way the notes say, checking the size of each part.
/// Returns the text put together, and how many parts it came in.
fn follow(f: &Fixture, path: &str, start: usize, end: Option<usize>) -> (String, usize) {
    let (mut text, mut next, mut parts) = (String::new(), start, 0);
    loop {
        let part = f.w.read(path, Some(next), end).unwrap();
        assert!(!part.text.is_empty() && part.text.len() <= MAX_READ);
        let first = next;
        next += part.text.split_inclusive('\n').count();
        text += &part.text;
        parts += 1;
        let Some(note) = part.note else { break };
        let total = f.content(path).lines().count();
        assert_eq!(
            note,
            format!(
                "These are lines {first} to {} of {total}. Read on with start_line {next}.",
                next - 1
            )
        );
    }
    (text, parts)
}

#[test]
fn a_file_up_to_the_limit_comes_whole() {
    let f = Fixture::new();
    let text = "123456789\n".repeat(MAX_READ / 10);
    assert_eq!(text.len(), MAX_READ);
    fs::write(f.path("fits"), &text).unwrap();
    let whole = f.w.read("fits", None, None).unwrap();
    assert!(whole.text == text && whole.note.is_none());
    // One more byte is too much.
    fs::write(f.path("over"), format!("{text}\n")).unwrap();
    let part = f.w.read("over", None, None).unwrap();
    assert!(part.text == text && part.note.is_some());
}

#[test]
fn a_long_file_can_be_read_to_its_end() {
    let f = Fixture::new();
    // Long lines, short ones, and characters of several bytes; no line break at the end.
    let long = format!("{}\n", "x".repeat(995)).repeat(400);
    let short: String = (0..20_000).map(|i| format!("ąčę ⇧⌘O {i}\n")).collect();
    let text = format!("{long}{short}the end");
    fs::write(f.path("long"), &text).unwrap();
    let (got, parts) = follow(&f, "long", 1, None);
    assert!(got == text && parts > text.len() / MAX_READ);
    let (got, _) = follow(&f, "long", 264, None);
    assert!(got == text[263 * 996..]);
}

#[test]
fn a_long_range_is_split_too_and_ends_where_asked() {
    let f = Fixture::new();
    let text = format!("{}\n", "x".repeat(995)).repeat(400);
    fs::write(f.path("long"), &text).unwrap();
    let part = f.w.read("long", Some(11), Some(200)).unwrap();
    assert_eq!(part.text.len(), 40 * 996);
    assert_eq!(
        part.note.unwrap(),
        "These are lines 11 to 50 of 400. Read on with start_line 51."
    );
    let (got, parts) = follow(&f, "long", 11, Some(200));
    assert!(got == text[10 * 996..200 * 996] && parts == 5);
}

#[test]
fn a_line_over_the_limit_is_cut_and_the_note_says_so() {
    let f = Fixture::new();
    let long = "x".repeat(MAX_READ + 1);
    fs::write(f.path("f"), format!("one\n{long}\nthree\n")).unwrap();
    // It isn't started in the part before it.
    let part = f.w.read("f", None, None).unwrap();
    assert_eq!(part.text, "one\n");
    assert!(part.note.unwrap().ends_with("start_line 2."));

    let cut = "Line 2 is too long and was cut: these are its first 40000 of 40001 characters. This tool can't read the rest of it.";
    let part = f.w.read("f", Some(2), None).unwrap();
    assert!(part.text == long[..MAX_READ]);
    assert_eq!(
        part.note.unwrap(),
        format!("{cut} These are lines 2 to 2 of 3. Read on with start_line 3.")
    );
    let part = f.w.read("f", Some(3), None).unwrap();
    assert_eq!((part.text.as_str(), part.note), ("three\n", None));

    // Also when nothing comes after it.
    let part = f.w.read("f", Some(2), Some(2)).unwrap();
    assert_eq!(part.note.unwrap(), cut);
    fs::write(f.path("one"), &long).unwrap();
    let part = f.w.read("one", None, None).unwrap();
    assert!(part.text.len() == MAX_READ && part.note.unwrap().starts_with("Line 1 is too long"));
}

#[test]
fn a_long_line_is_not_cut_inside_a_character() {
    let f = Fixture::new();
    // The limit falls on each byte of a character in turn.
    for shift in 0..4 {
        let line = "x".repeat(shift) + &"ąčę ⇧⌘O".repeat(MAX_READ / 10);
        fs::write(f.path("f"), &line).unwrap();
        let part = f.w.read("f", None, None).unwrap();
        assert!(line.starts_with(&part.text));
        assert!((MAX_READ - 2..=MAX_READ).contains(&part.text.len()));
        let counts = format!(
            "first {} of {} characters",
            part.text.chars().count(),
            line.chars().count()
        );
        assert!(part.note.unwrap().contains(&counts));
    }
}

#[test]
fn refuses_to_read_what_is_not_text() {
    let f = Fixture::new();
    fs::write(f.path("bin"), b"a\0b").unwrap();
    fs::write(f.path("latin"), b"\xe9").unwrap();
    fs::File::create(f.path("huge"))
        .unwrap()
        .set_len(MAX_FILE + 1)
        .unwrap();
    assert_eq!(
        error(f.w.read("bin", None, None)),
        "bin is not a UTF-8 text file"
    );
    assert_eq!(
        error(f.w.read("latin", None, None)),
        "latin is not a UTF-8 text file"
    );
    assert_eq!(
        error(f.w.read("huge", None, None)),
        "huge is larger than 10 MB"
    );
    assert_eq!(error(f.w.read(".", None, None)), ". is a folder");
    let _socket = std::os::unix::net::UnixListener::bind(f.path("s")).unwrap();
    assert_eq!(error(f.w.read("s", None, None)), "s is not a regular file");
}

#[test]
fn creates_files_and_folders_but_replaces_none() {
    let f = Fixture::new();
    f.w.create("x/y/new.txt", "hi").unwrap();
    assert_eq!(f.content("x/y/new.txt"), "hi");
    assert_eq!(error(f.w.create("a.txt", "no")), "a.txt already exists");
    assert_eq!(f.content("a.txt"), "one\ntwo\nthree\n");
    // A link that leads nowhere isn't followed to make its target.
    symlink("../out/new", f.path("dangling")).unwrap();
    assert!(f.w.create("dangling", "no").is_err());
    assert!(!f.home.path().join("out/new").exists());
    f.w.create_dir("p/q").unwrap();
    assert!(f.path("p/q").is_dir());
    assert_eq!(error(f.w.create_dir("p")), "p already exists");
    assert!(f.w.create("a.txt/b", "").is_err());
    assert_eq!(f.log(), ["x/y/new.txt", "p/q"]);
}

#[test]
fn writes_keep_the_mode_and_links() {
    let f = Fixture::new();
    let mode = |p: &str| fs::metadata(f.path(p)).unwrap().permissions().mode() & 0o7777;
    fs::set_permissions(f.path("a.txt"), fs::Permissions::from_mode(0o750)).unwrap();
    f.w.write("a.txt", "new").unwrap();
    assert_eq!((f.content("a.txt").as_str(), mode("a.txt")), ("new", 0o750));

    symlink("a.txt", f.path("link")).unwrap();
    f.w.write("link", "through").unwrap();
    assert_eq!(f.content("a.txt"), "through");
    assert!(f.path("link").is_symlink());

    fs::hard_link(f.path("a.txt"), f.path("twin")).unwrap();
    f.w.write("a.txt", "both").unwrap();
    assert_eq!(f.content("twin"), "both");

    assert!(error(f.w.write("nope", "")).contains("create_file"));
    // The change is logged where it was made, and no temporary file stays.
    assert_eq!(f.log(), ["a.txt", "a.txt", "a.txt"]);
    assert_eq!(f.w.list(".").unwrap(), "a.txt\nlink (link)\ntwin");
}

#[test]
fn a_file_in_a_folder_that_takes_no_new_files_is_written_in_place() {
    let f = Fixture::new();
    fs::create_dir(f.path("d")).unwrap();
    fs::write(f.path("d/f"), "long old text").unwrap();
    fs::set_permissions(f.path("d"), fs::Permissions::from_mode(0o555)).unwrap();
    f.w.write("d/f", "new").unwrap();
    fs::set_permissions(f.path("d"), fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(f.content("d/f"), "new");
}

#[test]
fn edits_the_only_place_or_all() {
    let f = Fixture::new();
    f.w.edit("a.txt", &edit("two", "2", false)).unwrap();
    assert_eq!(f.content("a.txt"), "one\n2\nthree\n");
    let done = f.w.edit("a.txt", &edit("e\n", "E\n", true)).unwrap();
    assert_eq!(done, "Edited a.txt in 2 places");
    assert_eq!(f.content("a.txt"), "onE\n2\nthreE\n");
    assert!(error(f.w.edit("a.txt", &edit("E", "e", false))).contains("2 times"));
    assert!(error(f.w.edit("a.txt", &edit("zzz", "", false))).contains("not in the file"));
    assert!(error(f.w.edit("a.txt", &edit("", "x", false))).contains("empty"));
    assert!(error(f.w.edit("a.txt", &edit("E", "E", true))).contains("the same"));
    assert_eq!(f.log().len(), 2);
}

#[test]
fn edits_keep_windows_line_breaks() {
    let f = Fixture::new();
    fs::write(f.path("w.txt"), "one\r\ntwo\r\nthree\r\n").unwrap();
    f.w.edit("w.txt", &edit("one\ntwo\n", "1\n2\n", false))
        .unwrap();
    assert_eq!(f.content("w.txt"), "1\r\n2\r\nthree\r\n");
}

#[test]
fn moves_without_replacing() {
    let f = Fixture::new();
    f.w.rename("a.txt", "x/b.txt").unwrap();
    assert_eq!(f.content("x/b.txt"), "one\ntwo\nthree\n");
    assert_eq!(f.log(), ["a.txt", "x/b.txt"]);
    fs::write(f.path("c.txt"), "c").unwrap();
    assert_eq!(
        error(f.w.rename("c.txt", "x/b.txt")),
        "x/b.txt already exists"
    );
    assert!(error(f.w.rename("c.txt", "c.txt")).contains("already exists"));
    assert_eq!(error(f.w.rename("nope", "y")), "nope doesn't exist");
    assert!(f.w.rename("x", "x/inside").is_err());
    // Only the case changes, also on a disk that ignores it.
    f.w.rename("c.txt", "C.txt").unwrap();
    assert!(f.w.list(".").unwrap().contains("C.txt"));
}

#[test]
fn deletes_full_folders_only_when_asked() {
    let f = Fixture::new();
    fs::create_dir_all(f.path("d/e")).unwrap();
    fs::write(f.path("d/e/f"), "").unwrap();
    assert!(error(f.w.delete("d", false)).contains("recursive"));
    f.w.delete("d", true).unwrap();
    assert!(!f.path("d").exists());
    f.w.create_dir("empty").unwrap();
    f.w.delete("empty/", false).unwrap();
    f.w.delete("a.txt", false).unwrap();
    assert_eq!(error(f.w.delete("a.txt", false)), "a.txt doesn't exist");
    // A link goes, and what it leads to stays.
    symlink("../out", f.path("way-out")).unwrap();
    f.w.delete("way-out", true).unwrap();
    assert!(f.home.path().join("out/secret").exists());
    assert_eq!(f.log(), ["d", "empty", "empty", "a.txt", "way-out"]);
}

#[test]
fn nothing_leads_out_of_the_workspace() {
    let f = Fixture::new();
    let out = f.home.path().canonicalize().unwrap().join("out");
    symlink("../out", f.path("dir")).unwrap();
    symlink(out.join("secret"), f.path("file")).unwrap();
    let abs = out.join("secret").display().to_string();
    let sibling = format!("{}-other/x", f.w.root().display());
    for p in [
        "../out/secret",
        "dir/secret",
        "file",
        &abs,
        &sibling,
        "/etc/hosts",
        "x/../../out/secret",
    ] {
        assert!(f.w.read(p, None, None).is_err(), "read {p}");
        assert!(f.w.write(p, "x").is_err(), "write {p}");
        assert!(
            f.w.edit(p, &edit("secret", "x", false)).is_err(),
            "edit {p}"
        );
    }
    for p in ["../out/new", "dir/new", "../new", "/tmp/matrix-new"] {
        assert!(f.w.create(p, "").is_err(), "create {p}");
        assert!(f.w.create_dir(p).is_err(), "create folder {p}");
        assert!(f.w.rename("a.txt", p).is_err(), "move to {p}");
    }
    for p in ["../out/secret", "dir/secret", "../out", &abs] {
        assert!(f.w.rename(p, "mine").is_err(), "move {p}");
        assert!(f.w.delete(p, true).is_err(), "delete {p}");
    }
    assert!(f.w.list("dir").is_err() && f.w.list("..").is_err());
    assert!(error(f.w.read("../out/secret", None, None)).contains("outside the workspace"));
    assert!(error(f.w.read("file", None, None)).contains("outside the workspace"));
    assert_eq!(fs::read_to_string(out.join("secret")).unwrap(), "secret");
    assert_eq!(fs::read_dir(&out).unwrap().count(), 1);
    assert_eq!(f.log(), Vec::<String>::new());
}

#[test]
fn git_data_and_the_workspace_itself_stay() {
    let f = Fixture::new();
    symlink(".git", f.path("alias")).unwrap();
    for p in [
        ".git/config",
        ".GIT/config",
        "alias/config",
        "./.git/config",
    ] {
        assert!(f.w.write(p, "x").is_err(), "write {p}");
        assert!(f.w.delete(p, false).is_err(), "delete {p}");
        assert!(f.w.rename(p, "mine").is_err(), "move {p}");
    }
    for p in [".git/hooks/pre-commit", "sub/.git/config", "alias/new"] {
        assert!(f.w.create(p, "x").is_err(), "create {p}");
        assert!(f.w.rename("a.txt", p).is_err(), "move to {p}");
    }
    let root = f.w.root().display().to_string();
    for p in [".", "./", "", &root] {
        assert!(f.w.delete(p, true).is_err(), "delete {p}");
        assert!(f.w.rename(p, "x").is_err(), "move {p}");
    }
    fs::create_dir_all(f.path("nested/repo/.git")).unwrap();
    assert!(error(f.w.delete("nested", true)).contains("Git repository"));
    // Reading is fine, and so are other names that begin the same.
    assert_eq!(f.w.read(".git/config", None, None).unwrap().text, "git");
    f.w.create(".gitignore", "bin\n").unwrap();
    f.w.create(".github/x.yml", "").unwrap();
    assert_eq!(f.content(".git/config"), "git");
}

#[test]
fn the_home_folder_is_a_workspace_only_when_asked_for() {
    let home = tempfile::tempdir().unwrap();
    let here = std::env::current_dir().unwrap();
    let open = |root: Option<&Path>, home: &Path| {
        Workspace::open(root.map(Into::into), Some(home), Journal::new(None))
            .map(|w| w.root().to_path_buf())
    };
    assert!(error(open(None, &here)).contains("not a workspace"));
    assert_eq!(
        open(None, home.path()).unwrap(),
        here.canonicalize().unwrap()
    );
    assert!(open(Some(home.path()), home.path()).is_ok());
    assert!(error(open(Some(&home.path().join("gone")), &here)).contains("Cannot open"));
}
