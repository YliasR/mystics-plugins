// ListenAlongFix - Localhost HTTP/SSE relay for Sunbird + Spicetify
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Zero-dependency std-only server bound to 127.0.0.1:32145 (configurable):
//
//   Spicetify side (Origin: https://xpui.app.spotify.com):
//     GET  /state         current Listen Along state as JSON
//     GET  /events        Listen Along updates + `event: command` pushes via SSE
//     POST /release       body = session id; user took over playback in Spotify
//     POST /player        JSON snapshot of local Spotify player state
//     POST /take-command  fallback poll for queued playback command
//
//   Sunbird plugin side (authenticated via X-Bridge-Token, no Origin header):
//     POST /state         JSON Listen Along state update / heartbeat
//     POST /take-release  returns and clears the latest released session id
//     GET  /player        current local Spotify player state (for MusicControls)
//     POST /command       queue a playback command (toggle/play/pause/next/prev/seek)

#![cfg_attr(
    all(target_os = "windows", not(debug_assertions)),
    windows_subsystem = "windows"
)]

use std::collections::hash_map::RandomState;
use std::env;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const DEFAULT_PORT: u16 = 32145;
const ALLOWED_ORIGIN: &str = "https://xpui.app.spotify.com";
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);
const STALE_TIMEOUT: Duration = Duration::from_secs(20);
const PLAYER_STALE_TIMEOUT: Duration = Duration::from_secs(15);
const COMMAND_TTL: Duration = Duration::from_secs(5);
const READ_TIMEOUT: Duration = Duration::from_secs(5);
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_HEADER_BYTES: usize = 8 * 1024;
const MAX_STATE_BODY: usize = 2048;
const MAX_PLAYER_BODY: usize = 4096;
const MAX_COMMAND_BODY: usize = 512;
const MAX_RELEASE_BODY: usize = 256;
const MAX_CONCURRENT_CONNS: usize = 64;
const MAX_SSE_CLIENTS: usize = 16;

#[derive(Clone, Debug, PartialEq, Eq)]
struct ListenAlongState {
    active: bool,
    session_id: Option<String>,
    track_id: Option<String>,
    start_time: Option<i64>,
    host_playing: bool,
    updated_at: i64,
}

impl ListenAlongState {
    fn inactive(now: i64) -> Self {
        Self {
            active: false,
            session_id: None,
            track_id: None,
            start_time: None,
            host_playing: false,
            updated_at: now,
        }
    }

    fn same_meaningful(&self, other: &Self) -> bool {
        self.active == other.active
            && self.session_id == other.session_id
            && self.track_id == other.track_id
            && self.start_time == other.start_time
            && self.host_playing == other.host_playing
    }

