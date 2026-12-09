// SPDX-License-Identifier: GPL-3.0-or-later
//! Dependency-free reader for the metadata at the end of a ZIP archive: the End of Central
//! Directory record (plus its ZIP64 variant) and the Central Directory entries it points to.
//! Nothing is decompressed; only names, sizes and flags are read.

use std::fmt;

/// `PK\x05\x06`
const EOCD_SIG: u32 = 0x0605_4b50;
/// `PK\x06\x07`
const ZIP64_LOCATOR_SIG: u32 = 0x0706_4b50;
/// `PK\x06\x06`
const ZIP64_EOCD_SIG: u32 = 0x0606_4b50;
/// `PK\x01\x02`
const CD_ENTRY_SIG: u32 = 0x0201_4b50;

pub const EOCD_LEN: usize = 22;
const ZIP64_LOCATOR_LEN: usize = 20;
const ZIP64_EOCD_LEN: usize = 56;
const CD_ENTRY_LEN: usize = 46;
const MAX_COMMENT: usize = u16::MAX as usize;

/// The EOCD record is always within this many bytes of the end of the archive.
pub const TAIL_LEN: u64 = (EOCD_LEN + MAX_COMMENT) as u64;

/// General purpose flag bit 0.
const FLAG_ENCRYPTED: u16 = 1 << 0;
/// General purpose flag bit 11: name and comment are UTF-8.
const FLAG_UTF8: u16 = 1 << 11;

const EXTRA_ZIP64: u16 = 0x0001;
const EXTRA_UNICODE_PATH: u16 = 0x7075;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ZipError {
    /// No End of Central Directory record where one must be.
    NotZip,
    /// The archive is split over several disks or files.
    MultiDisk,
    /// Records point outside the data or contradict each other.
    Corrupt(&'static str),
}

impl fmt::Display for ZipError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotZip => f.write_str("Not a ZIP archive"),
            Self::MultiDisk => f.write_str("Split (multi-part) archives are not supported"),
            Self::Corrupt(why) => write!(f, "Damaged archive: {why}"),
        }
    }
}

/// Where the Central Directory lives, in absolute file offsets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Directory {
    /// Absolute offset of the first Central Directory entry.
    pub start: u64,
    /// Length of the Central Directory in bytes.
    pub size: u64,
    /// Number of entries the archive declares.
    pub entries: u64,
    /// Bytes in front of the archive proper (self-extracting stubs and the like).
    pub prefix: u64,
    pub zip64: bool,
}

