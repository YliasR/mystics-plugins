// SPDX-License-Identifier: GPL-3.0-or-later
//! End-to-end tests on real archives. The fixtures were written by CPython's `zipfile`
//! (including its ZIP64 code paths), .NET's `Compress-Archive` and libarchive's `bsdtar`. Each
//! test serves the bytes from an in-memory HTTP server that behaves like a CDN with or without
//! range support, and drives the same loader the plugin uses.

use zip_preview::format;
use zip_preview::loader::{Limits, Listing, LoadError, Loader, Reply, Request, Step};
use zip_preview::zip::{self, Entry, ZipError};

const PYTHON_BASIC: &[u8] = include_bytes!("fixtures/python-basic.zip");
const PYTHON_COMMENT: &[u8] = include_bytes!("fixtures/python-comment.zip");
const PYTHON_EMPTY: &[u8] = include_bytes!("fixtures/python-empty.zip");
const PYTHON_ZIP64: &[u8] = include_bytes!("fixtures/python-zip64.zip");
const BSDTAR: &[u8] = include_bytes!("fixtures/bsdtar.zip");
const DOTNET: &[u8] = include_bytes!("fixtures/dotnet.zip");

/// How the fake server treats `Range` headers.
#[derive(Clone, Copy)]
enum Server {
    /// Honours suffix and explicit ranges with `206 Partial Content`.
    Ranged,
    /// Ignores `Range` and always sends the whole file with `200`.
    IgnoresRange,
    /// Answers suffix ranges with `416`, otherwise like `Ranged`.
    RejectsSuffix,
    /// Answers every request with this status and no body.
    Fails(u16),
    /// Sends ranges that start one byte later than asked.
    Shifted,
}

impl Server {
    fn reply(self, data: &[u8], request: Request) -> Reply {
        let len = data.len() as u64;
        let whole = || Reply {
            status: 200,
            content_range: None,
            body: data.to_vec(),
        };
        let partial = |start: u64, end: u64| Reply {
            status: 206,
            content_range: Some(format!("bytes {start}-{end}/{len}")),
            body: data[start as usize..=end as usize].to_vec(),
        };
        let unsatisfiable = Reply {
            status: 416,
            content_range: Some(format!("bytes */{len}")),
            body: Vec::new(),
        };
        match (self, request) {
            (Self::Fails(status), _) => Reply {
                status,
                content_range: None,
                body: Vec::new(),
            },
            // Like real servers, an empty file has no byte range to send.
            (
                Self::Ranged | Self::RejectsSuffix | Self::Shifted,
                Request::Tail(_) | Request::Span { .. },
            ) if len == 0 => unsatisfiable,
            (Self::Ranged | Self::RejectsSuffix | Self::Shifted, Request::Span { start, .. })
                if start >= len =>
            {
                unsatisfiable
            }
            (Self::IgnoresRange, _) | (_, Request::Whole) => whole(),
            (Self::RejectsSuffix, Request::Tail(_)) => Reply {
                status: 416,
                content_range: None,
                body: Vec::new(),
            },
            (Self::Ranged, Request::Tail(n)) => partial(len.saturating_sub(n), len - 1),
            (Self::Ranged | Self::RejectsSuffix, Request::Span { start, end }) => {
                partial(start, end.min(len - 1))
            }
            (Self::Shifted, Request::Tail(n)) => partial(len.saturating_sub(n), len - 1),
            (Self::Shifted, Request::Span { start, end }) => {
                let reply = partial(start + 1, end);
                Reply {
                    content_range: Some(format!("bytes {}-{end}/{len}", start + 1)),
                    ..reply
                }
            }
        }
    }
}

/// Runs a full listing and returns the result plus every request made.
fn run(data: &[u8], server: Server, limits: Limits) -> (Result<Listing, LoadError>, Vec<Request>) {
    let (mut loader, mut request) = Loader::new(limits);
    let mut requests = vec![request];
    for _ in 0..8 {
        match loader.feed(server.reply(data, request)) {
            Ok(Step::Fetch(next)) => {
                requests.push(next);
                request = next;
            }
            Ok(Step::Done(listing)) => return (Ok(listing), requests),
            Err(err) => return (Err(err), requests),
        }
    }
    panic!("loader did not finish: {requests:?}");
}

fn list(data: &[u8]) -> Listing {
    let (result, _) = run(data, Server::Ranged, Limits::default());
    result.expect("listing")
}

