use std::fmt::Write as _;
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Read as _, Write as _};
use std::net::TcpListener;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use reqwest::StatusCode;
use reqwest::header::{AUTHORIZATION, CONTENT_RANGE, RANGE};
use serde::Serialize;
use sha2::{Digest as _, Sha256};
use zeroize::Zeroizing;
use zip::ZipArchive;

use crate::db::DbState;
use crate::local_ai::ensure_db_unlocked;

pub const LLAMA_SERVER_WINDOWS_URLS: [&str; 2] = [
    "https://github.com/bimantaraisf-ai/siapbk-desktop/releases/download/ai-runtime-v1/llama-b12927-bin-win-cpu-x64.zip",
    "https://github.com/ggml-org/llama.cpp/releases/download/b12927/llama-b12927-bin-win-cpu-x64.zip",
];
pub const LLAMA_SERVER_ZIP_SHA256: &str =
    "b69818710c098cb5bc8ea523916e9ea655d7247c1bd16a37853af6f81d5e018d";
pub const QWEN_MODEL_URL: &str =
    "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf";
pub const QWEN_MODEL_SHA256: &str =
    "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e";

const DEFAULT_MODEL_FILENAME: &str = "qwen2.5-1.5b-instruct-q4_k_m.gguf";
pub const DEFAULT_MODEL_DISPLAY_NAME: &str = "Qwen2.5 1.5B Lokal";
const LLAMA_ARCHIVE_FILENAME: &str = "llama-b12927-bin-win-cpu-x64.zip";
const PREFERRED_PORT: u16 = 8080;
const HEALTH_TIMEOUT: Duration = Duration::from_secs(30);
const HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(300);
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(180);
const MAX_ZIP_ENTRY_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ZIP_ENTRIES: usize = 512;

#[cfg(target_os = "windows")]
const SERVER_BIN_NAME: &str = "llama-server.exe";
#[cfg(not(target_os = "windows"))]
const SERVER_BIN_NAME: &str = "llama-server";

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Default)]
struct ManagedProcessSlot {
    child: Option<Child>,
    port: Option<u16>,
    model_name: Option<String>,
    session_api_key: Option<Zeroizing<String>>,
    #[cfg(test)]
    test_active: bool,
}

#[derive(Default)]
struct InstallTrackingState {
    last_progress: Option<AiRuntimeProgress>,
    last_install_error: Option<String>,
}

#[derive(Default)]
struct AiManagedProcessInner {
    process: Mutex<ManagedProcessSlot>,
    install_tracking: Mutex<InstallTrackingState>,
    cancel_install: Arc<AtomicBool>,
    installing: AtomicBool,
}

impl AiManagedProcessInner {
    fn stop_sync(&self) -> Result<(), String> {
        let mut guard = self
            .process
            .lock()
            .map_err(|_| "Kunci internal proses AI tidak tersedia.".to_string())?;
        if let Some(mut child) = guard.child.take() {
            if let Ok(None) = child.try_wait() {
                let _ = child.kill();
            }
            let _ = child.wait();
        }
        guard.port = None;
        guard.model_name = None;
        guard.session_api_key = None;
        #[cfg(test)]
        {
            guard.test_active = false;
        }
        Ok(())
    }
}

impl Drop for AiManagedProcessInner {
    fn drop(&mut self) {
        let _ = self.stop_sync();
    }
}

#[derive(Clone, Default)]
pub struct AiManagedProcessState {
    inner: Arc<AiManagedProcessInner>,
}

impl AiManagedProcessState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn stop_sync(&self) -> Result<(), String> {
        self.inner.stop_sync()
    }

    fn active_process_info(&self) -> Result<Option<(u16, Option<String>)>, String> {
        let mut guard = self
            .inner
            .process
            .lock()
            .map_err(|_| "Kunci internal proses AI tidak tersedia.".to_string())?;
        let still_running = {
            #[cfg(test)]
            if guard.test_active {
                true
            } else {
                match guard.child.as_mut() {
                    Some(child) => matches!(child.try_wait(), Ok(None)),
                    None => false,
                }
            }
            #[cfg(not(test))]
            match guard.child.as_mut() {
                Some(child) => matches!(child.try_wait(), Ok(None)),
                None => false,
            }
        };
        if !still_running {
            guard.child = None;
            guard.port = None;
            guard.model_name = None;
            guard.session_api_key = None;
            return Ok(None);
        }
        Ok(guard.port.map(|p| (p, guard.model_name.clone())))
    }

    pub(crate) fn session_api_key_for_url(
        &self,
        normalized_base_url: &str,
    ) -> Option<Zeroizing<String>> {
        let mut guard = self.inner.process.lock().ok()?;
        let still_running = {
            #[cfg(test)]
            if guard.test_active {
                true
            } else {
                match guard.child.as_mut() {
                    Some(child) => matches!(child.try_wait(), Ok(None)),
                    None => false,
                }
            }
            #[cfg(not(test))]
            match guard.child.as_mut() {
                Some(child) => matches!(child.try_wait(), Ok(None)),
                None => false,
            }
        };
        if !still_running {
            guard.child = None;
            guard.port = None;
            guard.model_name = None;
            guard.session_api_key = None;
            return None;
        }
        let port = guard.port?;
        let managed_base = format!("http://127.0.0.1:{port}/v1");
        if normalized_base_url == managed_base {
            guard.session_api_key.clone()
        } else {
            None
        }
    }

    fn is_installing(&self) -> bool {
        self.inner.installing.load(Ordering::SeqCst)
    }

    fn set_last_progress(&self, progress: Option<AiRuntimeProgress>) {
        if let Ok(mut guard) = self.inner.install_tracking.lock() {
            guard.last_progress = progress;
        }
    }

    fn set_last_install_error(&self, err: Option<String>) {
        if let Ok(mut guard) = self.inner.install_tracking.lock() {
            guard.last_install_error = err;
        }
    }

    fn install_tracking_snapshot(&self) -> (Option<AiRuntimeProgress>, Option<String>) {
        self.inner
            .install_tracking
            .lock()
            .map(|g| (g.last_progress.clone(), g.last_install_error.clone()))
            .unwrap_or((None, None))
    }

    pub fn cancel_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.inner.cancel_install)
    }

    #[cfg(test)]
    pub(crate) fn set_test_session(&self, port: u16, api_key: &str) {
        let mut guard = self.inner.process.lock().unwrap();
        guard.port = Some(port);
        guard.session_api_key = Some(Zeroizing::new(api_key.to_string()));
        guard.test_active = true;
    }
}

struct InstallGuard(AiManagedProcessState);
impl Drop for InstallGuard {
    fn drop(&mut self) {
        self.0.inner.installing.store(false, Ordering::SeqCst);
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiManagedStatus {
    pub installed: bool,
    pub running: bool,
    pub base_url: Option<String>,
    pub model_name: Option<String>,
    pub disk_usage_bytes: u64,
    pub has_incomplete_download: bool,
    pub installing: bool,
    pub last_progress: Option<AiRuntimeProgress>,
    pub last_install_error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiRuntimeProgress {
    pub stage: String,
    pub percent: Option<u8>,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiManagedUninstallResult {
    pub freed_bytes: u64,
    pub status: AiManagedStatus,
}

pub struct RuntimePaths {
    pub root_dir: PathBuf,
    pub bin_dir: PathBuf,
    pub models_dir: PathBuf,
}

impl RuntimePaths {
    pub fn from_app_dir(app_dir: &Path) -> Self {
        let root_dir = app_dir.join("ai-runtime");
        Self {
            bin_dir: root_dir.join("bin"),
            models_dir: root_dir.join("models"),
            root_dir,
        }
    }
}

pub fn generate_session_api_key() -> Result<String, String> {
    let mut raw = Zeroizing::new([0u8; 24]);
    getrandom::fill(raw.as_mut())
        .map_err(|_| "Gagal membangkitkan kunci sesi acak untuk AI lokal.".to_string())?;
    let mut hex = String::with_capacity(48);
    for byte in raw.iter() {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
}

fn format_sha256_hex(bytes: &[u8]) -> String {
    let mut hex = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

fn is_valid_nonempty_file(path: &Path) -> bool {
    path.is_file() && fs::metadata(path).map(|m| m.len() > 0).unwrap_or(false)
}

fn find_server_binary_in(dir: &Path) -> Option<PathBuf> {
    let direct = dir.join(SERVER_BIN_NAME);
    if is_valid_nonempty_file(&direct) {
        return Some(direct);
    }
    None
}

pub fn format_model_display_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    // Pecah manual pada '\' dan '/' agar path Windows tetap bersih saat dijalankan di OS mana pun.
    let base = trimmed
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(trimmed)
        .trim();
    if base.is_empty() {
        return String::new();
    }
    let without_gguf = if base.len() > 5 && base[base.len() - 5..].eq_ignore_ascii_case(".gguf") {
        &base[..base.len() - 5]
    } else {
        base
    };
    let default_stem = DEFAULT_MODEL_FILENAME.trim_end_matches(".gguf");
    if base.eq_ignore_ascii_case(DEFAULT_MODEL_FILENAME)
        || without_gguf.eq_ignore_ascii_case(default_stem)
    {
        return DEFAULT_MODEL_DISPLAY_NAME.to_string();
    }
    without_gguf.to_string()
}

fn find_installed_model(models_dir: &Path) -> Option<PathBuf> {
    if !models_dir.is_dir() {
        return None;
    }
    let preferred = models_dir.join(DEFAULT_MODEL_FILENAME);
    if is_valid_nonempty_file(&preferred) {
        return Some(preferred);
    }
    let entries = fs::read_dir(models_dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if is_valid_nonempty_file(&path)
            && path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("gguf"))
        {
            return Some(path);
        }
    }
    None
}

fn scan_dir_usage_and_part(dir: &Path) -> (u64, bool) {
    if !dir.exists() {
        return (0, false);
    }
    let mut total = 0u64;
    let mut has_part = false;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(cur) = stack.pop() {
        let Ok(entries) = fs::read_dir(&cur) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if let Ok(meta) = entry.metadata() {
                if meta.is_dir() {
                    stack.push(path);
                } else if meta.is_file() {
                    total = total.saturating_add(meta.len());
                    if meta.len() > 0
                        && path
                            .extension()
                            .and_then(|e| e.to_str())
                            .is_some_and(|e| e.eq_ignore_ascii_case("part"))
                    {
                        has_part = true;
                    }
                }
            }
        }
    }
    (total, has_part)
}

fn remove_part_files_in(dir: &Path) {
    if !dir.exists() {
        return;
    }
    let mut stack = vec![dir.to_path_buf()];
    while let Some(cur) = stack.pop() {
        let Ok(entries) = fs::read_dir(&cur) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path.is_file()
                && path
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("part"))
            {
                let _ = fs::remove_file(&path);
            }
        }
    }
}

pub fn find_available_loopback_port(preferred: u16) -> Result<u16, String> {
    if preferred > 0
        && let Ok(listener) = TcpListener::bind(("127.0.0.1", preferred))
        && let Ok(addr) = listener.local_addr()
    {
        return Ok(addr.port());
    }
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|err| format!("Tidak dapat menemukan port loopback bebas: {err}"))?;
    let port = listener
        .local_addr()
        .map_err(|err| format!("Gagal membaca port loopback terpilih: {err}"))?
        .port();
    Ok(port)
}