    fn to_snapshot_json(&self, now: i64) -> String {
        let mut out = String::with_capacity(200);
        out.push_str("{\"active\":");
        out.push_str(if self.active { "true" } else { "false" });
        out.push_str(",\"sessionId\":");
        write_json_opt_str(&mut out, self.session_id.as_deref());
        out.push_str(",\"trackId\":");
        write_json_opt_str(&mut out, self.track_id.as_deref());
        out.push_str(",\"startTime\":");
        write_json_opt_i64(&mut out, self.start_time);
        out.push_str(",\"hostPlaying\":");
        out.push_str(if self.host_playing { "true" } else { "false" });
        out.push_str(",\"updatedAt\":");
        out.push_str(&self.updated_at.to_string());
        out.push_str(",\"now\":");
        out.push_str(&now.to_string());
        out.push('}');
        out
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct LocalPlayerState {
    playing: bool,
    track_id: Option<String>,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    art: Option<String>,
    duration_ms: i64,
    position_ms: i64,
    updated_at: i64,
}

impl LocalPlayerState {
    fn to_json(&self) -> String {
        let mut out = String::with_capacity(320);
        out.push_str("{\"playing\":");
        out.push_str(if self.playing { "true" } else { "false" });
        out.push_str(",\"trackId\":");
        write_json_opt_str(&mut out, self.track_id.as_deref());
        out.push_str(",\"title\":");
        write_json_opt_str(&mut out, self.title.as_deref());
        out.push_str(",\"artist\":");
        write_json_opt_str(&mut out, self.artist.as_deref());
        out.push_str(",\"album\":");
        write_json_opt_str(&mut out, self.album.as_deref());
        out.push_str(",\"art\":");
        write_json_opt_str(&mut out, self.art.as_deref());
        out.push_str(",\"durationMs\":");
        out.push_str(&self.duration_ms.to_string());
        out.push_str(",\"positionMs\":");
        out.push_str(&self.position_ms.to_string());
        out.push_str(",\"updatedAt\":");
        out.push_str(&self.updated_at.to_string());
        out.push('}');
        out
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct PlayerCommand {
    id: u64,
    command: String,
    position_ms: Option<i64>,
    created_at: Instant,
}

impl PlayerCommand {
    fn to_json(&self) -> String {
        let mut out = String::with_capacity(96);
        out.push_str("{\"id\":");
        out.push_str(&self.id.to_string());
        out.push_str(",\"command\":");
        write_json_opt_str(&mut out, Some(&self.command));
        out.push_str(",\"positionMs\":");
        write_json_opt_i64(&mut out, self.position_ms);
        out.push('}');
        out
    }
}

struct Shared {
    state: ListenAlongState,
    version: u64,
    last_push: Option<Instant>,
    released: Option<String>,
    player: Option<LocalPlayerState>,
    player_last_push: Option<Instant>,
    command_seq: u64,
    last_command: Option<PlayerCommand>,
    pending_command: Option<PlayerCommand>,
}

struct Hub {
    inner: Mutex<Shared>,
    changed: Condvar,
    token: String,
    port: u16,
    active_conns: AtomicUsize,
    sse_clients: AtomicUsize,
}

impl Hub {
    fn new(token: String, port: u16) -> Self {
        Self {
            inner: Mutex::new(Shared {
                state: ListenAlongState::inactive(now_ms()),
                version: 0,
                last_push: None,
                released: None,
                player: None,
                player_last_push: None,
                command_seq: 0,
                last_command: None,
                pending_command: None,
            }),
            changed: Condvar::new(),
            token,
            port,
            active_conns: AtomicUsize::new(0),
            sse_clients: AtomicUsize::new(0),
        }
    }

    fn snapshot(&self) -> (u64, u64, String) {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        (
            guard.version,
            guard.command_seq,
            guard.state.to_snapshot_json(now_ms()),
        )
    }

    fn update_state(&self, next: ListenAlongState) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.last_push = if next.active {
            Some(Instant::now())
        } else {
            None
        };
        if !guard.state.same_meaningful(&next) {
            guard.state = next;
            guard.version = guard.version.wrapping_add(1);
            self.changed.notify_all();
        } else {
            guard.state.updated_at = next.updated_at;
        }
    }

    fn update_player(&self, next: Option<LocalPlayerState>) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.player = next;
        guard.player_last_push = guard.player.as_ref().map(|_| Instant::now());
    }

    fn player_snapshot_json(&self) -> String {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut out = String::with_capacity(384);
        out.push_str("{\"player\":");
        match &guard.player {
            Some(p) => out.push_str(&p.to_json()),
            None => out.push_str("null"),
        }
        out.push_str(",\"now\":");
        out.push_str(&now_ms().to_string());
        out.push('}');
        out
    }

    fn enqueue_command(&self, command: String, position_ms: Option<i64>) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.command_seq = guard.command_seq.wrapping_add(1);
        let cmd = PlayerCommand {
            id: guard.command_seq,
            command,
            position_ms,
            created_at: Instant::now(),
        };
        guard.last_command = Some(cmd.clone());
        guard.pending_command = Some(cmd);
        self.changed.notify_all();
    }

    fn take_pending_command(&self) -> Option<PlayerCommand> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let cmd = guard.pending_command.take()?;
        if cmd.created_at.elapsed() <= COMMAND_TTL {
            Some(cmd)
        } else {
            None
        }
    }

    fn expire_if_stale(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.state.active
            && guard
                .last_push
                .is_some_and(|t| t.elapsed() >= STALE_TIMEOUT)
        {
            guard.state = ListenAlongState::inactive(now_ms());
            guard.last_push = None;
            guard.version = guard.version.wrapping_add(1);
            self.changed.notify_all();
        }
        if guard.player.is_some()
            && guard
                .player_last_push
                .is_some_and(|t| t.elapsed() >= PLAYER_STALE_TIMEOUT)
        {
            guard.player = None;
            guard.player_last_push = None;
        }
        if guard
            .pending_command
            .as_ref()
            .is_some_and(|c| c.created_at.elapsed() > COMMAND_TTL)
        {
            guard.pending_command = None;
        }
    }

    fn set_released(&self, session_id: String) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.released = Some(session_id);
    }

    fn take_released(&self) -> Option<String> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.released.take()
    }

    fn host_allowed(&self, host: Option<&str>) -> bool {
        let Some(host) = host else { return false };
        let h = host.trim();
        h == format!("127.0.0.1:{}", self.port)
            || h == format!("localhost:{}", self.port)
            || h == format!("[::1]:{}", self.port)
    }

    fn token_matches(&self, candidate: Option<&str>) -> bool {
        let Some(candidate) = candidate else {
            return false;
        };
        constant_time_eq(self.token.as_bytes(), candidate.trim().as_bytes())
    }
}

struct ConnGuard<'a>(&'a AtomicUsize);
impl Drop for ConnGuard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff = a.len() ^ b.len();
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= usize::from(x ^ y);
    }
    diff == 0
}

fn generate_token() -> String {
    // Each RandomState seeds SipHash from OS entropy (BCryptGenRandom / getrandom).
    let mut out = String::with_capacity(64);
    for i in 0u64..4 {
        let rs = RandomState::new();
        let mut h = rs.build_hasher();
        h.write_u64(i);
        h.write_i64(now_ms());
        let val = h.finish();
        out.push_str(&format!("{val:016x}"));
    }
    out
}