fn summary(entries: &[Entry]) -> Vec<(&str, u64, u64, bool)> {
    entries
        .iter()
        .map(|e| (e.path.as_str(), e.size, e.compressed_size, e.is_dir))
        .collect()
}

/// Entries of the CPython fixtures, as `zipfile.ZipFile.infolist()` reports them.
fn python_entries() -> Vec<(&'static str, u64, u64, bool)> {
    vec![
        ("docs/", 0, 0, true),
        ("docs/readme.md", 600, 15, false),
        ("docs/notes/todo.txt", 10, 10, false),
        ("bin/data.bin", 256, 256, false),
        ("src/main.rs", 600, 40, false),
        ("ünïcödé.txt", 5, 7, false),
        ("empty.txt", 0, 0, false),
    ]
}

/// Offset of the EOCD record, found the simple way, for building variants of a fixture.
fn eocd_of(data: &[u8]) -> usize {
    data.windows(4).rposition(|w| w == b"PK\x05\x06").unwrap()
}

/// Replaces the archive comment.
fn with_comment(data: &[u8], comment: &[u8]) -> Vec<u8> {
    let eocd = eocd_of(data);
    let mut out = data[..eocd + 20].to_vec();
    out.extend_from_slice(&u16::try_from(comment.len()).unwrap().to_le_bytes());
    out.extend_from_slice(comment);
    out
}

fn prefixed(data: &[u8], prefix: usize) -> Vec<u8> {
    let mut out: Vec<u8> = (0..prefix).map(|i| (i % 251) as u8).collect();
    out.extend_from_slice(data);
    out
}

#[test]
fn python_archive_in_one_request() {
    let (result, requests) = run(PYTHON_BASIC, Server::Ranged, Limits::default());
    let listing = result.unwrap();
    assert_eq!(requests, vec![Request::Tail(zip::TAIL_LEN)]);
    assert_eq!(listing.requests, 1);
    assert_eq!(summary(&listing.entries), python_entries());
    assert_eq!(listing.archive_size, Some(PYTHON_BASIC.len() as u64));
    assert!(!listing.zip64);
    assert_eq!(listing.entries[1].method, 8);
    assert_eq!(listing.entries[2].method, 0);
    assert!(listing.entries.iter().all(|entry| !entry.encrypted));
}

#[test]
fn python_zip64_records() {
    let listing = list(PYTHON_ZIP64);
    assert!(listing.zip64);
    assert_eq!(summary(&listing.entries), python_entries());
}

#[test]
fn fake_end_record_in_comment_is_skipped() {
    // CPython's own reader rejects this archive because it takes the last signature it finds.
    let listing = list(PYTHON_COMMENT);
    assert_eq!(summary(&listing.entries), python_entries());
}

#[test]
fn empty_archive() {
    let listing = list(PYTHON_EMPTY);
    assert!(listing.entries.is_empty());
    let totals = format::totals(&listing.entries);
    assert_eq!(format::describe(&totals), "0 files, 0 B uncompressed");
    assert_eq!(format::tree(&listing.entries, 100), "");
    assert_eq!(format::file_list(&listing.entries), "");
}

#[test]
fn bsdtar_unix_archive() {
    let listing = list(BSDTAR);
    assert_eq!(
        summary(&listing.entries),
        vec![
            ("alpha.txt", 300, 12, false),
            ("sub/", 0, 0, true),
            ("sub/b.txt", 1, 3, false),
            ("sub/deeper/", 0, 0, true),
            ("sub/deeper/c.log", 120, 9, false),
        ]
    );
}

#[test]
fn dotnet_archive_with_implicit_folders() {
    let listing = list(DOTNET);
    assert_eq!(
        summary(&listing.entries),
        vec![
            ("sub/b.txt", 1, 3, false),
            ("sub/deeper/c.log", 120, 9, false),
            ("alpha.txt", 300, 14, false)
        ]
    );
    let totals = format::totals(&listing.entries);
    assert_eq!(
        (totals.files, totals.folders, totals.size, totals.compressed),
        (3, 2, 421, 26)
    );
    assert_eq!(
        format::tree(&listing.entries, 100),
        "├── sub/\n│   ├── deeper/\n│   │   └── c.log  120 B\n│   └── b.txt  1 B\n└── alpha.txt  300 B"
    );
}

