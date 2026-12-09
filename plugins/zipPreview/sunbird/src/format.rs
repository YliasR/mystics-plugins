// SPDX-License-Identifier: GPL-3.0-or-later
//! Text output: human-readable sizes, the folder tree, the one-line summary and the plain file
//! list used by the copy button.

use std::collections::BTreeMap;
use std::fmt::Write;

use crate::zip::Entry;

/// Lines shown in the tree before the rest is summarised.
pub const MAX_TREE_LINES: usize = 2000;
/// Characters kept from a single path segment or file name.
const MAX_NAME: usize = 200;

/// Decimal units, matching how Discord labels attachment sizes.
#[must_use]
pub fn size(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["KB", "MB", "GB", "TB", "PB"];
    if bytes < 1000 {
        return format!("{bytes} B");
    }
    #[expect(clippy::cast_precision_loss, reason = "display only")]
    let mut value = bytes as f64 / 1000.0;
    let mut unit = 0;
    while value >= 999.95 && unit + 1 < UNITS.len() {
        value /= 1000.0;
        unit += 1;
    }
    if value >= 100.0 {
        format!("{value:.0} {}", UNITS[unit])
    } else {
        format!("{value:.1} {}", UNITS[unit])
    }
}

/// Totals over an entry list.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Totals {
    pub files: u64,
    pub folders: u64,
    pub size: u64,
    pub compressed: u64,
    pub encrypted: u64,
}

#[must_use]
pub fn totals(entries: &[Entry]) -> Totals {
    let root = build(entries);
    let mut totals = Totals {
        folders: root.count_folders(),
        ..Totals::default()
    };
    for entry in entries.iter().filter(|entry| !entry.is_dir) {
        totals.files += 1;
        totals.size = totals.size.saturating_add(entry.size);
        totals.compressed = totals.compressed.saturating_add(entry.compressed_size);
        totals.encrypted += u64::from(entry.encrypted);
    }
    totals
}

fn plural(count: u64, one: &str, many: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { many })
}

/// `14 files, 2 folders, 2.4 MB uncompressed`
#[must_use]
pub fn describe(totals: &Totals) -> String {
    let mut out = plural(totals.files, "file", "files");
    if totals.folders > 0 {
        out.push_str(", ");
        out.push_str(&plural(totals.folders, "folder", "folders"));
    }
    let _ = write!(out, ", {} uncompressed", size(totals.size));
    out
}

/// `archive.zip — 14 files (2.4 MB)`, the line drawn under a previewed message.
#[must_use]
pub fn summary_line(name: &str, totals: &Totals) -> String {
    format!(
        "{} — {} ({})",
        clean(name, MAX_NAME),
        plural(totals.files, "file", "files"),
        size(totals.size)
    )
}

/// Removes control characters and caps the length, so names cannot break the layout.
#[must_use]
pub fn clean(text: &str, max: usize) -> String {
    let mut out: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    if out.chars().count() > max {
        out = out.chars().take(max.saturating_sub(1)).collect();
        out.push('…');
    }
    out
}

/// Splits an archive path into display segments: backslashes count as separators, and empty and
/// `.` segments are dropped.
fn segments(path: &str) -> Vec<String> {
    path.split(['/', '\\'])
        .filter(|part| !part.is_empty() && *part != ".")
        .map(|part| clean(part, MAX_NAME))
        .collect()
}

#[derive(Default)]
struct Folder {
    folders: BTreeMap<SortKey, Folder>,
    files: Vec<(SortKey, u64, bool)>,
}

/// Case-insensitive ordering with the exact name as tie-breaker.
#[derive(PartialEq, Eq, PartialOrd, Ord, Clone)]
struct SortKey(String, String);

impl SortKey {
    fn new(name: &str) -> Self {
        Self(name.to_lowercase(), name.to_owned())
    }
}

impl Folder {
    fn child(&mut self, name: &str) -> &mut Self {
        self.folders.entry(SortKey::new(name)).or_default()
    }

    fn count_folders(&self) -> u64 {
        self.folders
            .values()
            .map(|folder| 1 + folder.count_folders())
            .sum()
    }
}

fn build(entries: &[Entry]) -> Folder {
    let mut root = Folder::default();
    for entry in entries {
        let parts = segments(&entry.path);
        let Some((last, parents)) = parts.split_last() else {
            continue;
        };
        let mut folder = &mut root;
        for part in parents {
            folder = folder.child(part);
        }
        if entry.is_dir {
            folder.child(last);
        } else {
            folder
                .files
                .push((SortKey::new(last), entry.size, entry.encrypted));
        }
    }
    root
}

/// Indented tree of the archive: folders first, then files, each sorted case-insensitively.
/// Stops after `max_lines` lines and says how many were left out.
#[must_use]
pub fn tree(entries: &[Entry], max_lines: usize) -> String {
    let root = build(entries);
    let mut lines = Vec::new();
    let mut omitted = 0_usize;
    walk(&root, "", &mut lines, &mut omitted, max_lines);
    let mut out = lines.join("\n");
    if omitted > 0 {
        let _ = write!(out, "\n… {omitted} more not shown");
    }
    out
}