fn token_file_path() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(base) = env::var("LOCALAPPDATA") {
            return PathBuf::from(base).join("ListenAlongRelay").join("token.txt");
        }
    }
    if let Ok(xdg) = env::var("XDG_CONFIG_HOME") {
        return PathBuf::from(xdg)
            .join("listen-along-relay")
            .join("token.txt");
    }
    if let Ok(home) = env::var("HOME").or_else(|_| env::var("USERPROFILE")) {
        return PathBuf::from(home)
            .join(".config")
            .join("listen-along-relay")
            .join("token.txt");
    }
    PathBuf::from("listen-along-token.txt")
}

fn load_or_create_token(cli_token: Option<String>) -> io::Result<(String, Option<PathBuf>)> {
    if let Some(tok) = cli_token {
        let trimmed = tok.trim().to_owned();
        if !trimmed.is_empty() {
            return Ok((trimmed, None));
        }
    }
    if let Ok(tok) = env::var("LISTEN_ALONG_TOKEN") {
        let trimmed = tok.trim().to_owned();
        if !trimmed.is_empty() {
            return Ok((trimmed, None));
        }
    }
    let path = token_file_path();
    if let Ok(existing) = fs::read_to_string(&path) {
        let trimmed = existing.trim().to_owned();
        if !trimmed.is_empty() {
            return Ok((trimmed, Some(path)));
        }
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tok = generate_token();
    write_token_file(&path, &tok)?;
    Ok((tok, Some(path)))
}

fn write_token_file(path: &PathBuf, token: &str) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)?;
        f.write_all(token.as_bytes())?;
        f.write_all(b"\n")?;
        return Ok(());
    }
    #[cfg(not(unix))]
    {
        fs::write(path, format!("{token}\n"))
    }
}

struct ParsedArgs {
    port: u16,
    token: Option<String>,
    print_token: bool,
}

fn parse_args() -> ParsedArgs {
    let mut port = env::var("LISTEN_ALONG_PORT")
        .ok()
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(DEFAULT_PORT);
    let mut token = None;
    let mut print_token = false;

    let mut iter = env::args().skip(1);
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--port" => {
                if let Some(v) = iter.next().and_then(|s| s.parse::<u16>().ok()) {
                    port = v;
                }
            }
            "--token" => {
                token = iter.next();
            }
            "--print-token" => {
                print_token = true;
            }
            _ => {}
        }
    }
    ParsedArgs {
        port,
        token,
        print_token,
    }
}

fn main() {
    let args = parse_args();
    let (token, path) = match load_or_create_token(args.token) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("[ListenAlongRelay] failed to initialize token: {e}");
            std::process::exit(1);
        }
    };

    if args.print_token {
        println!("{token}");
        return;
    }

    let addr = format!("127.0.0.1:{}", args.port);
    let listener = match TcpListener::bind(&addr) {
        Ok(l) => l,
        Err(e) if e.kind() == io::ErrorKind::AddrInUse => {
            eprintln!("[ListenAlongRelay] {addr} already in use, exiting");
            return;
        }
        Err(e) => {
            eprintln!("[ListenAlongRelay] failed to bind {addr}: {e}");
            std::process::exit(1);
        }
    };

    if let Some(p) = &path {
        eprintln!(
            "[ListenAlongRelay] listening on http://{addr} (token file: {})",
            p.display()
        );
    } else {
        eprintln!("[ListenAlongRelay] listening on http://{addr}");
    }

    let hub = Arc::new(Hub::new(token, args.port));

    // Watchdog resets stale Listen Along & local player state on client exit/crash.
    {
        let hub = Arc::clone(&hub);
        thread::spawn(move || loop {
            thread::sleep(Duration::from_secs(2));
            hub.expire_if_stale();
        });
    }

    for incoming in listener.incoming() {
        let Ok(stream) = incoming else { continue };
        let prev = hub.active_conns.fetch_add(1, Ordering::AcqRel);
        if prev >= MAX_CONCURRENT_CONNS {
            hub.active_conns.fetch_sub(1, Ordering::AcqRel);
            let _ = stream.shutdown(Shutdown::Both);
            continue;
        }
        let hub = Arc::clone(&hub);
        thread::spawn(move || {
            let _guard = ConnGuard(&hub.active_conns);
            handle_connection(stream, &hub);
        });
    }
}

struct HttpRequest {
    method: String,
    path: String,
    host: Option<String>,
    origin: Option<String>,
    bridge_token: Option<String>,
    content_length: Option<usize>,
    chunked: bool,
}