#[test]
fn python_tree_and_copy_list() {
    let listing = list(PYTHON_BASIC);
    let totals = format::totals(&listing.entries);
    assert_eq!(
        format::describe(&totals),
        "6 files, 4 folders, 1.5 KB uncompressed"
    );
    assert_eq!(
        format::summary_line("archive.zip", &totals),
        "archive.zip — 6 files (1.5 KB)"
    );
    assert_eq!(
        format::tree(&listing.entries, 100),
        [
            "├── bin/",
            "│   └── data.bin  256 B",
            "├── docs/",
            "│   ├── notes/",
            "│   │   └── todo.txt  10 B",
            "│   └── readme.md  600 B",
            "├── src/",
            "│   └── main.rs  600 B",
            "├── empty.txt  0 B",
            "└── ünïcödé.txt  5 B",
        ]
        .join("\n")
    );
    assert_eq!(
        format::file_list(&listing.entries),
        "docs/readme.md\t600\ndocs/notes/todo.txt\t10\nbin/data.bin\t256\nsrc/main.rs\t600\nünïcödé.txt\t5\nempty.txt\t0\n"
    );
}

#[test]
fn directory_outside_the_tail_is_fetched_by_range() {
    // A maximal comment pushes the whole Central Directory out of the first request.
    let data = with_comment(PYTHON_BASIC, &[b'c'; 65_535]);
    let (result, requests) = run(&data, Server::Ranged, Limits::default());
    let listing = result.unwrap();
    assert_eq!(summary(&listing.entries), python_entries());
    let eocd = eocd_of(PYTHON_BASIC) as u64;
    let cd_size = u64::from(u32::from_le_bytes(
        PYTHON_BASIC[eocd as usize + 12..eocd as usize + 16]
            .try_into()
            .unwrap(),
    ));
    assert_eq!(
        requests,
        vec![
            Request::Tail(zip::TAIL_LEN),
            Request::Span {
                start: eocd - cd_size,
                end: eocd - 1
            }
        ]
    );
    assert_eq!(listing.requests, 2);
}

#[test]
fn self_extracting_prefix_is_accounted_for() {
    let data = prefixed(PYTHON_BASIC, 200_000);
    let listing = list(&data);
    assert_eq!(summary(&listing.entries), python_entries());

    let data = prefixed(&with_comment(PYTHON_BASIC, &[b'c'; 65_535]), 200_000);
    let (result, requests) = run(&data, Server::Ranged, Limits::default());
    assert_eq!(summary(&result.unwrap().entries), python_entries());
    let Request::Span { start, .. } = requests[1] else {
        panic!("{requests:?}")
    };
    assert!(start > 200_000);

    let data = prefixed(PYTHON_ZIP64, 70_000);
    let listing = list(&data);
    assert!(listing.zip64);
    assert_eq!(summary(&listing.entries), python_entries());
}

#[test]
fn trailing_bytes_after_the_end_record() {
    let mut data = PYTHON_BASIC.to_vec();
    data.extend_from_slice(b"appended by some uploader");
    assert_eq!(summary(&list(&data).entries), python_entries());
}

#[test]
fn server_without_range_support() {
    let (result, requests) = run(PYTHON_BASIC, Server::IgnoresRange, Limits::default());
    assert_eq!(summary(&result.unwrap().entries), python_entries());
    assert_eq!(requests.len(), 1);

    let data = with_comment(PYTHON_BASIC, &[b'c'; 65_535]);
    let (result, requests) = run(&data, Server::IgnoresRange, Limits::default());
    assert_eq!(summary(&result.unwrap().entries), python_entries());
    assert_eq!(
        requests.len(),
        1,
        "the whole file already holds the directory"
    );
}

#[test]
fn full_download_is_capped() {
    let data = prefixed(PYTHON_BASIC, 5 * 1024 * 1024);
    let (result, _) = run(&data, Server::IgnoresRange, Limits::default());
    assert_eq!(
        result,
        Err(LoadError::TooLarge {
            size: data.len() as u64,
            limit: 4 * 1024 * 1024
        })
    );
    // The same file is fine from a server that honours ranges.
    assert_eq!(summary(&list(&data).entries), python_entries());
}

#[test]
fn rejected_suffix_range_falls_back_to_whole_file() {
    let (result, requests) = run(PYTHON_BASIC, Server::RejectsSuffix, Limits::default());
    assert_eq!(summary(&result.unwrap().entries), python_entries());
    assert_eq!(requests, vec![Request::Tail(zip::TAIL_LEN), Request::Whole]);
}