impl Directory {
    #[must_use]
    pub const fn end(&self) -> u64 {
        self.start + self.size
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    /// Path inside the archive with `/` separators, as stored (after decoding).
    pub path: String,
    pub size: u64,
    pub compressed_size: u64,
    pub method: u16,
    pub is_dir: bool,
    pub encrypted: bool,
}

fn u16_at(buf: &[u8], at: usize) -> Option<u16> {
    let bytes = buf.get(at..at.checked_add(2)?)?;
    Some(u16::from_le_bytes([bytes[0], bytes[1]]))
}

fn u32_at(buf: &[u8], at: usize) -> Option<u32> {
    let bytes = buf.get(at..at.checked_add(4)?)?;
    Some(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn u64_at(buf: &[u8], at: usize) -> Option<u64> {
    let bytes = buf.get(at..at.checked_add(8)?)?;
    let mut out = [0; 8];
    out.copy_from_slice(bytes);
    Some(u64::from_le_bytes(out))
}

/// Finds the EOCD record in `tail`, the last bytes of an archive that starts `offset` bytes
/// into the file, and resolves where the Central Directory is.
///
/// `tail` must end exactly at the end of the file. It should hold at least the last
/// [`TAIL_LEN`] bytes (or the whole file when it is shorter); a record that is not in it is
/// reported as [`ZipError::NotZip`].
pub fn locate(tail: &[u8], offset: u64) -> Result<Directory, ZipError> {
    let eocd = find_eocd(tail).ok_or(ZipError::NotZip)?;
    let disk = u16_at(tail, eocd + 4).ok_or(ZipError::NotZip)?;
    let cd_disk = u16_at(tail, eocd + 6).ok_or(ZipError::NotZip)?;
    let disk_entries = u16_at(tail, eocd + 8).ok_or(ZipError::NotZip)?;
    let entries = u16_at(tail, eocd + 10).ok_or(ZipError::NotZip)?;
    let size = u32_at(tail, eocd + 12).ok_or(ZipError::NotZip)?;
    let start = u32_at(tail, eocd + 16).ok_or(ZipError::NotZip)?;

    let eocd_abs = offset + eocd as u64;
    if let Some(dir) = locate_zip64(tail, offset, eocd)? {
        return Ok(dir);
    }
    if disk != 0 && disk != u16::MAX || cd_disk != 0 && cd_disk != u16::MAX {
        return Err(ZipError::MultiDisk);
    }
    if disk_entries != entries {
        return Err(ZipError::MultiDisk);
    }
    resolve(
        eocd_abs,
        u64::from(start),
        u64::from(size),
        u64::from(entries),
        false,
    )
}

/// The Central Directory ends where the EOCD (or ZIP64 EOCD) record begins. Comparing that with
/// the declared offset tells how many bytes precede the archive proper.
fn resolve(
    record_abs: u64,
    start: u64,
    size: u64,
    entries: u64,
    zip64: bool,
) -> Result<Directory, ZipError> {
    let declared_end = start
        .checked_add(size)
        .ok_or(ZipError::Corrupt("central directory size overflows"))?;
    let prefix = record_abs
        .checked_sub(declared_end)
        .ok_or(ZipError::Corrupt(
            "central directory overlaps its end record",
        ))?;
    // Every entry is at least 46 bytes, which also bounds counts taken from damaged records.
    if entries.saturating_mul(CD_ENTRY_LEN as u64) > size {
        return Err(ZipError::Corrupt(
            "entry count does not fit the central directory",
        ));
    }
    Ok(Directory {
        start: start + prefix,
        size,
        entries,
        prefix,
        zip64,
    })
}

fn find_eocd(tail: &[u8]) -> Option<usize> {
    if tail.len() < EOCD_LEN {
        return None;
    }
    let last = tail.len() - EOCD_LEN;
    let first = last.saturating_sub(MAX_COMMENT);
    let candidates = || {
        (first..=last)
            .rev()
            .filter(|&at| u32_at(tail, at) == Some(EOCD_SIG))
            .map(|at| (at, usize::from(u16_at(tail, at + 20).unwrap_or(0))))
    };
    // Prefer a record whose comment ends exactly at the end of the file; a signature that merely
    // appears inside a comment fails that check. Fall back to the last record that fits, for
    // archives with bytes appended after them.
    candidates()
        .find(|&(at, comment)| at + EOCD_LEN + comment == tail.len())
        .or_else(|| candidates().find(|&(at, comment)| at + EOCD_LEN + comment <= tail.len()))
        .map(|(at, _)| at)
}

fn locate_zip64(tail: &[u8], offset: u64, eocd: usize) -> Result<Option<Directory>, ZipError> {
    let Some(locator) = eocd.checked_sub(ZIP64_LOCATOR_LEN) else {
        return Ok(None);
    };
    if u32_at(tail, locator) != Some(ZIP64_LOCATOR_SIG) {
        return Ok(None);
    }
    let total_disks = u32_at(tail, locator + 16).ok_or(ZipError::NotZip)?;
    if total_disks > 1 {
        return Err(ZipError::MultiDisk);
    }
    let declared = u64_at(tail, locator + 8).ok_or(ZipError::NotZip)?;
    // The record normally sits right before the locator. Its declared offset is relative to the
    // start of the archive, so it is off by the prefix length for prefixed archives.
    let record = [
        declared.checked_sub(offset),
        (locator as u64).checked_sub(ZIP64_EOCD_LEN as u64),
    ]
    .into_iter()
    .flatten()
    .filter_map(|at| usize::try_from(at).ok())
    .find(|&at| u32_at(tail, at) == Some(ZIP64_EOCD_SIG))
    .ok_or(ZipError::Corrupt("ZIP64 end record is missing"))?;
    let disk = u32_at(tail, record + 16).ok_or(ZipError::NotZip)?;
    let cd_disk = u32_at(tail, record + 20).ok_or(ZipError::NotZip)?;
    let disk_entries = u64_at(tail, record + 24).ok_or(ZipError::NotZip)?;
    let entries = u64_at(tail, record + 32).ok_or(ZipError::NotZip)?;
    let size = u64_at(tail, record + 40).ok_or(ZipError::NotZip)?;
    let start = u64_at(tail, record + 48).ok_or(ZipError::NotZip)?;
    if disk != 0 || cd_disk != 0 || disk_entries != entries {
        return Err(ZipError::MultiDisk);
    }
    resolve(offset + record as u64, start, size, entries, true).map(Some)
}

/// Reads every entry of a Central Directory. `cd` holds exactly the bytes `dir` describes.
pub fn parse_directory(cd: &[u8], dir: &Directory) -> Result<Vec<Entry>, ZipError> {
    if cd.len() as u64 != dir.size {
        return Err(ZipError::Corrupt("central directory is truncated"));
    }
    let count = usize::try_from(dir.entries).map_err(|_| ZipError::Corrupt("too many entries"))?;
    let mut entries = Vec::with_capacity(count);
    let mut at = 0;
    while entries.len() < count {
        let (entry, next) = parse_entry(cd, at)?;
        entries.push(entry);
        at = next;
    }
    Ok(entries)
}

fn parse_entry(cd: &[u8], at: usize) -> Result<(Entry, usize), ZipError> {
    const SHORT: ZipError = ZipError::Corrupt("central directory entry is truncated");
    if u32_at(cd, at) != Some(CD_ENTRY_SIG) {
        return Err(ZipError::Corrupt("bad central directory entry signature"));
    }
    let made_by = u16_at(cd, at + 4).ok_or(SHORT)?;
    let flags = u16_at(cd, at + 8).ok_or(SHORT)?;
    let method = u16_at(cd, at + 10).ok_or(SHORT)?;
    let compressed = u32_at(cd, at + 20).ok_or(SHORT)?;
    let size = u32_at(cd, at + 24).ok_or(SHORT)?;
    let name_len = usize::from(u16_at(cd, at + 28).ok_or(SHORT)?);
    let extra_len = usize::from(u16_at(cd, at + 30).ok_or(SHORT)?);
    let comment_len = usize::from(u16_at(cd, at + 32).ok_or(SHORT)?);
    let external = u32_at(cd, at + 38).ok_or(SHORT)?;

    let name_at = at + CD_ENTRY_LEN;
    let extra_at = name_at + name_len;
    let next = extra_at + extra_len + comment_len;
    let raw_name = cd.get(name_at..extra_at).ok_or(SHORT)?;
    let extra = cd.get(extra_at..extra_at + extra_len).ok_or(SHORT)?;
    if next > cd.len() {
        return Err(SHORT);
    }

    let mut size = u64::from(size);
    let mut compressed = u64::from(compressed);
    let mut name = None;
    for (id, data) in extra_fields(extra) {
        match id {
            EXTRA_ZIP64 => {
                // Only the fields saturated in the fixed header are present, in this order.
                let mut fields = data
                    .chunks_exact(8)
                    .map(|chunk| u64_at(chunk, 0).unwrap_or(0));
                if size == u64::from(u32::MAX) {
                    size = fields
                        .next()
                        .ok_or(ZipError::Corrupt("ZIP64 field is truncated"))?;
                }
                if compressed == u64::from(u32::MAX) {
                    compressed = fields
                        .next()
                        .ok_or(ZipError::Corrupt("ZIP64 field is truncated"))?;
                }
            }
            EXTRA_UNICODE_PATH => {
                // Version 1, CRC-32 of the stored name, then the name in UTF-8. A stale CRC means
                // the stored name was edited after the field was written, so it wins.
                if data.len() > 5 && data[0] == 1 && u32_at(data, 1) == Some(crc32(raw_name)) {
                    name = std::str::from_utf8(&data[5..]).ok().map(str::to_owned);
                }
            }
            _ => {}
        }
    }
    let name = name.unwrap_or_else(|| {
        if flags & FLAG_UTF8 != 0 {
            String::from_utf8_lossy(raw_name).into_owned()
        } else {
            decode_cp437(raw_name)
        }
    });

    let host = made_by >> 8;
    let dos_dir = matches!(host, 0 | 11 | 14) && external & 0x10 != 0;
    let unix_dir = host == 3 && (external >> 16) & 0o170_000 == 0o040_000;
    let is_dir = name.ends_with('/') || name.ends_with('\\') || dos_dir || unix_dir;

    let entry = Entry {
        path: name,
        size: if is_dir { 0 } else { size },
        compressed_size: if is_dir { 0 } else { compressed },
        method,
        is_dir,
        encrypted: flags & FLAG_ENCRYPTED != 0,
    };
    Ok((entry, next))
}

fn extra_fields(mut extra: &[u8]) -> impl Iterator<Item = (u16, &[u8])> {
    std::iter::from_fn(move || {
        let id = u16_at(extra, 0)?;
        let len = usize::from(u16_at(extra, 2)?);
        let data = extra.get(4..4 + len)?;
        extra = &extra[4 + len..];
        Some((id, data))
    })
}

/// Names without the UTF-8 flag are IBM code page 437, the original DOS encoding.
fn decode_cp437(bytes: &[u8]) -> String {
    const HIGH: &str = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u{a0}";
    bytes
        .iter()
        .map(|&byte| {
            if byte < 0x80 {
                char::from(byte)
            } else {
                HIGH.chars()
                    .nth(usize::from(byte - 0x80))
                    .unwrap_or('\u{fffd}')
            }
        })
        .collect()
}

/// CRC-32 (IEEE), used only to validate Info-ZIP Unicode Path fields.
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

/// Human name of a compression method, for methods worth naming.
#[must_use]
pub const fn method_name(method: u16) -> &'static str {
    match method {
        0 => "stored",
        8 => "deflate",
        9 => "deflate64",
        12 => "bzip2",
        14 => "lzma",
        93 => "zstd",
        95 => "xz",
        99 => "aes",
        _ => "other",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cp437_maps_high_bytes() {
        assert_eq!(decode_cp437(b"caf\x82"), "café");
        assert_eq!(decode_cp437(&[0x80, 0xff]), "Ç\u{a0}");
    }

    #[test]
    fn cp437_table_is_complete() {
        for byte in 0x80..=0xff_u8 {
            assert_ne!(decode_cp437(&[byte]), "\u{fffd}", "byte {byte:#x}");
        }
    }

    #[test]
    fn crc32_matches_reference() {
        assert_eq!(crc32(b""), 0);
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    }

    #[test]
    fn short_buffers_are_not_zip() {
        assert_eq!(locate(&[], 0), Err(ZipError::NotZip));
        assert_eq!(locate(b"PK\x05\x06", 0), Err(ZipError::NotZip));
    }
}