fn read_request_head(reader: &mut BufReader<TcpStream>) -> io::Result<Option<HttpRequest>> {
    let mut line = String::new();
    let n = reader.read_line(&mut line)?;
    if n == 0 {
        return Ok(None);
    }
    let mut total = n;
    if total > MAX_HEADER_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "request line too large",
        ));
    }

    let mut parts = line.trim_end_matches(['\r', '\n']).split_whitespace();
    let Some(raw_method) = parts.next() else {
        return Ok(None);
    };
    let Some(raw_target) = parts.next() else {
        return Ok(None);
    };
    let method = raw_method.to_ascii_uppercase();
    let path = raw_target.split('?').next().unwrap_or(raw_target).to_owned();

    let mut host = None;
    let mut origin = None;
    let mut bridge_token = None;
    let mut content_length = None;
    let mut chunked = false;

    loop {
        line.clear();
        let bytes = reader.read_line(&mut line)?;
        if bytes == 0 {
            break;
        }
        total += bytes;
        if total > MAX_HEADER_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "headers too large",
            ));
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((name, value)) = trimmed.split_once(':') {
            let val = value.trim();
            if name.eq_ignore_ascii_case("host") {
                host = Some(val.to_owned());
            } else if name.eq_ignore_ascii_case("origin") {
                origin = Some(val.to_owned());
            } else if name.eq_ignore_ascii_case("x-bridge-token") {
                bridge_token = Some(val.to_owned());
            } else if name.eq_ignore_ascii_case("content-length") {
                content_length = Some(val.parse::<usize>().unwrap_or(usize::MAX));
            } else if name.eq_ignore_ascii_case("transfer-encoding")
                && val.to_ascii_lowercase().contains("chunked")
            {
                chunked = true;
            }
        }
    }

    Ok(Some(HttpRequest {
        method,
        path,
        host,
        origin,
        bridge_token,
        content_length,
        chunked,
    }))
}

fn read_body(reader: &mut BufReader<TcpStream>, req: &HttpRequest, max: usize) -> Result<Vec<u8>, u16> {
    if req.chunked {
        let mut out = Vec::new();
        let mut size_line = String::new();
        loop {
            size_line.clear();
            let n = reader.read_line(&mut size_line).map_err(|_| 400u16)?;
            if n == 0 || n > 64 {
                return Err(400);
            }
            let hex = size_line
                .trim_end_matches(['\r', '\n'])
                .split(';')
                .next()
                .unwrap_or("")
                .trim();
            let chunk_len = usize::from_str_radix(hex, 16).map_err(|_| 400u16)?;
            if chunk_len == 0 {
                loop {
                    size_line.clear();
                    let t = reader.read_line(&mut size_line).map_err(|_| 400u16)?;
                    if t == 0 || size_line.trim_end_matches(['\r', '\n']).is_empty() {
                        break;
                    }
                }
                return Ok(out);
            }
            if out.len().saturating_add(chunk_len) > max {
                return Err(413);
            }
            let start = out.len();
            out.resize(start + chunk_len, 0);
            reader.read_exact(&mut out[start..]).map_err(|_| 400u16)?;
            let mut crlf = [0u8; 2];
            reader.read_exact(&mut crlf).map_err(|_| 400u16)?;
        }
    }
    let len = req.content_length.unwrap_or(0);
    if len > max {
        return Err(413);
    }
    let mut buf = vec![0u8; len];
    reader.read_exact(&mut buf).map_err(|_| 400u16)?;
    Ok(buf)
}

fn cors_headers(origin: Option<&str>) -> &'static str {
    if origin == Some(ALLOWED_ORIGIN) {
        "Access-Control-Allow-Origin: https://xpui.app.spotify.com\r\n\
         Access-Control-Allow-Private-Network: true\r\n\
         Vary: Origin\r\n"
    } else {
        ""
    }
}

fn send_simple(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    cors: &str,
    extra_headers: &str,
    body: &[u8],
) {
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\n\
         {cors}{extra_headers}\
         Content-Length: {}\r\n\
         Connection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes());
    if !body.is_empty() {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
}