fn temp_part_path(dest: &Path) -> PathBuf {
    let mut os = dest.as_os_str().to_os_string();
    os.push(".part");
    PathBuf::from(os)
}

pub fn extract_zip_safely(zip_path: &Path, dest_dir: &Path) -> Result<(), String> {
    let file = File::open(zip_path)
        .map_err(|err| format!("Gagal membuka arsip runtime ZIP: {err}"))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|err| format!("Arsip runtime ZIP tidak valid atau rusak: {err}"))?;
    if archive.len() > MAX_ZIP_ENTRIES {
        return Err("Jumlah berkas dalam arsip ZIP melebihi batas aman.".to_string());
    }

    fs::create_dir_all(dest_dir)
        .map_err(|err| format!("Gagal menyiapkan folder bin runtime: {err}"))?;
    let canon_dest = fs::canonicalize(dest_dir)
        .map_err(|err| format!("Gagal memverifikasi folder tujuan ekstraksi: {err}"))?;

    for idx in 0..archive.len() {
        let mut entry = archive
            .by_index(idx)
            .map_err(|err| format!("Gagal membaca entri arsip ZIP #{idx}: {err}"))?;
        let Some(rel_path) = entry.enclosed_name() else {
            return Err("Arsip ZIP mengandung path tidak aman (zip-slip terdeteksi).".to_string());
        };
        if rel_path.components().any(|c| {
            matches!(
                c,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        }) {
            return Err("Arsip ZIP mengandung komponen path terlarang.".to_string());
        }
        if entry
            .unix_mode()
            .is_some_and(|mode| (mode & 0o170_000) == 0o120_000)
        {
            return Err("Arsip ZIP mengandung symlink yang tidak diizinkan.".to_string());
        }
        if entry.is_dir() {
            continue;
        }

        // Ratakan ke `dest_dir/` agar `llama-server.exe` dan seluruh `.dll` sejajar di `ai-runtime/bin/`.
        let Some(file_name) = rel_path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if file_name.is_empty() || file_name == "." || file_name == ".." {
            return Err("Nama berkas dalam arsip ZIP tidak valid.".to_string());
        }
        let target_path = canon_dest.join(file_name);
        if !target_path.starts_with(&canon_dest) {
            return Err("Target ekstraksi ZIP keluar dari direktori runtime.".to_string());
        }

        let mut out = File::create(&target_path)
            .map_err(|err| format!("Gagal membuat berkas runtime hasil ekstraksi: {err}"))?;
        let copied = std::io::copy(&mut (&mut entry).take(MAX_ZIP_ENTRY_BYTES + 1), &mut out)
            .map_err(|err| format!("Gagal mengekstrak berkas runtime: {err}"))?;
        if copied > MAX_ZIP_ENTRY_BYTES {
            let _ = fs::remove_file(&target_path);
            return Err("Ukuran entri ZIP melebihi batas aman.".to_string());
        }
        out.flush()
            .map_err(|err| format!("Gagal menyelesaikan penulisan berkas runtime: {err}"))?;
    }
    Ok(())
}

fn calc_percent(downloaded: u64, total: Option<u64>) -> Option<u8> {
    let total = total.filter(|&t| t > 0)?;
    Some(((downloaded.saturating_mul(100)) / total).min(100) as u8)
}

#[derive(Clone, Copy)]
pub struct DownloadSpec<'a> {
    pub dest_path: &'a Path,
    pub expected_sha256: &'a str,
    pub stage: &'a str,
    pub label: &'a str,
}

#[derive(Debug)]
enum DownloadFailure {
    Cancelled(String),
    IntegrityFailed(String),
    NetworkOrIo(String),
}

impl DownloadFailure {
    fn message(&self) -> &str {
        match self {
            Self::Cancelled(m) | Self::IntegrityFailed(m) | Self::NetworkOrIo(m) => m,
        }
    }
}

fn parse_content_range(header_val: &str) -> (Option<u64>, Option<u64>) {
    let trimmed = header_val.trim();
    if !trimmed.get(..6).is_some_and(|p| p.eq_ignore_ascii_case("bytes ")) {
        return (None, None);
    }
    let Some((range_part, total_part)) = trimmed[6..].split_once('/') else {
        return (None, None);
    };
    let Some((start_str, _end_str)) = range_part.split_once('-') else {
        return (None, None);
    };
    let start = start_str.trim().parse::<u64>().ok();
    let total = if total_part.trim() == "*" {
        None
    } else {
        total_part.trim().parse::<u64>().ok()
    };
    (start, total)
}

