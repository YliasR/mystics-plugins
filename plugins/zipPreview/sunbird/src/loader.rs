// SPDX-License-Identifier: GPL-3.0-or-later
//! Decides which byte ranges to request and turns the replies into a file list. It does no I/O
//! itself: the caller sends each [`Request`] and feeds the [`Reply`] back, so the same logic runs
//! against Sunbird's `http::fetch` in the plugin and against an in-memory server in tests.

use std::fmt;

use crate::zip::{self, Directory, Entry, ZipError};

/// Size caps that keep a preview from turning into a full download.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// Largest body accepted when the server ignores `Range` and sends the whole file.
    pub max_full_body: u64,
    /// Largest Central Directory fetched separately.
    pub max_directory: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_full_body: 4 * 1024 * 1024,
            max_directory: 4 * 1024 * 1024,
        }
    }
}

/// A byte range to ask for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Request {
    /// The last `n` bytes: `Range: bytes=-n`.
    Tail(u64),
    /// Bytes `start..=end`: `Range: bytes=start-end`.
    Span { start: u64, end: u64 },
    /// The whole file, without a `Range` header.
    Whole,
}

impl Request {
    /// The `Range` header value, if any.
    #[must_use]
    pub fn range_header(&self) -> Option<String> {
        match *self {
            Self::Tail(len) => Some(format!("bytes=-{len}")),
            Self::Span { start, end } => Some(format!("bytes={start}-{end}")),
            Self::Whole => None,
        }
    }
}

/// What came back for a [`Request`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    pub status: u16,
    /// The `Content-Range` header, if the server sent one.
    pub content_range: Option<String>,
    pub body: Vec<u8>,
}

impl Reply {
    /// Builds a reply from a status, header list and body, picking `Content-Range` out of the
    /// headers case-insensitively.
    #[must_use]
    pub fn from_parts(status: u16, headers: &[(String, String)], body: Vec<u8>) -> Self {
        let content_range = headers
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("content-range"))
            .map(|(_, value)| value.clone());
        Self {
            status,
            content_range,
            body,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LoadError {
    Zip(ZipError),
    /// The server answered with an unexpected status.
    Status(u16),
    /// The server ignored `Range` and the file is bigger than [`Limits::max_full_body`].
    TooLarge {
        size: u64,
        limit: u64,
    },
    /// The Central Directory is bigger than [`Limits::max_directory`].
    DirectoryTooLarge {
        size: u64,
        limit: u64,
    },
    /// The server answered a range request with a different range.
    BadRange,
    /// A reply arrived after the listing was already complete or failed.
    Finished,
}

impl fmt::Display for LoadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Zip(err) => err.fmt(f),
            Self::Status(status) => write!(f, "Download failed (HTTP {status})"),
            Self::TooLarge { size, limit } => write!(
                f,
                "The server does not support partial downloads and the file ({}) is over the {} limit",
                crate::format::size(*size),
                crate::format::size(*limit)
            ),
            Self::DirectoryTooLarge { size, limit } => write!(
                f,
                "The file list ({}) is over the {} limit",
                crate::format::size(*size),
                crate::format::size(*limit)
            ),
            Self::BadRange => f.write_str("The server returned the wrong part of the file"),
            Self::Finished => f.write_str("The listing is already complete"),
        }
    }
}

impl From<ZipError> for LoadError {
    fn from(err: ZipError) -> Self {
        Self::Zip(err)
    }
}

/// The result of a completed load.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listing {
    pub entries: Vec<Entry>,
    pub zip64: bool,
    /// Total file size, when the server reported it.
    pub archive_size: Option<u64>,
    /// How many HTTP requests the listing took.
    pub requests: u32,
}

/// The next thing the caller should do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Step {
    Fetch(Request),
    Done(Listing),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    /// Waiting for the tail; `retried` once the server refused the suffix range.
    Tail {
        retried: bool,
    },
    /// Waiting for the Central Directory span.
    Directory {
        dir: Directory,
        total: Option<u64>,
    },
    Finished,
}

/// Drives one archive listing. Start with [`Loader::new`], send the request it returns, then call
/// [`Loader::feed`] with each reply until it returns [`Step::Done`] or an error.
#[derive(Debug)]
pub struct Loader {
    limits: Limits,
    state: State,
    requests: u32,
}

impl Loader {
    #[must_use]
    pub fn new(limits: Limits) -> (Self, Request) {
        let loader = Self {
            limits,
            state: State::Tail { retried: false },
            requests: 1,
        };
        (loader, Request::Tail(zip::TAIL_LEN))
    }

    pub fn feed(&mut self, reply: Reply) -> Result<Step, LoadError> {
        let state = std::mem::replace(&mut self.state, State::Finished);
        let step = match state {
            State::Tail { retried } => self.on_tail(reply, retried),
            State::Directory { dir, total } => self.on_directory(reply, dir, total),
            State::Finished => Err(LoadError::Finished),
        };
        if let Ok(Step::Fetch(_)) = step {
            self.requests += 1;
        }
        step
    }