#[test]
fn directory_size_is_capped() {
    let data = with_comment(PYTHON_BASIC, &[b'c'; 65_535]);
    let limits = Limits {
        max_directory: 64,
        ..Limits::default()
    };
    let (result, requests) = run(&data, Server::Ranged, limits);
    assert!(
        matches!(result, Err(LoadError::DirectoryTooLarge { limit: 64, .. })),
        "{result:?}"
    );
    assert_eq!(requests.len(), 1);
}

#[test]
fn http_errors_and_bad_ranges() {
    assert_eq!(
        run(PYTHON_BASIC, Server::Fails(403), Limits::default()).0,
        Err(LoadError::Status(403))
    );
    assert_eq!(
        run(PYTHON_BASIC, Server::Fails(404), Limits::default()).0,
        Err(LoadError::Status(404))
    );
    let data = with_comment(PYTHON_BASIC, &[b'c'; 65_535]);
    assert_eq!(
        run(&data, Server::Shifted, Limits::default()).0,
        Err(LoadError::BadRange)
    );
    // A 206 without a Content-Range header cannot be placed in the file.
    let (mut loader, _) = Loader::new(Limits::default());
    let reply = Reply {
        status: 206,
        content_range: None,
        body: PYTHON_BASIC.to_vec(),
    };
    assert_eq!(loader.feed(reply), Err(LoadError::BadRange));
    // A 206 that does not reach the end of the file is not a tail.
    let (mut loader, _) = Loader::new(Limits::default());
    let reply = Reply {
        status: 206,
        content_range: Some("bytes 0-9/1052".to_owned()),
        body: PYTHON_BASIC[..10].to_vec(),
    };
    assert_eq!(loader.feed(reply), Err(LoadError::BadRange));
}

#[test]
fn non_zip_data_is_rejected() {
    let png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".repeat(100);
    assert_eq!(
        run(&png, Server::Ranged, Limits::default()).0,
        Err(LoadError::Zip(ZipError::NotZip))
    );
    let text = b"PK but not really a zip file".repeat(5000);
    assert_eq!(
        run(&text, Server::Ranged, Limits::default()).0,
        Err(LoadError::Zip(ZipError::NotZip))
    );
    assert_eq!(
        run(b"", Server::Ranged, Limits::default()).0,
        Err(LoadError::Zip(ZipError::NotZip))
    );
    // Gzip and tar archives are not ZIPs either.
    let gzip = b"\x1f\x8b\x08\0\0\0\0\0\0\x03".repeat(10);
    assert_eq!(
        run(&gzip, Server::Ranged, Limits::default()).0,
        Err(LoadError::Zip(ZipError::NotZip))
    );
    // The end record must be in the last 64 KiB + 22 bytes.
    let mut far = PYTHON_BASIC.to_vec();
    far.extend(std::iter::repeat_n(0_u8, 70_000));
    assert_eq!(
        run(&far, Server::Ranged, Limits::default()).0,
        Err(LoadError::Zip(ZipError::NotZip))
    );
}

#[test]
fn corrupted_archives_are_rejected() {
    let eocd = eocd_of(PYTHON_BASIC);
    let cd_size =
        u32::from_le_bytes(PYTHON_BASIC[eocd + 12..eocd + 16].try_into().unwrap()) as usize;
    let cd_start = eocd - cd_size;

    // Broken entry signature.
    let mut data = PYTHON_BASIC.to_vec();
    data[cd_start] = b'X';
    assert!(matches!(
        run(&data, Server::Ranged, Limits::default()).0,
        Err(LoadError::Zip(ZipError::Corrupt(_)))
    ));

    // More entries declared than the directory can hold.
    let mut data = PYTHON_BASIC.to_vec();
    data[eocd + 8..eocd + 12].copy_from_slice(&[0xff, 0x00, 0xff, 0x00]);
    assert!(matches!(
        run(&data, Server::Ranged, Limits::default()).0,
        Err(LoadError::Zip(ZipError::Corrupt(_)))
    ));

    // A few more entries declared than present: the walk runs into the end record.
    let mut data = PYTHON_BASIC.to_vec();
    data[eocd + 8..eocd + 12].copy_from_slice(&[8, 0, 8, 0]);
    assert!(matches!(
        run(&data, Server::Ranged, Limits::default()).0,
        Err(LoadError::Zip(ZipError::Corrupt(_)))
    ));

    // Directory offset past its own end record.
    let mut data = PYTHON_BASIC.to_vec();
    data[eocd + 16..eocd + 20].copy_from_slice(&u32::MAX.to_le_bytes());
    assert!(matches!(
        run(&data, Server::Ranged, Limits::default()).0,
        Err(LoadError::Zip(ZipError::Corrupt(_)))
    ));

    // Name length running past the directory.
    let mut data = PYTHON_BASIC.to_vec();
    data[cd_start + 28..cd_start + 30].copy_from_slice(&u16::MAX.to_le_bytes());
    assert!(matches!(
        run(&data, Server::Ranged, Limits::default()).0,
        Err(LoadError::Zip(ZipError::Corrupt(_)))
    ));

    // Multi-disk archives.
    let mut data = PYTHON_BASIC.to_vec();
    data[eocd + 4] = 1;
    assert_eq!(
        run(&data, Server::Ranged, Limits::default()).0,
        Err(LoadError::Zip(ZipError::MultiDisk))
    );
}