fn walk(folder: &Folder, indent: &str, lines: &mut Vec<String>, omitted: &mut usize, max: usize) {
    let mut files = folder.files.clone();
    files.sort();
    let total = folder.folders.len() + files.len();
    let mut index = 0;
    let push = |lines: &mut Vec<String>, omitted: &mut usize, line: String| {
        if lines.len() < max {
            lines.push(line);
        } else {
            *omitted += 1;
        }
    };
    for (key, child) in &folder.folders {
        index += 1;
        let last = index == total;
        let branch = if last { "└── " } else { "├── " };
        push(lines, omitted, format!("{indent}{branch}{}/", key.1));
        let deeper = format!("{indent}{}", if last { "    " } else { "│   " });
        walk(child, &deeper, lines, omitted, max);
    }
    for (key, bytes, encrypted) in files {
        index += 1;
        let branch = if index == total {
            "└── "
        } else {
            "├── "
        };
        let lock = if encrypted { " (encrypted)" } else { "" };
        push(
            lines,
            omitted,
            format!("{indent}{branch}{}  {}{lock}", key.1, size(bytes)),
        );
    }
}

/// One `path<TAB>size` line per file, in archive order, for the clipboard.
#[must_use]
pub fn file_list(entries: &[Entry]) -> String {
    let mut out = String::new();
    for entry in entries.iter().filter(|entry| !entry.is_dir) {
        let path = segments(&entry.path).join("/");
        let _ = writeln!(out, "{path}\t{}", entry.size);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(path: &str, size: u64) -> Entry {
        Entry {
            path: path.to_owned(),
            size,
            compressed_size: size / 2,
            method: 8,
            is_dir: false,
            encrypted: false,
        }
    }

    fn dir(path: &str) -> Entry {
        Entry {
            path: path.to_owned(),
            size: 0,
            compressed_size: 0,
            method: 0,
            is_dir: true,
            encrypted: false,
        }
    }

    #[test]
    fn sizes() {
        assert_eq!(size(0), "0 B");
        assert_eq!(size(999), "999 B");
        assert_eq!(size(1000), "1.0 KB");
        assert_eq!(size(1536), "1.5 KB");
        assert_eq!(size(123_456), "123 KB");
        assert_eq!(size(999_999), "1.0 MB");
        assert_eq!(size(2_400_000), "2.4 MB");
        assert_eq!(size(5_000_000_000), "5.0 GB");
        assert_eq!(size(u64::MAX), "18447 PB");
    }

    #[test]
    fn tree_layout() {
        let entries = vec![
            file("b.txt", 10),
            dir("src/"),
            file("src/main.rs", 2048),
            file("src/lib/util.rs", 5),
            file("A.md", 1),
        ];
        let text = tree(&entries, 100);
        assert_eq!(
            text,
            "├── src/\n│   ├── lib/\n│   │   └── util.rs  5 B\n│   └── main.rs  2.0 KB\n├── A.md  1 B\n└── b.txt  10 B"
        );
    }

    #[test]
    fn implicit_folders_are_counted() {
        let entries = vec![file("a/b/c.txt", 3), file("a/d.txt", 4), dir("empty/")];
        let totals = totals(&entries);
        assert_eq!(
            totals,
            Totals {
                files: 2,
                folders: 3,
                size: 7,
                compressed: 2 + 1,
                encrypted: 0
            }
        );
        assert_eq!(describe(&totals), "2 files, 3 folders, 7 B uncompressed");
    }

    #[test]
    fn tree_is_capped() {
        let entries: Vec<_> = (0..50).map(|i| file(&format!("f{i:02}.bin"), 1)).collect();
        let text = tree(&entries, 10);
        assert_eq!(text.lines().count(), 11);
        assert!(text.ends_with("… 40 more not shown"));
    }

    #[test]
    fn names_are_sanitised() {
        let entries = vec![file("./dir\\evil\nname.txt", 1), file("//x//y", 2)];
        let text = tree(&entries, 100);
        assert!(text.contains("evil name.txt"));
        assert_eq!(text.lines().count(), 4);
        assert_eq!(file_list(&entries), "dir/evil name.txt\t1\nx/y\t2\n");
        let long = "x".repeat(500);
        assert_eq!(clean(&long, 10).chars().count(), 10);
    }

    #[test]
    fn summary_text() {
        let totals = Totals {
            files: 1,
            size: 2_400_000,
            ..Totals::default()
        };
        assert_eq!(
            summary_line("archive.zip", &totals),
            "archive.zip — 1 file (2.4 MB)"
        );
    }

    #[test]
    fn encrypted_files_are_marked() {
        let mut secret = file("secret.txt", 1);
        secret.encrypted = true;
        assert_eq!(
            tree(&[secret.clone()], 10),
            "└── secret.txt  1 B (encrypted)"
        );
        assert_eq!(totals(&[secret]).encrypted, 1);
    }
}