fn handle_connection(stream: TcpStream, hub: &Hub) {
    let _ = stream.set_read_timeout(Some(READ_TIMEOUT));
    let _ = stream.set_write_timeout(Some(WRITE_TIMEOUT));

    let Ok(mut writer) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(stream);

    let req = match read_request_head(&mut reader) {
        Ok(Some(r)) => r,
        Ok(None) => return,
        Err(_) => {
            send_simple(&mut writer, 400, "Bad Request", "", "", b"");
            return;
        }
    };

    if !hub.host_allowed(req.host.as_deref()) {
        send_simple(&mut writer, 403, "Forbidden", "", "", b"");
        return;
    }

    let cors = cors_headers(req.origin.as_deref());

    if req.method == "OPTIONS" {
        send_simple(
            &mut writer,
            204,
            "No Content",
            cors,
            "Access-Control-Allow-Methods: GET, POST\r\n\
             Access-Control-Allow-Headers: Content-Type\r\n",
            b"",
        );
        return;
    }

    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/state") => {
            if let Some(origin) = req.origin.as_deref()
                && origin != ALLOWED_ORIGIN
            {
                send_simple(&mut writer, 403, "Forbidden", "", "", b"");
                return;
            }
            let (_, _, body) = hub.snapshot();
            send_simple(
                &mut writer,
                200,
                "OK",
                cors,
                "Content-Type: application/json\r\nCache-Control: no-store\r\n",
                body.as_bytes(),
            );
        }

        ("GET", "/events") => {
            if let Some(origin) = req.origin.as_deref()
                && origin != ALLOWED_ORIGIN
            {
                send_simple(&mut writer, 403, "Forbidden", "", "", b"");
                return;
            }
            serve_sse(writer, hub, cors);
        }

        ("POST", "/release") => {
            if req.origin.as_deref() != Some(ALLOWED_ORIGIN) {
                send_simple(&mut writer, 403, "Forbidden", "", "", b"");
                return;
            }
            let body = match read_body(&mut reader, &req, MAX_RELEASE_BODY) {
                Ok(b) => b,
                Err(code) => {
                    send_simple(&mut writer, code, "Error", cors, "", b"");
                    return;
                }
            };
            let trimmed = String::from_utf8_lossy(&body).trim().to_owned();
            if !trimmed.is_empty() {
                hub.set_released(trimmed);
            }
            send_simple(&mut writer, 204, "No Content", cors, "", b"");
        }

        ("POST", "/player") => {
            if req.origin.as_deref() != Some(ALLOWED_ORIGIN) {
                send_simple(&mut writer, 403, "Forbidden", "", "", b"");
                return;
            }
            let body = match read_body(&mut reader, &req, MAX_PLAYER_BODY) {
                Ok(b) => b,
                Err(code) => {
                    send_simple(&mut writer, code, "Error", cors, "", b"");
                    return;
                }
            };
            let Ok(text) = std::str::from_utf8(&body) else {
                send_simple(&mut writer, 400, "Bad Request", cors, "", b"");
                return;
            };
            let Some(next) = parse_player_json(text) else {
                send_simple(&mut writer, 400, "Bad Request", cors, "", b"");
                return;
            };
            hub.update_player(next);
            send_simple(&mut writer, 204, "No Content", cors, "", b"");
        }

        ("POST", "/take-command") => {
            if req.origin.as_deref() != Some(ALLOWED_ORIGIN) {
                send_simple(&mut writer, 403, "Forbidden", "", "", b"");
                return;
            }
            let _ = read_body(&mut reader, &req, 64);
            let body = match hub.take_pending_command() {
                Some(cmd) => cmd.to_json(),
                None => "{\"command\":null,\"positionMs\":null}".to_owned(),
            };
            send_simple(
                &mut writer,
                200,
                "OK",
                cors,
                "Content-Type: application/json\r\nCache-Control: no-store\r\n",
                body.as_bytes(),
            );
        }

        ("GET", "/player") => {
            if req.origin.is_some() || !hub.token_matches(req.bridge_token.as_deref()) {
                send_simple(&mut writer, 403, "Forbidden", "", "", b"");
                return;
            }
            let body = hub.player_snapshot_json();
            send_simple(
                &mut writer,
                200,
                "OK",
                "",
                "Content-Type: application/json\r\nCache-Control: no-store\r\n",
                body.as_bytes(),
            );
        }

        ("POST", "/command") => {
            if req.origin.is_some() || !hub.token_matches(req.bridge_token.as_deref()) {
                send_simple(&mut writer, 403, "Forbidden", "", "", b"");
                return;
            }
            let body = match read_body(&mut reader, &req, MAX_COMMAND_BODY) {
                Ok(b) => b,
                Err(code) => {
                    send_simple(&mut writer, code, "Error", "", "", b"");
                    return;
                }
            };
            let Ok(text) = std::str::from_utf8(&body) else {
                send_simple(&mut writer, 400, "Bad Request", "", "", b"");
                return;
            };
            let Some((cmd, pos)) = parse_command_json(text) else {
                send_simple(&mut writer, 400, "Bad Request", "", "", b"");
                return;
            };
            hub.enqueue_command(cmd, pos);
            send_simple(&mut writer, 204, "No Content", "", "", b"");
        }

        ("POST", "/state") => {
            if req.origin.is_some() || !hub.token_matches(req.bridge_token.as_deref()) {
                send_simple(&mut writer, 403, "Forbidden", "", "", b"");
                return;
            }
            let body = match read_body(&mut reader, &req, MAX_STATE_BODY) {
                Ok(b) => b,
                Err(code) => {
                    send_simple(&mut writer, code, "Error", "", "", b"");
                    return;
                }
            };
            let Ok(text) = std::str::from_utf8(&body) else {
                send_simple(&mut writer, 400, "Bad Request", "", "", b"");
                return;
            };
            let Some(next) = parse_state_json(text) else {
                send_simple(&mut writer, 400, "Bad Request", "", "", b"");
                return;
            };
            hub.update_state(next);
            send_simple(&mut writer, 204, "No Content", "", "", b"");
        }

        ("POST", "/take-release") => {
            if req.origin.is_some() || !hub.token_matches(req.bridge_token.as_deref()) {
                send_simple(&mut writer, 403, "Forbidden", "", "", b"");
                return;
            }
            let _ = read_body(&mut reader, &req, 64);
            let released = hub.take_released();
            let mut body = String::from("{\"released\":");
            write_json_opt_str(&mut body, released.as_deref());
            body.push('}');
            send_simple(
                &mut writer,
                200,
                "OK",
                "",
                "Content-Type: application/json\r\nCache-Control: no-store\r\n",
                body.as_bytes(),
            );
        }

        _ => {
            send_simple(&mut writer, 404, "Not Found", cors, "", b"");
        }
    }
}