#[test]
fn damaged_bytes_never_panic() {
    for fixture in [PYTHON_BASIC, PYTHON_ZIP64, BSDTAR, DOTNET, PYTHON_EMPTY] {
        for at in 0..fixture.len() {
            for value in [0x00, 0xff, 0x50] {
                let mut data = fixture.to_vec();
                data[at] = value;
                let _ = run(&data, Server::Ranged, Limits::default());
            }
        }
        for cut in 0..fixture.len() {
            let _ = run(&fixture[cut..], Server::Ranged, Limits::default());
            let _ = run(&fixture[..cut], Server::Ranged, Limits::default());
        }
    }
}

/// A minimal stored-entry ZIP writer for header variants the fixture tools do not produce.
struct Spec {
    name: Vec<u8>,
    data: Vec<u8>,
    flags: u16,
    made_by: u16,
    external: u32,
    extra: Vec<u8>,
}

impl Spec {
    fn new(name: &[u8], data: &[u8]) -> Self {
        Self {
            name: name.to_vec(),
            data: data.to_vec(),
            flags: 0,
            made_by: 20,
            external: 0,
            extra: Vec::new(),
        }
    }
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = u32::MAX;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = if crc & 1 == 0 {
                crc >> 1
            } else {
                (crc >> 1) ^ 0xEDB8_8320
            };
        }
    }
    !crc
}