fn verify_file_sha256_streaming(path: &Path, expected_sha256: &str) -> Result<bool, String> {
    let mut file = File::open(path)
        .map_err(|err| format!("Gagal membuka berkas sementara untuk verifikasi SHA-256: {err}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65_536];
    loop {
        let read = file
            .read(&mut buf)
            .map_err(|err| format!("Gagal membaca berkas sementara saat verifikasi SHA-256: {err}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buf[..read]);
    }
    let actual = format_sha256_hex(&hasher.finalize());
    Ok(actual.eq_ignore_ascii_case(expected_sha256.trim()))
}

fn finalize_part_to_dest(part_path: &Path, dest_path: &Path, label: &str) -> Result<(), DownloadFailure> {
    if dest_path.exists() {
        fs::remove_file(dest_path).map_err(|err| {
            DownloadFailure::NetworkOrIo(format!("Gagal mengganti berkas lama {label}: {err}"))
        })?;
    }
    fs::rename(part_path, dest_path).map_err(|err| {
        DownloadFailure::NetworkOrIo(format!(
            "Gagal memindahkan berkas {label} ke lokasi final: {err}"
        ))
    })?;
    Ok(())
}

async fn download_to_file_atomic<F>(
    client: &reqwest::Client,
    url: &str,
    spec: DownloadSpec<'_>,
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<u64, DownloadFailure>
where
    F: FnMut(AiRuntimeProgress),
{
    let dest_path = spec.dest_path;
    let expected_sha256 = spec.expected_sha256;
    let stage = spec.stage;
    let label = spec.label;

    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent).map_err(|err| {
            DownloadFailure::NetworkOrIo(format!("Gagal menyiapkan direktori unduhan: {err}"))
        })?;
    }

    let part_path = temp_part_path(dest_path);
    let mut allow_416_retry = true;

    loop {
        if cancel_flag.load(Ordering::SeqCst) {
            let _ = fs::remove_file(&part_path);
            return Err(DownloadFailure::Cancelled(
                "Unduhan dibatalkan oleh pengguna.".to_string(),
            ));
        }

        let existing_bytes = fs::metadata(&part_path)
            .ok()
            .filter(|m| m.is_file())
            .map(|m| m.len())
            .unwrap_or(0);

        let mut req = client.get(url);
        if existing_bytes > 0 {
            req = req.header(RANGE, format!("bytes={existing_bytes}-"));
        }

        let mut resp = req.send().await.map_err(|err| {
            DownloadFailure::NetworkOrIo(format!("Gagal mengunduh {label}: {err}"))
        })?;
        let status = resp.status();

        if status == StatusCode::RANGE_NOT_SATISFIABLE && existing_bytes > 0 {
            let part_clone = part_path.clone();
            let sha_clone = expected_sha256.to_string();
            let valid_complete = tauri::async_runtime::spawn_blocking(move || {
                verify_file_sha256_streaming(&part_clone, &sha_clone)
            })
            .await
            .map_err(|_| {
                DownloadFailure::NetworkOrIo(format!("Gagal memverifikasi berkas {label}."))
            })?;

            if matches!(valid_complete, Ok(true)) {
                finalize_part_to_dest(&part_path, dest_path, label)?;
                on_progress(AiRuntimeProgress {
                    stage: stage.to_string(),
                    percent: Some(100),
                    downloaded_bytes: existing_bytes,
                    total_bytes: Some(existing_bytes),
                    message: format!("Unduhan {label} selesai dan terverifikasi."),
                });
                return Ok(existing_bytes);
            }

            let _ = fs::remove_file(&part_path);
            if allow_416_retry {
                allow_416_retry = false;
                continue;
            }
            return Err(DownloadFailure::NetworkOrIo(format!(
                "Gagal mengunduh {label} (HTTP 416)."
            )));
        }

        if !status.is_success() {
            return Err(DownloadFailure::NetworkOrIo(format!(
                "Gagal mengunduh {label} (HTTP {}).",
                status.as_u16()
            )));
        }

        let (file, mut downloaded_bytes, total_bytes) =
            if status == StatusCode::PARTIAL_CONTENT && existing_bytes > 0 {
                let range_header = resp
                    .headers()
                    .get(CONTENT_RANGE)
                    .and_then(|v| v.to_str().ok());
                let (offset_ok, parsed_total) = match range_header {
                    Some(hdr) => parse_content_range(hdr),
                    None => (Some(existing_bytes), None),
                };
                match offset_ok {
                    Some(0) => {
                        let f = File::create(&part_path).map_err(|err| {
                            DownloadFailure::NetworkOrIo(format!(
                                "Gagal membuat berkas sementara .part: {err}"
                            ))
                        })?;
                        (f, 0u64, parsed_total.or_else(|| resp.content_length()))
                    }
                    Some(start) if start == existing_bytes => {
                        let f = OpenOptions::new()
                            .create(true)
                            .append(true)
                            .open(&part_path)
                            .map_err(|err| {
                                DownloadFailure::NetworkOrIo(format!(
                                    "Gagal membuka berkas sementara .part untuk resume: {err}"
                                ))
                            })?;
                        let total = parsed_total.or_else(|| {
                            resp.content_length()
                                .map(|rem| existing_bytes.saturating_add(rem))
                        });
                        (f, existing_bytes, total)
                    }
                    _ => {
                        return Err(DownloadFailure::NetworkOrIo(format!(
                            "Header Content-Range server untuk {label} tidak sesuai offset lokal."
                        )));
                    }
                }
            } else {
                // Server membalas 200 OK atau unduhan baru dari byte 0: tulis ulang .part dari awal.
                let f = File::create(&part_path).map_err(|err| {
                    DownloadFailure::NetworkOrIo(format!(
                        "Gagal membuat berkas sementara .part: {err}"
                    ))
                })?;
                (f, 0u64, resp.content_length())
            };

        let mut writer = BufWriter::new(file);
        let mut last_emit = Instant::now();
        let verb = if downloaded_bytes > 0 {
            "Melanjutkan unduhan"
        } else {
            "Mengunduh"
        };

        on_progress(AiRuntimeProgress {
            stage: stage.to_string(),
            percent: calc_percent(downloaded_bytes, total_bytes),
            downloaded_bytes,
            total_bytes,
            message: format!("{verb} {label}..."),
        });

        loop {
            match resp.chunk().await {
                Ok(Some(chunk)) => {
                    if cancel_flag.load(Ordering::SeqCst) {
                        drop(writer);
                        let _ = fs::remove_file(&part_path);
                        return Err(DownloadFailure::Cancelled(
                            "Unduhan dibatalkan oleh pengguna.".to_string(),
                        ));
                    }
                    if let Err(err) = writer.write_all(&chunk) {
                        drop(writer);
                        return Err(DownloadFailure::NetworkOrIo(format!(
                            "Gagal menulis data {label} ke disk: {err}"
                        )));
                    }
                    downloaded_bytes = downloaded_bytes.saturating_add(chunk.len() as u64);

                    if last_emit.elapsed() >= PROGRESS_EMIT_INTERVAL {
                        last_emit = Instant::now();
                        on_progress(AiRuntimeProgress {
                            stage: stage.to_string(),
                            percent: calc_percent(downloaded_bytes, total_bytes),
                            downloaded_bytes,
                            total_bytes,
                            message: format!("Mengunduh {label}..."),
                        });
                    }
                }
                Ok(None) => break,
                Err(err) => {
                    // Flush agar byte yang sudah diterima tersimpan aman di .part untuk resume.
                    let _ = writer.flush();
                    drop(writer);
                    return Err(DownloadFailure::NetworkOrIo(format!(
                        "Koneksi terputus saat mengunduh {label}: {err}"
                    )));
                }
            }
        }

        writer.flush().map_err(|err| {
            DownloadFailure::NetworkOrIo(format!("Gagal flush berkas sementara {label}: {err}"))
        })?;
        let inner_file = writer.into_inner().map_err(|err| {
            DownloadFailure::NetworkOrIo(format!("Gagal menutup buffer berkas {label}: {err}"))
        })?;
        inner_file.sync_all().map_err(|err| {
            DownloadFailure::NetworkOrIo(format!(
                "Gagal menyinkronkan berkas {label} ke disk: {err}"
            ))
        })?;
        drop(inner_file);

        if downloaded_bytes == 0 {
            return Err(DownloadFailure::NetworkOrIo(format!(
                "Berkas {label} kosong (0 byte)."
            )));
        }
        if let Some(expected_len) = total_bytes {
            if downloaded_bytes < expected_len {
                return Err(DownloadFailure::NetworkOrIo(format!(
                    "Unduhan {label} terhenti di {downloaded_bytes} dari {expected_len} byte."
                )));
            }
            if downloaded_bytes > expected_len {
                let _ = fs::remove_file(&part_path);
                return Err(DownloadFailure::IntegrityFailed(format!(
                    "Ukuran unduhan {label} melebihi total yang diharapkan ({downloaded_bytes} dari {expected_len} byte)."
                )));
            }
        }

        on_progress(AiRuntimeProgress {
            stage: stage.to_string(),
            percent: calc_percent(downloaded_bytes, total_bytes),
            downloaded_bytes,
            total_bytes,
            message: format!("Memverifikasi integritas SHA-256 {label}..."),
        });

        let part_clone = part_path.clone();
        let sha_clone = expected_sha256.to_string();
        let hash_ok = tauri::async_runtime::spawn_blocking(move || {
            verify_file_sha256_streaming(&part_clone, &sha_clone)
        })
        .await
        .map_err(|_| {
            DownloadFailure::NetworkOrIo(format!("Gagal menjalankan verifikasi SHA-256 {label}."))
        })?
        .map_err(DownloadFailure::NetworkOrIo)?;

        if !hash_ok {
            let _ = fs::remove_file(&part_path);
            return Err(DownloadFailure::IntegrityFailed(format!(
                "Verifikasi integritas SHA-256 berkas {label} gagal (berkas tidak sesuai atau korup)."
            )));
        }

        finalize_part_to_dest(&part_path, dest_path, label)?;

        on_progress(AiRuntimeProgress {
            stage: stage.to_string(),
            percent: Some(100),
            downloaded_bytes,
            total_bytes: total_bytes.or(Some(downloaded_bytes)),
            message: format!("Unduhan {label} selesai dan terverifikasi."),
        });
        return Ok(downloaded_bytes);
    }
}

async fn download_with_fallback_inner<F>(
    client: &reqwest::Client,
    urls: &[&str],
    spec: DownloadSpec<'_>,
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<u64, DownloadFailure>
where
    F: FnMut(AiRuntimeProgress),
{
    let part_path = temp_part_path(spec.dest_path);
    let mut last_failure: Option<DownloadFailure> = None;
    for (idx, url) in urls.iter().enumerate() {
        if cancel_flag.load(Ordering::SeqCst) {
            let _ = fs::remove_file(&part_path);
            return Err(DownloadFailure::Cancelled(
                "Unduhan dibatalkan oleh pengguna.".to_string(),
            ));
        }
        if idx > 0 {
            let saved_bytes = fs::metadata(&part_path)
                .ok()
                .filter(|m| m.is_file())
                .map(|m| m.len())
                .unwrap_or(0);
            on_progress(AiRuntimeProgress {
                stage: spec.stage.to_string(),
                percent: None,
                downloaded_bytes: saved_bytes,
                total_bytes: None,
                message: format!(
                    "Sumber utama tidak tersedia, mencoba sumber cadangan untuk {}...",
                    spec.label
                ),
            });
        }
        match download_to_file_atomic(client, url, spec, cancel_flag, &mut on_progress).await {
            Ok(bytes) => return Ok(bytes),
            Err(DownloadFailure::Cancelled(msg)) => {
                return Err(DownloadFailure::Cancelled(msg));
            }
            Err(failure) => {
                last_failure = Some(failure);
            }
        }
    }

    match last_failure {
        Some(DownloadFailure::IntegrityFailed(msg)) => Err(DownloadFailure::IntegrityFailed(
            format!("Gagal mengunduh {} dari semua sumber yang tersedia: {msg}", spec.label),
        )),
        Some(other) => Err(DownloadFailure::NetworkOrIo(format!(
            "Gagal mengunduh {} dari semua sumber yang tersedia: {}",
            spec.label,
            other.message()
        ))),
        None => Err(DownloadFailure::NetworkOrIo(format!(
            "Tidak ada sumber unduhan yang tersedia untuk {}.",
            spec.label
        ))),
    }
}

pub async fn download_with_fallback_and_sha256<F>(
    client: &reqwest::Client,
    urls: &[&str],
    spec: DownloadSpec<'_>,
    cancel_flag: &AtomicBool,
    on_progress: F,
) -> Result<u64, String>
where
    F: FnMut(AiRuntimeProgress),
{
    download_with_fallback_inner(client, urls, spec, cancel_flag, on_progress)
        .await
        .map_err(|err| err.message().to_string())
}

fn build_download_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .connect_timeout(Duration::from_secs(15))
        .user_agent("SI-Guru-BK-Desktop/0.5.0")
        .build()
        .map_err(|_| "Gagal menginisialisasi klien HTTPS untuk mengunduh runtime AI.".to_string())
}

fn build_loopback_health_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_millis(800))
        .connect_timeout(Duration::from_millis(500))
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Gagal menginisialisasi klien pemeriksaan kesehatan server.".to_string())
}

pub fn get_managed_status_in_dir(
    db_state: &DbState,
    proc_state: &AiManagedProcessState,
    app_dir: &Path,
) -> Result<AiManagedStatus, String> {
    ensure_db_unlocked(db_state)?;
    let paths = RuntimePaths::from_app_dir(app_dir);
    let bin_exists = find_server_binary_in(&paths.bin_dir).is_some();
    let model_path = find_installed_model(&paths.models_dir);
    let (disk_usage_bytes, has_incomplete_download) = scan_dir_usage_and_part(&paths.root_dir);

    let active = proc_state.active_process_info()?;
    let running = active.is_some();
    let base_url = active.as_ref().map(|(port, _)| format!("http://127.0.0.1:{port}/v1"));
    let model_name = active
        .and_then(|(_, m)| m)
        .or_else(|| {
            model_path
                .as_ref()
                .and_then(|p| p.to_str())
                .map(ToString::to_string)
        })
        .map(|raw| format_model_display_name(&raw))
        .filter(|name| !name.is_empty());
    let installing = proc_state.is_installing();
    let (last_progress, last_install_error) = proc_state.install_tracking_snapshot();

    Ok(AiManagedStatus {
        installed: bin_exists && model_path.is_some(),
        running,
        base_url,
        model_name,
        disk_usage_bytes,
        has_incomplete_download,
        installing,
        last_progress,
        last_install_error,
    })
}

#[derive(Clone)]
struct InstallSources {
    llama_urls: Vec<String>,
    llama_sha256: String,
    model_urls: Vec<String>,
    model_sha256: String,
}

impl InstallSources {
    fn production() -> Self {
        Self {
            llama_urls: LLAMA_SERVER_WINDOWS_URLS
                .iter()
                .map(|u| (*u).to_string())
                .collect(),
            llama_sha256: LLAMA_SERVER_ZIP_SHA256.to_string(),
            model_urls: vec![QWEN_MODEL_URL.to_string()],
            model_sha256: QWEN_MODEL_SHA256.to_string(),
        }
    }
}

async fn run_background_install_task<F>(
    proc_state: &AiManagedProcessState,
    app_dir: &Path,
    sources: &InstallSources,
    on_progress: &mut F,
) -> Result<(), DownloadFailure>
where
    F: FnMut(AiRuntimeProgress) + Send,
{
    let paths = RuntimePaths::from_app_dir(app_dir);
    let client = build_download_http_client(1800).map_err(DownloadFailure::NetworkOrIo)?;

    let mut emit = |progress: AiRuntimeProgress| {
        proc_state.set_last_progress(Some(progress.clone()));
        on_progress(progress);
    };

    if find_server_binary_in(&paths.bin_dir).is_none() {
        let zip_dest = paths.bin_dir.join(LLAMA_ARCHIVE_FILENAME);
        let url_refs: Vec<&str> = sources.llama_urls.iter().map(String::as_str).collect();
        download_with_fallback_inner(
            &client,
            &url_refs,
            DownloadSpec {
                dest_path: &zip_dest,
                expected_sha256: &sources.llama_sha256,
                stage: "downloading_runtime",
                label: "llama-server",
            },
            &proc_state.inner.cancel_install,
            &mut emit,
        )
        .await?;

        emit(AiRuntimeProgress {
            stage: "extracting".to_string(),
            percent: None,
            downloaded_bytes: 0,
            total_bytes: None,
            message: "Mengekstrak biner llama-server ke folder lokal...".to_string(),
        });

        let zip_clone = zip_dest.clone();
        let bin_clone = paths.bin_dir.clone();
        let extract_res =
            tauri::async_runtime::spawn_blocking(move || extract_zip_safely(&zip_clone, &bin_clone))
                .await
                .map_err(|_| {
                    DownloadFailure::NetworkOrIo("Gagal menjalankan ekstraksi arsip ZIP.".to_string())
                })?;
        let _ = fs::remove_file(&zip_dest);
        extract_res.map_err(DownloadFailure::IntegrityFailed)?;

        if find_server_binary_in(&paths.bin_dir).is_none() {
            return Err(DownloadFailure::IntegrityFailed(
                "Ekstraksi selesai, tetapi berkas llama-server tidak ditemukan di folder bin/."
                    .to_string(),
            ));
        }
    }

    let model_dest = paths.models_dir.join(DEFAULT_MODEL_FILENAME);
    if !is_valid_nonempty_file(&model_dest) {
        let model_refs: Vec<&str> = sources.model_urls.iter().map(String::as_str).collect();
        download_with_fallback_inner(
            &client,
            &model_refs,
            DownloadSpec {
                dest_path: &model_dest,
                expected_sha256: &sources.model_sha256,
                stage: "downloading_model",
                label: "model Qwen2.5-1.5B (Q4_K_M)",
            },
            &proc_state.inner.cancel_install,
            &mut emit,
        )
        .await?;
    }

    Ok(())
}

async fn install_managed_runtime_with_sources<F>(
    db_state: &DbState,
    proc_state: &AiManagedProcessState,
    app_dir: &Path,
    sources: InstallSources,
    mut on_progress: F,
) -> Result<(AiManagedStatus, Option<tauri::async_runtime::JoinHandle<()>>), String>
where
    F: FnMut(AiRuntimeProgress) + Send + 'static,
{
    ensure_db_unlocked(db_state)?;
    if proc_state.is_installing() {
        return get_managed_status_in_dir(db_state, proc_state, app_dir).map(|s| (s, None));
    }
    if proc_state.active_process_info()?.is_some() {
        return Err(
            "Hentikan server AI lokal terlebih dahulu sebelum memasang atau memperbarui runtime."
                .to_string(),
        );
    }
    if proc_state
        .inner
        .installing
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return get_managed_status_in_dir(db_state, proc_state, app_dir).map(|s| (s, None));
    }
    let install_guard = InstallGuard(proc_state.clone());

    let paths = RuntimePaths::from_app_dir(app_dir);
    fs::create_dir_all(&paths.bin_dir)
        .map_err(|err| format!("Gagal menyiapkan folder bin runtime AI: {err}"))?;
    fs::create_dir_all(&paths.models_dir)
        .map_err(|err| format!("Gagal menyiapkan folder model AI: {err}"))?;

    let model_dest = paths.models_dir.join(DEFAULT_MODEL_FILENAME);
    if find_server_binary_in(&paths.bin_dir).is_some() && is_valid_nonempty_file(&model_dest) {
        let ready = AiRuntimeProgress {
            stage: "ready".to_string(),
            percent: Some(100),
            downloaded_bytes: 0,
            total_bytes: None,
            message: "Runtime dan model AI lokal siap digunakan.".to_string(),
        };
        proc_state.set_last_install_error(None);
        proc_state.set_last_progress(Some(ready.clone()));
        drop(install_guard);
        on_progress(ready);
        return get_managed_status_in_dir(db_state, proc_state, app_dir).map(|s| (s, None));
    }

    proc_state
        .inner
        .cancel_install
        .store(false, Ordering::SeqCst);
    proc_state.set_last_install_error(None);
    let init_progress = AiRuntimeProgress {
        stage: "resolving".to_string(),
        percent: None,
        downloaded_bytes: 0,
        total_bytes: None,
        message: "Menyiapkan pengunduhan runtime & model AI lokal...".to_string(),
    };
    proc_state.set_last_progress(Some(init_progress.clone()));
    on_progress(init_progress);

    let bg_proc = proc_state.clone();
    let bg_dir = app_dir.to_path_buf();
    let handle = tauri::async_runtime::spawn(async move {
        let _install_guard = install_guard;
        let result = run_background_install_task(
            &bg_proc,
            &bg_dir,
            &sources,
            &mut on_progress,
        )
        .await;

        // Drop `_install_guard` sebelum emit agar `ai_managed_status()` melihat `installing = false`.
        match result {
            Ok(()) => {
                bg_proc.set_last_install_error(None);
                let ready = AiRuntimeProgress {
                    stage: "ready".to_string(),
                    percent: Some(100),
                    downloaded_bytes: 0,
                    total_bytes: None,
                    message: "Runtime dan model AI lokal siap digunakan.".to_string(),
                };
                bg_proc.set_last_progress(Some(ready.clone()));
                drop(_install_guard);
                // Jangan auto-start llama-server di sini karena brankas mungkin sedang terkunci.
                on_progress(ready);
            }
            Err(DownloadFailure::Cancelled(msg)) => {
                let paths = RuntimePaths::from_app_dir(&bg_dir);
                remove_part_files_in(&paths.root_dir);
                bg_proc.set_last_install_error(Some(msg.clone()));
                let cancelled = AiRuntimeProgress {
                    stage: "cancelled".to_string(),
                    percent: None,
                    downloaded_bytes: 0,
                    total_bytes: None,
                    message: msg,
                };
                bg_proc.set_last_progress(Some(cancelled.clone()));
                drop(_install_guard);
                on_progress(cancelled);
            }
            Err(DownloadFailure::IntegrityFailed(msg)) | Err(DownloadFailure::NetworkOrIo(msg)) => {
                bg_proc.set_last_install_error(Some(msg.clone()));
                let failed = AiRuntimeProgress {
                    stage: "error".to_string(),
                    percent: None,
                    downloaded_bytes: 0,
                    total_bytes: None,
                    message: msg,
                };
                bg_proc.set_last_progress(Some(failed.clone()));
                drop(_install_guard);
                on_progress(failed);
            }
        }
    });

    let status = get_managed_status_in_dir(db_state, proc_state, app_dir)?;
    Ok((status, Some(handle)))
}