fn serve_sse(mut stream: TcpStream, hub: &Hub, cors: &str) {
    let prev = hub.sse_clients.fetch_add(1, Ordering::AcqRel);
    if prev >= MAX_SSE_CLIENTS {
        hub.sse_clients.fetch_sub(1, Ordering::AcqRel);
        send_simple(&mut stream, 503, "Service Unavailable", cors, "", b"");
        return;
    }
    let _guard = ConnGuard(&hub.sse_clients);

    let (mut seen_version, mut seen_command, initial) = hub.snapshot();
    let head = format!(
        "HTTP/1.1 200 OK\r\n\
         {cors}\
         Content-Type: text/event-stream\r\n\
         Cache-Control: no-store\r\n\
         Connection: keep-alive\r\n\r\n\
         retry: 2000\n\
         data: {initial}\n\n"
    );
    if stream.write_all(head.as_bytes()).is_err() || stream.flush().is_err() {
        return;
    }

    loop {
        let mut guard = hub.inner.lock().unwrap_or_else(|e| e.into_inner());
        let (next_guard, wait_res) = hub
            .changed
            .wait_timeout_while(guard, HEARTBEAT_INTERVAL, |s| {
                s.version == seen_version && s.command_seq == seen_command
            })
            .unwrap_or_else(|e| e.into_inner());
        guard = next_guard;

        let mut frames = String::new();
        if guard.version != seen_version {
            seen_version = guard.version;
            frames.push_str(&format!(
                "data: {}\n\n",
                guard.state.to_snapshot_json(now_ms())
            ));
        }
        if guard.command_seq != seen_command {
            seen_command = guard.command_seq;
            if let Some(cmd) = &guard.last_command {
                frames.push_str(&format!("event: command\ndata: {}\n\n", cmd.to_json()));
                // Clear fallback pending copy once delivered via live SSE.
                if guard
                    .pending_command
                    .as_ref()
                    .is_some_and(|p| p.id == cmd.id)
                {
                    guard.pending_command = None;
                }
            }
        }
        if frames.is_empty() && wait_res.timed_out() {
            frames.push_str(": ping\n\n");
        }
        drop(guard);

        if frames.is_empty() {
            continue;
        }
        if stream.write_all(frames.as_bytes()).is_err() || stream.flush().is_err() {
            break;
        }
    }
}

// --- Minimal zero-dependency JSON helpers ---

fn write_json_opt_i64(out: &mut String, val: Option<i64>) {
    match val {
        Some(v) => out.push_str(&v.to_string()),
        None => out.push_str("null"),
    }
}

fn write_json_opt_str(out: &mut String, val: Option<&str>) {
    match val {
        None => out.push_str("null"),
        Some(s) => {
            out.push('"');
            for ch in s.chars() {
                match ch {
                    '"' => out.push_str("\\\""),
                    '\\' => out.push_str("\\\\"),
                    '\n' => out.push_str("\\n"),
                    '\r' => out.push_str("\\r"),
                    '\t' => out.push_str("\\t"),
                    c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
                    c => out.push(c),
                }
            }
            out.push('"');
        }
    }
}