    fn on_tail(&mut self, reply: Reply, retried: bool) -> Result<Step, LoadError> {
        let (offset, total, body) = match reply.status {
            206 => {
                let range = reply
                    .content_range
                    .as_deref()
                    .and_then(ContentRange::parse)
                    .ok_or(LoadError::BadRange)?;
                let total = range.total;
                // The tail has to run to the end of the file for the EOCD search to be valid.
                if total.is_some_and(|total| range.end + 1 != total)
                    || range.end + 1 - range.start != reply.body.len() as u64
                {
                    return Err(LoadError::BadRange);
                }
                (range.start, total, reply.body)
            }
            200 => {
                let size = reply.body.len() as u64;
                if size > self.limits.max_full_body {
                    return Err(LoadError::TooLarge {
                        size,
                        limit: self.limits.max_full_body,
                    });
                }
                (0, Some(size), reply.body)
            }
            // Some servers reject suffix ranges on tiny or empty files; ask for the whole file.
            416 if !retried => {
                self.state = State::Tail { retried: true };
                return Ok(Step::Fetch(Request::Whole));
            }
            status => return Err(LoadError::Status(status)),
        };

        let dir = zip::locate(&body, offset)?;
        if dir.start >= offset && dir.end() <= offset + body.len() as u64 {
            let at = usize::try_from(dir.start - offset).map_err(|_| LoadError::BadRange)?;
            let len = usize::try_from(dir.size).map_err(|_| LoadError::BadRange)?;
            return self.finish(&body[at..at + len], &dir, total);
        }
        if dir.size > self.limits.max_directory {
            return Err(LoadError::DirectoryTooLarge {
                size: dir.size,
                limit: self.limits.max_directory,
            });
        }
        self.state = State::Directory { dir, total };
        Ok(Step::Fetch(Request::Span {
            start: dir.start,
            end: dir.end() - 1,
        }))
    }

    fn on_directory(
        &mut self,
        reply: Reply,
        dir: Directory,
        total: Option<u64>,
    ) -> Result<Step, LoadError> {
        match reply.status {
            206 => {
                let range = reply
                    .content_range
                    .as_deref()
                    .and_then(ContentRange::parse)
                    .ok_or(LoadError::BadRange)?;
                if range.start != dir.start
                    || range.end + 1 != dir.end()
                    || reply.body.len() as u64 != dir.size
                {
                    return Err(LoadError::BadRange);
                }
                self.finish(&reply.body, &dir, total.or(range.total))
            }
            200 => {
                let size = reply.body.len() as u64;
                if size > self.limits.max_full_body {
                    return Err(LoadError::TooLarge {
                        size,
                        limit: self.limits.max_full_body,
                    });
                }
                let at = usize::try_from(dir.start).map_err(|_| LoadError::BadRange)?;
                let len = usize::try_from(dir.size).map_err(|_| LoadError::BadRange)?;
                let cd = reply
                    .body
                    .get(at..at + len)
                    .ok_or(ZipError::Corrupt("central directory is truncated"))?;
                self.finish(cd, &dir, total.or(Some(size)))
            }
            status => Err(LoadError::Status(status)),
        }
    }

    fn finish(
        &mut self,
        cd: &[u8],
        dir: &Directory,
        total: Option<u64>,
    ) -> Result<Step, LoadError> {
        let entries = zip::parse_directory(cd, dir)?;
        Ok(Step::Done(Listing {
            entries,
            zip64: dir.zip64,
            archive_size: total,
            requests: self.requests,
        }))
    }
}

/// A parsed `Content-Range: bytes start-end/total` header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ContentRange {
    pub start: u64,
    pub end: u64,
    /// `None` for `*`.
    pub total: Option<u64>,
}

impl ContentRange {
    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        let rest = value.trim().strip_prefix("bytes")?.trim_start();
        let (span, total) = rest.split_once('/')?;
        let (start, end) = span.trim().split_once('-')?;
        let start = start.trim().parse().ok()?;
        let end = end.trim().parse().ok()?;
        let total = match total.trim() {
            "*" => None,
            total => Some(total.parse().ok()?),
        };
        if end < start || total.is_some_and(|total| end >= total) {
            return None;
        }
        Some(Self { start, end, total })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn range_headers() {
        assert_eq!(
            Request::Tail(65557).range_header().as_deref(),
            Some("bytes=-65557")
        );
        assert_eq!(
            Request::Span { start: 10, end: 19 }
                .range_header()
                .as_deref(),
            Some("bytes=10-19")
        );
        assert_eq!(Request::Whole.range_header(), None);
    }

    #[test]
    fn content_range_parsing() {
        assert_eq!(
            ContentRange::parse("bytes 100-199/1000"),
            Some(ContentRange {
                start: 100,
                end: 199,
                total: Some(1000)
            })
        );
        assert_eq!(
            ContentRange::parse("bytes 0-9/*"),
            Some(ContentRange {
                start: 0,
                end: 9,
                total: None
            })
        );
        assert_eq!(ContentRange::parse("bytes 9-0/100"), None);
        assert_eq!(ContentRange::parse("bytes 0-100/100"), None);
        assert_eq!(ContentRange::parse("bytes */100"), None);
        assert_eq!(ContentRange::parse("items 0-9/10"), None);
    }

    #[test]
    fn content_range_header_lookup_is_case_insensitive() {
        let headers = vec![("CONTENT-RANGE".to_owned(), "bytes 0-1/2".to_owned())];
        let reply = Reply::from_parts(206, &headers, vec![0, 0]);
        assert_eq!(reply.content_range.as_deref(), Some("bytes 0-1/2"));
    }

    #[test]
    fn unexpected_status_is_an_error() {
        let (mut loader, _) = Loader::new(Limits::default());
        let reply = Reply {
            status: 403,
            content_range: None,
            body: Vec::new(),
        };
        assert_eq!(loader.feed(reply), Err(LoadError::Status(403)));
    }

    #[test]
    fn replies_after_failure_are_rejected() {
        let (mut loader, _) = Loader::new(Limits::default());
        let reply = Reply {
            status: 500,
            content_range: None,
            body: Vec::new(),
        };
        assert!(loader.feed(reply.clone()).is_err());
        assert_eq!(loader.feed(reply), Err(LoadError::Finished));
    }
}