fn build(specs: &[Spec]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut cd = Vec::new();
    for spec in specs {
        let offset = out.len() as u32;
        let crc = crc32(&spec.data);
        let size = spec.data.len() as u32;
        out.extend_from_slice(b"PK\x03\x04");
        for value in [20_u16, spec.flags, 0, 0, 0] {
            out.extend_from_slice(&value.to_le_bytes());
        }
        for value in [crc, size, size] {
            out.extend_from_slice(&value.to_le_bytes());
        }
        out.extend_from_slice(&(spec.name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&spec.name);
        out.extend_from_slice(&spec.data);

        cd.extend_from_slice(b"PK\x01\x02");
        for value in [spec.made_by, 20, spec.flags, 0, 0, 0] {
            cd.extend_from_slice(&value.to_le_bytes());
        }
        for value in [crc, size, size] {
            cd.extend_from_slice(&value.to_le_bytes());
        }
        for value in [spec.name.len() as u16, spec.extra.len() as u16, 0, 0, 0] {
            cd.extend_from_slice(&value.to_le_bytes());
        }
        cd.extend_from_slice(&spec.external.to_le_bytes());
        cd.extend_from_slice(&offset.to_le_bytes());
        cd.extend_from_slice(&spec.name);
        cd.extend_from_slice(&spec.extra);
    }
    let cd_offset = out.len() as u32;
    out.extend_from_slice(&cd);
    out.extend_from_slice(b"PK\x05\x06");
    for value in [0_u16, 0, specs.len() as u16, specs.len() as u16] {
        out.extend_from_slice(&value.to_le_bytes());
    }
    out.extend_from_slice(&(cd.len() as u32).to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0_u16.to_le_bytes());
    out
}

fn unicode_path(stored: &[u8], name: &str, crc: Option<u32>) -> Vec<u8> {
    let mut data = vec![1];
    data.extend_from_slice(&crc.unwrap_or_else(|| crc32(stored)).to_le_bytes());
    data.extend_from_slice(name.as_bytes());
    let mut extra = 0x7075_u16.to_le_bytes().to_vec();
    extra.extend_from_slice(&(data.len() as u16).to_le_bytes());
    extra.extend_from_slice(&data);
    extra
}

#[test]
fn header_variants() {
    let mut cp437 = Spec::new(b"caf\x82 men\x81.txt", b"1");
    cp437.made_by = 0;
    let mut utf8 = Spec::new("naïve.txt".as_bytes(), b"22");
    utf8.flags = 1 << 11;
    let mut unicode = Spec::new(b"old-name.txt", b"333");
    unicode.extra = unicode_path(b"old-name.txt", "日本語.txt", None);
    let mut stale = Spec::new(b"kept-name.txt", b"4444");
    stale.extra = unicode_path(b"kept-name.txt", "ignored.txt", Some(0xdead_beef));
    let mut encrypted = Spec::new(b"secret.bin", b"55555");
    encrypted.flags = 1;
    let mut dos_dir = Spec::new(b"DOSDIR", b"");
    dos_dir.made_by = 0;
    dos_dir.external = 0x10;
    let mut unix_dir = Spec::new(b"unixdir", b"");
    unix_dir.made_by = 3 << 8;
    unix_dir.external = 0o040_755 << 16;
    let mut unix_file = Spec::new(b"unixfile", b"666666");
    unix_file.made_by = 3 << 8;
    unix_file.external = (0o100_644 << 16) | 0x10;
    let backslash = Spec::new(b"win\\path\\file.txt", b"7");

    let data = build(&[
        cp437, utf8, unicode, stale, encrypted, dos_dir, unix_dir, unix_file, backslash,
    ]);
    let listing = list(&data);
    let names: Vec<_> = listing
        .entries
        .iter()
        .map(|entry| entry.path.as_str())
        .collect();
    assert_eq!(
        names,
        [
            "café menü.txt",
            "naïve.txt",
            "日本語.txt",
            "kept-name.txt",
            "secret.bin",
            "DOSDIR",
            "unixdir",
            "unixfile",
            "win\\path\\file.txt"
        ]
    );
    let dirs: Vec<_> = listing.entries.iter().map(|entry| entry.is_dir).collect();
    assert_eq!(
        dirs,
        [false, false, false, false, false, true, true, false, false]
    );
    assert!(listing.entries[4].encrypted);
    assert_eq!(
        listing
            .entries
            .iter()
            .filter(|entry| entry.encrypted)
            .count(),
        1
    );

    let totals = format::totals(&listing.entries);
    assert_eq!((totals.files, totals.folders, totals.encrypted), (7, 4, 1));
    let tree = format::tree(&listing.entries, 100);
    assert!(
        tree.contains("├── win/\n│   └── path/\n│       └── file.txt  1 B"),
        "{tree}"
    );
    assert!(tree.contains("secret.bin  5 B (encrypted)"), "{tree}");
}

#[test]
fn zip64_extra_fields_override_saturated_sizes() {
    // Sizes are 0xFFFFFFFF in the fixed header and real in the ZIP64 extra field.
    let mut spec = Spec::new(b"huge.iso", b"");
    let mut extra = 0x0001_u16.to_le_bytes().to_vec();
    extra.extend_from_slice(&16_u16.to_le_bytes());
    extra.extend_from_slice(&6_000_000_000_u64.to_le_bytes());
    extra.extend_from_slice(&5_000_000_000_u64.to_le_bytes());
    spec.extra = extra;
    let mut data = build(&[spec]);
    let eocd = eocd_of(&data);
    let cd_size = u32::from_le_bytes(data[eocd + 12..eocd + 16].try_into().unwrap()) as usize;
    let entry = eocd - cd_size;
    data[entry + 20..entry + 28].copy_from_slice(&[0xff; 8]);
    let listing = list(&data);
    assert_eq!(listing.entries[0].size, 6_000_000_000);
    assert_eq!(listing.entries[0].compressed_size, 5_000_000_000);
    assert_eq!(
        format::summary_line("disk.zip", &format::totals(&listing.entries)),
        "disk.zip — 1 file (6.0 GB)"
    );

    // Without a ZIP64 field the saturated value is taken at face value (a 4 GiB - 1 file).
    let mut data = build(&[Spec::new(b"edge.bin", b"")]);
    let eocd = eocd_of(&data);
    let cd_size = u32::from_le_bytes(data[eocd + 12..eocd + 16].try_into().unwrap()) as usize;
    let entry = eocd - cd_size;
    data[entry + 24..entry + 28].copy_from_slice(&[0xff; 4]);
    assert_eq!(list(&data).entries[0].size, u64::from(u32::MAX));
}