enum JsonVal {
    Null,
    Bool(bool),
    Int(i64),
    Str(String),
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
    fn new(s: &'a str) -> Self {
        Self {
            bytes: s.as_bytes(),
            pos: 0,
        }
    }

    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len()
            && matches!(self.bytes[self.pos], b' ' | b'\t' | b'\r' | b'\n')
        {
            self.pos += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn expect(&mut self, b: u8) -> bool {
        self.skip_ws();
        if self.peek() == Some(b) {
            self.pos += 1;
            true
        } else {
            false
        }
    }

    fn parse_str(&mut self) -> Option<String> {
        self.skip_ws();
        if self.peek() != Some(b'"') {
            return None;
        }
        self.pos += 1;
        let mut out = String::new();
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            self.pos += 1;
            match b {
                b'"' => return Some(out),
                b'\\' => {
                    let esc = *self.bytes.get(self.pos)?;
                    self.pos += 1;
                    match esc {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'b' => out.push('\u{0008}'),
                        b'f' => out.push('\u{000C}'),
                        b'u' => {
                            let hex = std::str::from_utf8(self.bytes.get(self.pos..self.pos + 4)?)
                                .ok()?;
                            let code = u32::from_str_radix(hex, 16).ok()?;
                            self.pos += 4;
                            if (0xD800..=0xDBFF).contains(&code)
                                && self.bytes.get(self.pos..self.pos + 2) == Some(b"\\u")
                            {
                                let low_hex = std::str::from_utf8(
                                    self.bytes.get(self.pos + 2..self.pos + 6)?,
                                )
                                .ok()?;
                                let low = u32::from_str_radix(low_hex, 16).ok()?;
                                if (0xDC00..=0xDFFF).contains(&low) {
                                    let combined =
                                        0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00);
                                    out.push(char::from_u32(combined)?);
                                    self.pos += 6;
                                    continue;
                                }
                            }
                            out.push(char::from_u32(code)?);
                        }
                        _ => return None,
                    }
                }
                c if c < 0x20 => return None,
                _ => {
                    let start = self.pos - 1;
                    let rest = std::str::from_utf8(&self.bytes[start..]).ok()?;
                    let ch = rest.chars().next()?;
                    out.push(ch);
                    self.pos = start + ch.len_utf8();
                }
            }
        }
        None
    }

    fn parse_val(&mut self) -> Option<JsonVal> {
        self.skip_ws();
        match self.peek()? {
            b'"' => self.parse_str().map(JsonVal::Str),
            b't' if self.bytes.get(self.pos..self.pos + 4) == Some(b"true") => {
                self.pos += 4;
                Some(JsonVal::Bool(true))
            }
            b'f' if self.bytes.get(self.pos..self.pos + 5) == Some(b"false") => {
                self.pos += 5;
                Some(JsonVal::Bool(false))
            }
            b'n' if self.bytes.get(self.pos..self.pos + 4) == Some(b"null") => {
                self.pos += 4;
                Some(JsonVal::Null)
            }
            b'-' | b'0'..=b'9' => {
                let start = self.pos;
                if self.bytes[self.pos] == b'-' {
                    self.pos += 1;
                }
                while self.pos < self.bytes.len()
                    && matches!(
                        self.bytes[self.pos],
                        b'0'..=b'9' | b'.' | b'e' | b'E' | b'+' | b'-'
                    )
                {
                    self.pos += 1;
                }
                let raw = std::str::from_utf8(&self.bytes[start..self.pos]).ok()?;
                if let Ok(i) = raw.parse::<i64>() {
                    Some(JsonVal::Int(i))
                } else {
                    raw.parse::<f64>().ok().map(|f| JsonVal::Int(f as i64))
                }
            }
            _ => None,
        }
    }

    fn parse_flat_object(&mut self) -> Option<Vec<(String, JsonVal)>> {
        if !self.expect(b'{') {
            return None;
        }
        let mut fields = Vec::new();
        self.skip_ws();
        if self.peek() != Some(b'}') {
            loop {
                let key = self.parse_str()?;
                if !self.expect(b':') {
                    return None;
                }
                let val = self.parse_val()?;
                fields.push((key, val));
                self.skip_ws();
                match self.peek() {
                    Some(b',') => self.pos += 1,
                    Some(b'}') => break,
                    _ => return None,
                }
            }
        }
        if !self.expect(b'}') {
            return None;
        }
        self.skip_ws();
        if self.pos != self.bytes.len() {
            return None;
        }
        Some(fields)
    }
}

fn parse_state_json(input: &str) -> Option<ListenAlongState> {
    let mut p = JsonParser::new(input);
    let fields = p.parse_flat_object()?;

    let mut active = None;
    let mut session_id = None;
    let mut track_id = None;
    let mut start_time = None;
    let mut host_playing = Some(false);
    let mut updated_at = None;

    for (key, val) in fields {
        match key.as_str() {
            "active" => match val {
                JsonVal::Bool(b) => active = Some(b),
                _ => return None,
            },
            "sessionId" => match val {
                JsonVal::Null => session_id = None,
                JsonVal::Str(s) if s.len() <= 128 => session_id = Some(s),
                _ => return None,
            },
            "trackId" => match val {
                JsonVal::Null => track_id = None,
                JsonVal::Str(s) if s.len() <= 64 => track_id = Some(s),
                _ => return None,
            },
            "startTime" => match val {
                JsonVal::Null => start_time = None,
                JsonVal::Int(n) => start_time = Some(n),
                _ => return None,
            },
            "hostPlaying" => match val {
                JsonVal::Bool(b) => host_playing = Some(b),
                _ => return None,
            },
            "updatedAt" => match val {
                JsonVal::Int(n) => updated_at = Some(n),
                JsonVal::Null => updated_at = None,
                _ => return None,
            },
            _ => {}
        }
    }

    let active = active?;
    let now = now_ms();
    if !active {
        return Some(ListenAlongState::inactive(updated_at.unwrap_or(now)));
    }
    Some(ListenAlongState {
        active: true,
        session_id,
        track_id,
        start_time,
        host_playing: host_playing.unwrap_or(false),
        updated_at: updated_at.unwrap_or(now),
    })
}