pub async fn install_managed_runtime_in_dir<F>(
    db_state: &DbState,
    proc_state: &AiManagedProcessState,
    app_dir: &Path,
    on_progress: F,
) -> Result<AiManagedStatus, String>
where
    F: FnMut(AiRuntimeProgress) + Send + 'static,
{
    install_managed_runtime_with_sources(
        db_state,
        proc_state,
        app_dir,
        InstallSources::production(),
        on_progress,
    )
    .await
    .map(|(status, _)| status)
}

pub fn cancel_managed_install_in_dir(
    db_state: &DbState,
    proc_state: &AiManagedProcessState,
    app_dir: &Path,
) -> Result<(), String> {
    ensure_db_unlocked(db_state)?;
    proc_state
        .inner
        .cancel_install
        .store(true, Ordering::SeqCst);
    if !proc_state.is_installing() {
        let paths = RuntimePaths::from_app_dir(app_dir);
        remove_part_files_in(&paths.root_dir);
        proc_state.set_last_install_error(None);
        proc_state.set_last_progress(None);
    }
    Ok(())
}

fn build_llama_server_args(
    model_path: &Path,
    port: u16,
    api_key: &str,
) -> Vec<std::ffi::OsString> {
    vec![
        "-m".into(),
        model_path.as_os_str().to_os_string(),
        "--host".into(),
        "127.0.0.1".into(),
        "--port".into(),
        port.to_string().into(),
        "-c".into(),
        "4096".into(),
        "--jinja".into(),
        "--api-key".into(),
        api_key.into(),
    ]
}

pub async fn start_managed_runtime_in_dir(
    db_state: &DbState,
    proc_state: &AiManagedProcessState,
    app_dir: &Path,
) -> Result<AiManagedStatus, String> {
    ensure_db_unlocked(db_state)?;
    if proc_state.active_process_info()?.is_some() {
        return get_managed_status_in_dir(db_state, proc_state, app_dir);
    }

    let paths = RuntimePaths::from_app_dir(app_dir);
    let bin_path = find_server_binary_in(&paths.bin_dir).ok_or_else(|| {
        "Runtime llama-server belum terpasang. Unduh runtime AI terlebih dahulu.".to_string()
    })?;
    let abs_bin_path = fs::canonicalize(&bin_path).unwrap_or(bin_path);
    let abs_bin_dir = fs::canonicalize(&paths.bin_dir).unwrap_or_else(|_| paths.bin_dir.clone());
    let model_path = find_installed_model(&paths.models_dir).ok_or_else(|| {
        "Berkas model .gguf belum terpasang. Unduh model AI terlebih dahulu.".to_string()
    })?;

    let port = find_available_loopback_port(PREFERRED_PORT)?;
    let api_key = Zeroizing::new(generate_session_api_key()?);
    let model_name = format_model_display_name(
        model_path
            .to_str()
            .unwrap_or(DEFAULT_MODEL_FILENAME),
    );

    let mut cmd = Command::new(&abs_bin_path);
    cmd.args(build_llama_server_args(&model_path, port, api_key.as_str()))
        .current_dir(&abs_bin_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt as _;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd
        .spawn()
        .map_err(|err| format!("Gagal menjalankan llama-server lokal: {err}"))?;

    {
        let mut guard = proc_state
            .inner
            .process
            .lock()
            .map_err(|_| "Kunci internal proses AI tidak tersedia.".to_string())?;
        guard.child = Some(child);
        guard.port = Some(port);
        guard.model_name = Some(model_name);
        guard.session_api_key = Some(api_key.clone());
    }

    let health_client = build_loopback_health_client()?;
    let health_url = format!("http://127.0.0.1:{port}/v1/models");
    let auth_header = Zeroizing::new(format!("Bearer {}", api_key.as_str()));
    let started_at = Instant::now();

    loop {
        if proc_state.active_process_info()?.is_none() {
            return Err("Proses llama-server berhenti sebelum siap menerima permintaan.".to_string());
        }

        if let Ok(resp) = health_client
            .get(&health_url)
            .header(AUTHORIZATION, auth_header.as_str())
            .send()
            .await
            && resp.status().is_success()
        {
            return get_managed_status_in_dir(db_state, proc_state, app_dir);
        }

        if started_at.elapsed() >= HEALTH_TIMEOUT {
            let _ = proc_state.stop_sync();
            return Err(
                "Batas waktu 30 detik menunggu server AI lokal siap terlampaui.".to_string(),
            );
        }
        let _ = tauri::async_runtime::spawn_blocking(|| {
            std::thread::sleep(HEALTH_POLL_INTERVAL);
        })
        .await;
    }
}

pub fn stop_managed_runtime_in_dir(
    db_state: &DbState,
    proc_state: &AiManagedProcessState,
    app_dir: &Path,
) -> Result<AiManagedStatus, String> {
    ensure_db_unlocked(db_state)?;
    proc_state.stop_sync()?;
    get_managed_status_in_dir(db_state, proc_state, app_dir)
}

pub fn uninstall_managed_runtime_in_dir(
    db_state: &DbState,
    proc_state: &AiManagedProcessState,
    app_dir: &Path,
) -> Result<AiManagedUninstallResult, String> {
    ensure_db_unlocked(db_state)?;
    if proc_state.is_installing() {
        return Err(
            "Batalkan proses pengunduhan yang sedang berjalan sebelum menghapus runtime AI."
                .to_string(),
        );
    }
    proc_state.stop_sync()?;

    let paths = RuntimePaths::from_app_dir(app_dir);
    let (freed_bytes, _) = scan_dir_usage_and_part(&paths.root_dir);
    if paths.root_dir.exists() {
        fs::remove_dir_all(&paths.root_dir)
            .map_err(|err| format!("Gagal menghapus folder runtime AI lokal: {err}"))?;
    }
    proc_state.set_last_progress(None);
    proc_state.set_last_install_error(None);

    let status = get_managed_status_in_dir(db_state, proc_state, app_dir)?;
    Ok(AiManagedUninstallResult {
        freed_bytes,
        status,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{DbPaths, setup_pin_with_paths};
    use std::sync::atomic::AtomicUsize;
    use zip::CompressionMethod;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let unique = format!(
                "sigurubk_ai_mgr_test_{label}_{}_{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            );
            let dir = std::env::temp_dir().join(unique);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn setup_unlocked_db(label: &str) -> (TempDirGuard, DbState) {
        let dir = TempDirGuard::new(label);
        let paths = DbPaths::from_dir(&dir.0);
        let db_state = DbState::new();
        {
            let mut guard = db_state.lock_conn().unwrap();
            setup_pin_with_paths(&mut guard, &paths, "123456".to_string()).unwrap();
        }
        (dir, db_state)
    }

    fn sha256_hex(data: &[u8]) -> String {
        format_sha256_hex(&Sha256::digest(data))
    }

    #[test]
    fn initial_status_and_disk_usage_calculation() {
        let (dir, db_state) = setup_unlocked_db("status_usage");
        let proc_state = AiManagedProcessState::new();

        let initial = get_managed_status_in_dir(&db_state, &proc_state, &dir.0).unwrap();
        assert!(!initial.installed);
        assert!(!initial.running);
        assert!(!initial.installing);
        assert!(initial.last_progress.is_none());
        assert!(initial.last_install_error.is_none());
        assert_eq!(initial.base_url, None);
        assert_eq!(initial.model_name, None);
        assert_eq!(initial.disk_usage_bytes, 0);
        assert!(!initial.has_incomplete_download);

        let paths = RuntimePaths::from_app_dir(&dir.0);
        fs::create_dir_all(&paths.bin_dir).unwrap();
        fs::create_dir_all(&paths.models_dir).unwrap();
        fs::write(paths.bin_dir.join(SERVER_BIN_NAME), vec![1u8; 120]).unwrap();
        fs::write(
            paths.models_dir.join("qwen2.5-1.5b-instruct-q4_k_m.gguf.part"),
            vec![2u8; 45],
        )
        .unwrap();

        let partial = get_managed_status_in_dir(&db_state, &proc_state, &dir.0).unwrap();
        assert!(!partial.installed);
        assert_eq!(partial.disk_usage_bytes, 165);
        assert!(partial.has_incomplete_download);

        fs::write(
            paths.models_dir.join(DEFAULT_MODEL_FILENAME),
            vec![3u8; 300],
        )
        .unwrap();
        let ready = get_managed_status_in_dir(&db_state, &proc_state, &dir.0).unwrap();
        assert!(ready.installed);
        assert_eq!(ready.disk_usage_bytes, 465);
        assert_eq!(ready.model_name.as_deref(), Some(DEFAULT_MODEL_DISPLAY_NAME));
    }

    #[test]
    fn format_model_display_name_strips_paths_and_gguf_extension() {
        assert_eq!(
            format_model_display_name(
                r"C:\Users\Administrator\AppData\Roaming\siapbk\ai-runtime\models\qwen2.5-1.5b-instruct-q4_k_m.gguf"
            ),
            "Qwen2.5 1.5B Lokal"
        );
        assert_eq!(
            format_model_display_name("/home/guru/models/qwen2.5-1.5b-instruct-q4_k_m.gguf"),
            "Qwen2.5 1.5B Lokal"
        );
        assert_eq!(
            format_model_display_name(r"D:\Models\gemma-2-2b-it-Q4_K_M.GGUF"),
            "gemma-2-2b-it-Q4_K_M"
        );
        assert_eq!(
            format_model_display_name("/var/lib/ai/phi-3-mini.gguf"),
            "phi-3-mini"
        );
        assert_eq!(format_model_display_name("qwen2.5:1.5b"), "qwen2.5:1.5b");
        assert_eq!(format_model_display_name("   "), "");
    }

    #[test]
    fn llama_server_args_include_jinja_and_session_api_key() {
        let model = Path::new(r"C:\ai-runtime\models\qwen2.5-1.5b-instruct-q4_k_m.gguf");
        let args: Vec<String> = build_llama_server_args(model, 8080, "secret-key")
            .into_iter()
            .map(|s| s.to_string_lossy().into_owned())
            .collect();
        assert!(args.contains(&"--jinja".to_string()));
        assert!(args.windows(2).any(|w| w == ["--api-key", "secret-key"]));
        assert!(args.windows(2).any(|w| w == ["--port", "8080"]));
    }

    #[test]
    fn sha256_verification_accepts_match_and_removes_part_on_mismatch() {
        let dir = TempDirGuard::new("sha256_check");
        let payload = b"model-gguf-verified-content-123456";
        let expected = sha256_hex(payload);

        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let addr = server.server_addr().to_ip().unwrap();
        let url = format!("http://{}:{}/model.gguf", addr.ip(), addr.port());

        let handle = std::thread::spawn(move || {
            for _ in 0..2 {
                if let Ok(req) = server.recv() {
                    let _ = req.respond(tiny_http::Response::from_data(payload.as_slice()));
                }
            }
        });

        let client = build_download_http_client(5).unwrap();
        let dest = dir.0.join("models").join("model.gguf");
        let part = temp_part_path(&dest);
        let cancel = AtomicBool::new(false);

        // Hash tidak cocok -> tolak & hapus .part
        let bad_hash = "0".repeat(64);
        let err = tauri::async_runtime::block_on(download_to_file_atomic(
            &client,
            &url,
            DownloadSpec {
                dest_path: &dest,
                expected_sha256: &bad_hash,
                stage: "downloading_model",
                label: "model uji",
            },
            &cancel,
            |_| {},
        ))
        .unwrap_err();
        match err {
            DownloadFailure::IntegrityFailed(msg) => assert!(msg.contains("SHA-256")),
            other => panic!("Expected SHA-256 IntegrityFailed, got {other:?}"),
        }
        assert!(!part.exists());
        assert!(!dest.exists());

        // Hash cocok (uji huruf kapital untuk memastikan case-insensitive) -> sukses
        let upper_expected = expected.to_ascii_uppercase();
        let written = tauri::async_runtime::block_on(download_to_file_atomic(
            &client,
            &url,
            DownloadSpec {
                dest_path: &dest,
                expected_sha256: &upper_expected,
                stage: "downloading_model",
                label: "model uji",
            },
            &cancel,
            |_| {},
        ))
        .unwrap();
        assert_eq!(written, payload.len() as u64);
        assert!(!part.exists());
        assert_eq!(fs::read(&dest).unwrap(), payload);

        let _ = handle.join();
    }

    #[test]
    fn ordered_fallback_switches_on_failure_and_stops_immediately_on_cancel() {
        let dir = TempDirGuard::new("fallback");
        let valid_bytes = b"valid-llama-zip-payload";
        let valid_sha = sha256_hex(valid_bytes);

        let srv1 = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let url1 = format!(
            "http://{}:{}/primary.zip",
            srv1.server_addr().to_ip().unwrap().ip(),
            srv1.server_addr().to_ip().unwrap().port()
        );
        let srv2 = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let url2 = format!(
            "http://{}:{}/fallback.zip",
            srv2.server_addr().to_ip().unwrap().ip(),
            srv2.server_addr().to_ip().unwrap().port()
        );

        let srv2_hits = Arc::new(AtomicUsize::new(0));
        let srv2_hits_clone = Arc::clone(&srv2_hits);

        let h1 = std::thread::spawn(move || {
            if let Ok(req) = srv1.recv() {
                let _ = req.respond(tiny_http::Response::empty(503));
            }
        });
        let h2 = std::thread::spawn(move || {
            if let Ok(req) = srv2.recv() {
                srv2_hits_clone.fetch_add(1, Ordering::SeqCst);
                let _ = req.respond(tiny_http::Response::from_data(valid_bytes.as_slice()));
            }
        });

        let client = build_download_http_client(5).unwrap();
        let dest = dir.0.join("bin").join("runtime.zip");
        let part = temp_part_path(&dest);
        let cancel = AtomicBool::new(false);

        let urls = [url1.as_str(), url2.as_str()];
        let bytes = tauri::async_runtime::block_on(download_with_fallback_and_sha256(
            &client,
            &urls,
            DownloadSpec {
                dest_path: &dest,
                expected_sha256: &valid_sha,
                stage: "downloading_runtime",
                label: "llama-server",
            },
            &cancel,
            |_| {},
        ))
        .unwrap();
        assert_eq!(bytes, valid_bytes.len() as u64);
        assert_eq!(srv2_hits.load(Ordering::SeqCst), 1);
        assert!(!part.exists());
        assert!(dest.is_file());
        let _ = h1.join();
        let _ = h2.join();

        // Uji pembatalan: harus langsung berhenti sebelum menyentuh URL berikutnya
        let srv_cancel_2 = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let cancel_url2 = format!(
            "http://{}:{}/never.zip",
            srv_cancel_2.server_addr().to_ip().unwrap().ip(),
            srv_cancel_2.server_addr().to_ip().unwrap().port()
        );
        let never_hits = Arc::new(AtomicUsize::new(0));
        let never_hits_clone = Arc::clone(&never_hits);
        let _h_never = std::thread::spawn(move || {
            while let Ok(req) = srv_cancel_2.recv() {
                never_hits_clone.fetch_add(1, Ordering::SeqCst);
                let _ = req.respond(tiny_http::Response::from_data(valid_bytes.as_slice()));
            }
        });

        cancel.store(true, Ordering::SeqCst);
        let cancel_dest = dir.0.join("bin").join("cancelled.zip");
        let cancel_err = tauri::async_runtime::block_on(download_with_fallback_and_sha256(
            &client,
            &[url1.as_str(), cancel_url2.as_str()],
            DownloadSpec {
                dest_path: &cancel_dest,
                expected_sha256: &valid_sha,
                stage: "downloading_runtime",
                label: "llama-server",
            },
            &cancel,
            |_| {},
        ))
        .unwrap_err();
        assert!(cancel_err.contains("dibatalkan"));
        assert_eq!(never_hits.load(Ordering::SeqCst), 0);
        assert!(!cancel_dest.exists());
    }

    #[test]
    fn zip_extraction_flattens_subfolders_and_blocks_zip_slip() {
        let dir = TempDirGuard::new("zip_flatten_and_slip");

        // 1. Arsip terbungkus subfolder harus meratakan llama-server.exe + .dll sejajar di bin/
        let good_zip = dir.0.join("good.zip");
        {
            let mut writer = ZipWriter::new(File::create(&good_zip).unwrap());
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            writer
                .start_file(format!("llama-b12927/bin/{SERVER_BIN_NAME}"), opts)
                .unwrap();
            writer.write_all(b"bin-bytes").unwrap();
            writer
                .start_file("llama-b12927/bin/ggml.dll", opts)
                .unwrap();
            writer.write_all(b"dll-bytes").unwrap();
            writer.finish().unwrap();
        }
        let bin_dir = dir.0.join("bin");
        extract_zip_safely(&good_zip, &bin_dir).unwrap();
        assert!(bin_dir.join(SERVER_BIN_NAME).is_file());
        assert!(bin_dir.join("ggml.dll").is_file());
        assert_eq!(fs::read(bin_dir.join(SERVER_BIN_NAME)).unwrap(), b"bin-bytes");

        // 2. Arsip zip-slip harus ditolak tanpa menulis keluar folder
        let evil_zip = dir.0.join("evil.zip");
        {
            let mut writer = ZipWriter::new(File::create(&evil_zip).unwrap());
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            writer.start_file("../escape.txt", opts).unwrap();
            writer.write_all(b"evil").unwrap();
            writer.finish().unwrap();
        }
        let err = extract_zip_safely(&evil_zip, &bin_dir).unwrap_err();
        assert!(err.contains("zip-slip") || err.contains("tidak aman"));
        assert!(!dir.0.join("escape.txt").exists());
    }

    #[test]
    fn session_api_key_is_random_and_only_matches_active_managed_url() {
        let k1 = generate_session_api_key().unwrap();
        let k2 = generate_session_api_key().unwrap();
        assert!(k1.len() >= 32);
        assert!(k2.len() >= 32);
        assert_ne!(k1, k2);
        assert!(k1.chars().all(|c| c.is_ascii_hexdigit()));

        let proc_state = AiManagedProcessState::new();
        proc_state.set_test_session(8080, &k1);

        assert_eq!(
            proc_state
                .session_api_key_for_url("http://127.0.0.1:8080/v1")
                .as_deref()
                .map(String::as_str),
            Some(k1.as_str())
        );
        // Server eksternal atau port lain TIDAK boleh mendapat token
        assert!(proc_state.session_api_key_for_url("http://127.0.0.1:11434/v1").is_none());
        assert!(proc_state.session_api_key_for_url("http://localhost:8080/v1").is_none());

        proc_state.stop_sync().unwrap();
        assert!(proc_state.session_api_key_for_url("http://127.0.0.1:8080/v1").is_none());
    }

    #[test]
    fn loopback_port_picker_falls_back_when_preferred_port_occupied() {
        let occupied = TcpListener::bind("127.0.0.1:0").unwrap();
        let busy_port = occupied.local_addr().unwrap().port();
        let chosen = find_available_loopback_port(busy_port).unwrap();
        assert_ne!(chosen, 0);
        assert_ne!(chosen, busy_port);
        assert!(TcpListener::bind(("127.0.0.1", chosen)).is_ok());
    }

    #[test]
    fn uninstall_cleans_ai_runtime_without_touching_vault_database() {
        let (dir, db_state) = setup_unlocked_db("uninstall_clean");
        let proc_state = AiManagedProcessState::new();

        let paths = RuntimePaths::from_app_dir(&dir.0);
        fs::create_dir_all(&paths.bin_dir).unwrap();
        fs::create_dir_all(&paths.models_dir).unwrap();
        fs::write(paths.bin_dir.join(SERVER_BIN_NAME), vec![7u8; 512]).unwrap();
        fs::write(
            paths.models_dir.join(DEFAULT_MODEL_FILENAME),
            vec![8u8; 1024],
        )
        .unwrap();
        fs::write(paths.models_dir.join("sisa.part"), vec![9u8; 64]).unwrap();

        let db_paths = DbPaths::from_dir(&dir.0);
        assert!(db_paths.db_path.is_file());
        assert!(db_paths.salt_path.is_file());
        let db_size_before = fs::metadata(&db_paths.db_path).unwrap().len();

        let res = uninstall_managed_runtime_in_dir(&db_state, &proc_state, &dir.0).unwrap();
        assert_eq!(res.freed_bytes, 1600);
        assert!(!paths.root_dir.exists());
        assert!(!res.status.installed);
        assert!(!res.status.running);
        assert_eq!(res.status.disk_usage_bytes, 0);
        assert!(!res.status.has_incomplete_download);

        assert!(db_paths.db_path.is_file());
        assert!(db_paths.salt_path.is_file());
        assert_eq!(fs::metadata(&db_paths.db_path).unwrap().len(), db_size_before);
    }

    #[test]
    fn all_managed_runtime_commands_reject_when_db_locked() {
        let dir = TempDirGuard::new("locked_mgr");
        let locked_db = DbState::new();
        let proc_state = AiManagedProcessState::new();

        assert!(
            get_managed_status_in_dir(&locked_db, &proc_state, &dir.0)
                .unwrap_err()
                .contains("terkunci")
        );
        assert!(
            tauri::async_runtime::block_on(install_managed_runtime_in_dir(
                &locked_db,
                &proc_state,
                &dir.0,
                |_| {},
            ))
            .unwrap_err()
            .contains("terkunci")
        );
        assert!(
            cancel_managed_install_in_dir(&locked_db, &proc_state, &dir.0)
                .unwrap_err()
                .contains("terkunci")
        );
        assert!(
            tauri::async_runtime::block_on(start_managed_runtime_in_dir(
                &locked_db,
                &proc_state,
                &dir.0,
            ))
            .unwrap_err()
            .contains("terkunci")
        );
        assert!(
            stop_managed_runtime_in_dir(&locked_db, &proc_state, &dir.0)
                .unwrap_err()
                .contains("terkunci")
        );
        assert!(
            uninstall_managed_runtime_in_dir(&locked_db, &proc_state, &dir.0)
                .unwrap_err()
                .contains("terkunci")
        );
    }

    #[test]
    fn install_is_idempotent_when_already_installing_and_preserves_part() {
        let (dir, db_state) = setup_unlocked_db("idempotent_install");
        let proc_state = AiManagedProcessState::new();
        let paths = RuntimePaths::from_app_dir(&dir.0);
        fs::create_dir_all(&paths.models_dir).unwrap();
        let part_path = paths
            .models_dir
            .join(format!("{DEFAULT_MODEL_FILENAME}.part"));
        let partial_bytes = vec![0xABu8; 256];
        fs::write(&part_path, &partial_bytes).unwrap();

        proc_state.inner.installing.store(true, Ordering::SeqCst);
        proc_state.set_last_progress(Some(AiRuntimeProgress {
            stage: "downloading_model".to_string(),
            percent: Some(42),
            downloaded_bytes: 256,
            total_bytes: Some(600),
            message: "Mengunduh model...".to_string(),
        }));

        let status = tauri::async_runtime::block_on(install_managed_runtime_in_dir(
            &db_state,
            &proc_state,
            &dir.0,
            |_| {},
        ))
        .unwrap();

        assert!(status.installing);
        assert!(status.has_incomplete_download);
        assert_eq!(
            status.last_progress.as_ref().and_then(|p| p.percent),
            Some(42)
        );
        assert!(part_path.is_file());
        assert_eq!(fs::read(&part_path).unwrap(), partial_bytes);

        proc_state.inner.installing.store(false, Ordering::SeqCst);
    }

    #[test]
    fn range_resume_206_and_416_continue_part_and_verify_full_sha256() {
        let dir = TempDirGuard::new("range_resume_206");
        let full_payload = b"PART1-HEADER-BYTES||PART2-REMAINING-BYTES";
        let split_at = 18usize;
        let expected_sha = sha256_hex(full_payload);
        let total_len = full_payload.len();

        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let addr = server.server_addr().to_ip().unwrap();
        let url = format!("http://{}:{}/model.gguf", addr.ip(), addr.port());

        let srv_handle = std::thread::spawn(move || {
            // Request 1: 206 Partial Content dari offset 18
            if let Ok(req) = server.recv() {
                let range_val = req
                    .headers()
                    .iter()
                    .find(|h| h.field.equiv("Range"))
                    .map(|h| h.value.as_str().to_string());
                assert_eq!(range_val.as_deref(), Some("bytes=18-"));
                let rem = &full_payload[split_at..];
                let resp = tiny_http::Response::from_data(rem)
                    .with_status_code(206)
                    .with_header(
                        tiny_http::Header::from_bytes(
                            "Content-Range",
                            format!("bytes {split_at}-{}/{total_len}", total_len - 1),
                        )
                        .unwrap(),
                    );
                let _ = req.respond(resp);
            }
            // Request 2: 416 saat .part sudah utuh
            if let Ok(req) = server.recv() {
                let _ = req.respond(tiny_http::Response::empty(416));
            }
            // Request 3 & 4: 416 saat .part korup -> harus hapus .part & ulang bersih 200 OK
            if let Ok(req) = server.recv() {
                let _ = req.respond(tiny_http::Response::empty(416));
            }
            if let Ok(req) = server.recv() {
                let _ = req.respond(tiny_http::Response::from_data(full_payload.as_slice()));
            }
        });

        let client = build_download_http_client(5).unwrap();
        let dest = dir.0.join("models").join("resumed.gguf");
        let part = temp_part_path(&dest);
        fs::create_dir_all(dest.parent().unwrap()).unwrap();
        fs::write(&part, &full_payload[..split_at]).unwrap();
        let cancel = AtomicBool::new(false);

        let mut progress_events = Vec::new();
        let bytes = tauri::async_runtime::block_on(download_to_file_atomic(
            &client,
            &url,
            DownloadSpec {
                dest_path: &dest,
                expected_sha256: &expected_sha,
                stage: "downloading_model",
                label: "model resume",
            },
            &cancel,
            |p| progress_events.push(p),
        ))
        .unwrap();

        assert_eq!(bytes, total_len as u64);
        assert!(!part.exists());
        assert_eq!(fs::read(&dest).unwrap(), full_payload);
        assert!(progress_events.iter().any(|p| p.downloaded_bytes == split_at as u64
            && p.total_bytes == Some(total_len as u64)));
        assert_eq!(progress_events.last().and_then(|p| p.percent), Some(100));

        // Uji 416 saat .part sudah utuh dan lolos SHA-256
        let _ = fs::remove_file(&dest);
        fs::write(&part, full_payload.as_slice()).unwrap();
        let bytes_416_ok = tauri::async_runtime::block_on(download_to_file_atomic(
            &client,
            &url,
            DownloadSpec {
                dest_path: &dest,
                expected_sha256: &expected_sha,
                stage: "downloading_model",
                label: "model 416 valid",
            },
            &cancel,
            |_| {},
        ))
        .unwrap();
        assert_eq!(bytes_416_ok, total_len as u64);
        assert!(!part.exists());
        assert_eq!(fs::read(&dest).unwrap(), full_payload);

        // Uji 416 saat .part korup -> hapus .part dan ulangi bersih dari byte 0
        let _ = fs::remove_file(&dest);
        fs::write(&part, b"corrupted-oversized-part-data").unwrap();
        let bytes_416_retry = tauri::async_runtime::block_on(download_to_file_atomic(
            &client,
            &url,
            DownloadSpec {
                dest_path: &dest,
                expected_sha256: &expected_sha,
                stage: "downloading_model",
                label: "model 416 retry",
            },
            &cancel,
            |_| {},
        ))
        .unwrap();
        assert_eq!(bytes_416_retry, total_len as u64);
        assert!(!part.exists());
        assert_eq!(fs::read(&dest).unwrap(), full_payload);

        let _ = srv_handle.join();
    }

    #[test]
    fn part_preserved_on_network_error_and_removed_on_sha256_or_cancel() {
        let dir = TempDirGuard::new("part_lifecycle");
        let payload = b"0123456789abcdef";
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let addr = server.server_addr().to_ip().unwrap();
        let url = format!("http://{}:{}/file.bin", addr.ip(), addr.port());

        let srv_handle = std::thread::spawn(move || {
            // 1. Network error (HTTP 503) -> .part harus tetap ada
            if let Ok(req) = server.recv() {
                let _ = req.respond(tiny_http::Response::empty(503));
            }
            // 2. Payload penuh dengan hash salah -> .part harus dihapus
            if let Ok(req) = server.recv() {
                let _ = req.respond(tiny_http::Response::from_data(payload.as_slice()));
            }
        });

        let client = build_download_http_client(5).unwrap();
        let dest = dir.0.join("models").join("test.gguf");
        let part = temp_part_path(&dest);
        fs::create_dir_all(dest.parent().unwrap()).unwrap();
        fs::write(&part, b"partial-10").unwrap();
        let cancel = AtomicBool::new(false);

        // 1. Error jaringan mempertahankan .part
        let net_err = tauri::async_runtime::block_on(download_to_file_atomic(
            &client,
            &url,
            DownloadSpec {
                dest_path: &dest,
                expected_sha256: &sha256_hex(payload),
                stage: "downloading_model",
                label: "model jaringan",
            },
            &cancel,
            |_| {},
        ))
        .unwrap_err();
        assert!(matches!(net_err, DownloadFailure::NetworkOrIo(_)));
        assert!(part.is_file());
        assert_eq!(fs::read(&part).unwrap(), b"partial-10");

        // 2. Gagal SHA-256 langsung menghapus .part
        let wrong_sha = "f".repeat(64);
        let sha_err = tauri::async_runtime::block_on(download_to_file_atomic(
            &client,
            &url,
            DownloadSpec {
                dest_path: &dest,
                expected_sha256: &wrong_sha,
                stage: "downloading_model",
                label: "model sha",
            },
            &cancel,
            |_| {},
        ))
        .unwrap_err();
        assert!(matches!(sha_err, DownloadFailure::IntegrityFailed(_)));
        assert!(!part.exists());

        // 3. Pembatalan langsung menghapus .part
        fs::write(&part, b"partial-cancel").unwrap();
        cancel.store(true, Ordering::SeqCst);
        let cancel_err = tauri::async_runtime::block_on(download_to_file_atomic(
            &client,
            &url,
            DownloadSpec {
                dest_path: &dest,
                expected_sha256: &sha256_hex(payload),
                stage: "downloading_model",
                label: "model batal",
            },
            &cancel,
            |_| {},
        ))
        .unwrap_err();
        assert!(matches!(cancel_err, DownloadFailure::Cancelled(_)));
        assert!(!part.exists());

        let _ = srv_handle.join();
    }

    #[test]
    fn install_preserves_existing_gguf_and_completes_when_db_locked_without_autostart() {
        let (dir, db_state) = setup_unlocked_db("preserve_gguf_and_bg");
        let proc_state = AiManagedProcessState::new();
        let paths = RuntimePaths::from_app_dir(&dir.0);
        fs::create_dir_all(&paths.bin_dir).unwrap();
        fs::create_dir_all(&paths.models_dir).unwrap();

        let existing_model_bytes = b"existing-valid-gguf-content-must-not-be-deleted";
        let model_path = paths.models_dir.join(DEFAULT_MODEL_FILENAME);
        fs::write(&model_path, existing_model_bytes).unwrap();

        // Kasus A: bin dan gguf sudah ada -> tidak menghapus .gguf dan tidak mengunduh ulang
        fs::write(paths.bin_dir.join(SERVER_BIN_NAME), b"bin-data").unwrap();
        let status_existing = tauri::async_runtime::block_on(install_managed_runtime_in_dir(
            &db_state,
            &proc_state,
            &dir.0,
            |_| {},
        ))
        .unwrap();
        assert!(status_existing.installed);
        assert!(!status_existing.installing);
        assert_eq!(fs::read(&model_path).unwrap(), existing_model_bytes);

        // Kasus B: hanya .gguf yang ada, bin belum ada -> background task unduh zip,
        // brankas dikunci saat proses berjalan, .gguf tetap utuh, dan tidak auto-start.
        fs::remove_file(paths.bin_dir.join(SERVER_BIN_NAME)).unwrap();
        let zip_path = dir.0.join("runtime_test.zip");
        {
            let mut writer = ZipWriter::new(File::create(&zip_path).unwrap());
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            writer
                .start_file(format!("pkg/{SERVER_BIN_NAME}"), opts)
                .unwrap();
            writer.write_all(b"new-server-binary").unwrap();
            writer.finish().unwrap();
        }
        let zip_bytes = fs::read(&zip_path).unwrap();
        let zip_sha = sha256_hex(&zip_bytes);

        let srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let addr = srv.server_addr().to_ip().unwrap();
        let zip_url = format!("http://{}:{}/llama.zip", addr.ip(), addr.port());
        let srv_handle = std::thread::spawn(move || {
            if let Ok(req) = srv.recv() {
                std::thread::sleep(Duration::from_millis(60));
                let _ = req.respond(tiny_http::Response::from_data(zip_bytes));
            }
        });

        let sources = InstallSources {
            llama_urls: vec![zip_url],
            llama_sha256: zip_sha,
            model_urls: vec!["http://127.0.0.1:9/should-not-be-called".to_string()],
            model_sha256: "0".repeat(64),
        };

        let (start_status, handle) = tauri::async_runtime::block_on(
            install_managed_runtime_with_sources(&db_state, &proc_state, &dir.0, sources, |_| {}),
        )
        .unwrap();
        assert!(start_status.installing);
        assert!(start_status.last_progress.is_some());

        // Kunci brankas di tengah unduhan latar belakang
        {
            let mut guard = db_state.lock_conn().unwrap();
            crate::db::lock_slot(&mut guard);
        }

        if let Some(h) = handle {
            tauri::async_runtime::block_on(h).unwrap();
        }
        let _ = srv_handle.join();

        // Buka kunci kembali untuk memeriksa status akhir
        {
            let mut guard = db_state.lock_conn().unwrap();
            crate::db::unlock_with_paths(&mut guard, &DbPaths::from_dir(&dir.0), "123456".to_string())
                .unwrap();
        }

        let final_status = get_managed_status_in_dir(&db_state, &proc_state, &dir.0).unwrap();
        assert!(final_status.installed);
        assert!(!final_status.running);
        assert!(!final_status.installing);
        assert_eq!(
            final_status.last_progress.as_ref().map(|p| p.stage.as_str()),
            Some("ready")
        );
        assert!(final_status.last_install_error.is_none());
        assert_eq!(fs::read(&model_path).unwrap(), existing_model_bytes);
        assert_eq!(
            fs::read(paths.bin_dir.join(SERVER_BIN_NAME)).unwrap(),
            b"new-server-binary"
        );
    }

    #[test]
    fn managed_status_reports_installing_and_last_progress_accurately() {
        let (dir, db_state) = setup_unlocked_db("status_progress_sync");
        let proc_state = AiManagedProcessState::new();

        let (gate_tx, gate_rx) = std::sync::mpsc::channel::<()>();
        let srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let addr = srv.server_addr().to_ip().unwrap();
        let url = format!("http://{}:{}/llama.zip", addr.ip(), addr.port());

        let zip_path = dir.0.join("srv.zip");
        {
            let mut writer = ZipWriter::new(File::create(&zip_path).unwrap());
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            writer.start_file(SERVER_BIN_NAME, opts).unwrap();
            writer.write_all(b"bin-ok").unwrap();
            writer.finish().unwrap();
        }
        let zip_bytes = fs::read(&zip_path).unwrap();
        let zip_sha = sha256_hex(&zip_bytes);

        let srv_handle = std::thread::spawn(move || {
            if let Ok(req) = srv.recv() {
                let _ = gate_rx.recv_timeout(Duration::from_secs(3));
                let _ = req.respond(tiny_http::Response::from_data(zip_bytes));
            }
        });

        let paths = RuntimePaths::from_app_dir(&dir.0);
        fs::create_dir_all(&paths.models_dir).unwrap();
        fs::write(paths.models_dir.join(DEFAULT_MODEL_FILENAME), b"gguf-ok").unwrap();

        let sources = InstallSources {
            llama_urls: vec![url],
            llama_sha256: zip_sha,
            model_urls: vec!["http://127.0.0.1:9/unused".to_string()],
            model_sha256: "0".repeat(64),
        };

        let (initial, handle) = tauri::async_runtime::block_on(
            install_managed_runtime_with_sources(&db_state, &proc_state, &dir.0, sources, |_| {}),
        )
        .unwrap();
        assert!(initial.installing);
        assert_eq!(
            initial.last_progress.as_ref().map(|p| p.stage.as_str()),
            Some("resolving")
        );

        let mid = get_managed_status_in_dir(&db_state, &proc_state, &dir.0).unwrap();
        assert!(mid.installing);
        assert!(mid.last_progress.is_some());

        let _ = gate_tx.send(());
        if let Some(h) = handle {
            tauri::async_runtime::block_on(h).unwrap();
        }
        let _ = srv_handle.join();

        let done = get_managed_status_in_dir(&db_state, &proc_state, &dir.0).unwrap();
        assert!(!done.installing);
        assert!(done.installed);
        assert_eq!(
            done.last_progress.as_ref().map(|p| p.stage.as_str()),
            Some("ready")
        );
        assert!(done.last_install_error.is_none());
    }
}