fn parse_player_json(input: &str) -> Option<Option<LocalPlayerState>> {
    let mut p = JsonParser::new(input);
    p.skip_ws();
    if p.bytes.get(p.pos..p.pos + 4) == Some(b"null") {
        p.pos += 4;
        p.skip_ws();
        return (p.pos == p.bytes.len()).then_some(None);
    }
    let fields = p.parse_flat_object()?;

    let mut playing = false;
    let mut track_id = None;
    let mut title = None;
    let mut artist = None;
    let mut album = None;
    let mut art = None;
    let mut duration_ms = 0i64;
    let mut position_ms = 0i64;
    let mut updated_at = None;

    for (key, val) in fields {
        match key.as_str() {
            "playing" => match val {
                JsonVal::Bool(b) => playing = b,
                _ => return None,
            },
            "trackId" => match val {
                JsonVal::Null => track_id = None,
                JsonVal::Str(s) if s.len() <= 64 => track_id = Some(s),
                _ => return None,
            },
            "title" => match val {
                JsonVal::Null => title = None,
                JsonVal::Str(s) if s.len() <= 256 => title = Some(s),
                _ => return None,
            },
            "artist" => match val {
                JsonVal::Null => artist = None,
                JsonVal::Str(s) if s.len() <= 256 => artist = Some(s),
                _ => return None,
            },
            "album" => match val {
                JsonVal::Null => album = None,
                JsonVal::Str(s) if s.len() <= 256 => album = Some(s),
                _ => return None,
            },
            "art" => match val {
                JsonVal::Null => art = None,
                JsonVal::Str(s)
                    if s.len() <= 512
                        && (s.starts_with("https://") || s.starts_with("http://")) =>
                {
                    art = Some(s);
                }
                _ => return None,
            },
            "durationMs" => match val {
                JsonVal::Int(n) if n >= 0 => duration_ms = n,
                JsonVal::Null => duration_ms = 0,
                _ => return None,
            },
            "positionMs" => match val {
                JsonVal::Int(n) if n >= 0 => position_ms = n,
                JsonVal::Null => position_ms = 0,
                _ => return None,
            },
            "updatedAt" => match val {
                JsonVal::Int(n) => updated_at = Some(n),
                JsonVal::Null => updated_at = None,
                _ => return None,
            },
            _ => {}
        }
    }

    if track_id.is_none() && title.is_none() {
        return Some(None);
    }

    Some(Some(LocalPlayerState {
        playing,
        track_id,
        title,
        artist,
        album,
        art,
        duration_ms,
        position_ms,
        updated_at: updated_at.unwrap_or_else(now_ms),
    }))
}

fn parse_command_json(input: &str) -> Option<(String, Option<i64>)> {
    let mut p = JsonParser::new(input);
    let fields = p.parse_flat_object()?;

    let mut command = None;
    let mut position_ms = None;

    for (key, val) in fields {
        match key.as_str() {
            "command" => match val {
                JsonVal::Str(s)
                    if matches!(
                        s.as_str(),
                        "toggle" | "play" | "pause" | "next" | "prev" | "seek"
                    ) =>
                {
                    command = Some(s);
                }
                _ => return None,
            },
            "positionMs" => match val {
                JsonVal::Null => position_ms = None,
                JsonVal::Int(n) if n >= 0 => position_ms = Some(n),
                _ => return None,
            },
            _ => {}
        }
    }

    let cmd = command?;
    if cmd == "seek" && position_ms.is_none() {
        return None;
    }
    Some((cmd, position_ms))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_active_and_inactive_state() {
        let active = parse_state_json(
            r#"{"active":true,"sessionId":"123:456","trackId":"abcDEF123","startTime":1700000000000,"hostPlaying":true,"updatedAt":1700000001000}"#,
        )
        .expect("valid active state");
        assert!(active.active);
        assert_eq!(active.session_id.as_deref(), Some("123:456"));
        assert_eq!(active.track_id.as_deref(), Some("abcDEF123"));
        assert_eq!(active.start_time, Some(1_700_000_000_000));
        assert!(active.host_playing);

        let inactive = parse_state_json(
            r#"{"active":false,"sessionId":null,"trackId":null,"startTime":null,"hostPlaying":false,"updatedAt":1700000002000}"#,
        )
        .expect("valid inactive state");
        assert!(!inactive.active);
        assert!(inactive.session_id.is_none());
    }

    #[test]
    fn rejects_malformed_or_oversized_fields() {
        assert!(parse_state_json(r#"{"active":"yes"}"#).is_none());
        assert!(parse_state_json(r#"{"active":true,"trackId":"x"} trailing"#).is_none());
        let huge = format!(r#"{{"active":true,"trackId":"{}"}}"#, "a".repeat(100));
        assert!(parse_state_json(&huge).is_none());
    }

    #[test]
    fn parses_local_player_and_commands() {
        let player = parse_player_json(
            r#"{"playing":true,"trackId":"abc123","title":"Song \ud83e\udd8a","artist":"Fox","album":"Den","art":"https://i.scdn.co/image/xyz","durationMs":180000,"positionMs":45000}"#,
        )
        .expect("valid player")
        .expect("non-null player");
        assert!(player.playing);
        assert_eq!(player.title.as_deref(), Some("Song 🦊"));
        assert_eq!(player.duration_ms, 180_000);

        assert!(parse_player_json("null").expect("null ok").is_none());
        assert!(parse_player_json(r#"{"playing":true,"art":"javascript:alert(1)"}"#).is_none());

        assert_eq!(
            parse_command_json(r#"{"command":"toggle"}"#),
            Some(("toggle".to_owned(), None))
        );
        assert_eq!(
            parse_command_json(r#"{"command":"seek","positionMs":0}"#),
            Some(("seek".to_owned(), Some(0)))
        );
        assert!(parse_command_json(r#"{"command":"seek"}"#).is_none());
        assert!(parse_command_json(r#"{"command":"rm -rf"}"#).is_none());
    }
}
