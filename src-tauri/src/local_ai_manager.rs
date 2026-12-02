use std::fs::{self, File};
use std::io::{BufWriter, Read as _, Write as _};
use std::net::TcpListener;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use zip::ZipArchive;

use crate::db::DbState;
use crate::gdrive::read_response_text_capped;
use crate::local_ai::ensure_db_unlocked;

const GITHUB_LATEST_RELEASE_URL: &str =
    "https://api.github.com/repos/ggml-org/llama.cpp/releases/latest";
const MODEL_DOWNLOAD_URL: &str =
    "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf";
const DEFAULT_MODEL_FILENAME: &str = "qwen2.5-1.5b-instruct-q4_k_m.gguf";
const PREFERRED_PORT: u16 = 8080;
const HEALTH_TIMEOUT: Duration = Duration::from_secs(30);
const HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(300);
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(180);
const MAX_GITHUB_JSON_BYTES: usize = 2 * 1024 * 1024;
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
}

#[derive(Default)]
pub struct AiManagedProcessState {
    inner: Mutex<ManagedProcessSlot>,
    cancel_install: Arc<AtomicBool>,
    installing: AtomicBool,
}

impl AiManagedProcessState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn stop_sync(&self) -> Result<(), String> {
        let mut guard = self
            .inner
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
        Ok(())
    }

    fn active_process_info(&self) -> Result<Option<(u16, Option<String>)>, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Kunci internal proses AI tidak tersedia.".to_string())?;
        let still_running = match guard.child.as_mut() {
            Some(child) => matches!(child.try_wait(), Ok(None)),
            None => false,
        };
        if !still_running {
            guard.child = None;
            guard.port = None;
            guard.model_name = None;
            return Ok(None);
        }
        Ok(guard.port.map(|p| (p, guard.model_name.clone())))
    }

    fn is_installing(&self) -> bool {
        self.installing.load(Ordering::SeqCst)
    }

    pub fn cancel_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.cancel_install)
    }
}

impl Drop for AiManagedProcessState {
    fn drop(&mut self) {
        let _ = self.stop_sync();
    }
}

struct InstallGuard<'a>(&'a AtomicBool);
impl Drop for InstallGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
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

#[derive(Deserialize)]
struct GithubReleaseResponse {
    #[serde(default)]
    assets: Vec<GithubReleaseAsset>,
}

#[derive(Deserialize)]
struct GithubReleaseAsset {
    name: String,
    browser_download_url: String,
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

fn find_server_binary_in(dir: &Path, depth: usize) -> Option<PathBuf> {
    if !dir.is_dir() || depth > 3 {
        return None;
    }
    let direct = dir.join(SERVER_BIN_NAME);
    if direct.is_file() {
        return Some(direct);
    }
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir()
            && let Some(found) = find_server_binary_in(&path, depth + 1)
        {
            return Some(found);
        }
    }
    None
}

fn find_installed_model(models_dir: &Path) -> Option<PathBuf> {
    if !models_dir.is_dir() {
        return None;
    }
    let preferred = models_dir.join(DEFAULT_MODEL_FILENAME);
    if preferred.is_file() {
        return Some(preferred);
    }
    let entries = fs::read_dir(models_dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file()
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
                    if path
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

        let target_path = canon_dest.join(&rel_path);
        if !target_path.starts_with(&canon_dest) {
            return Err("Target ekstraksi ZIP keluar dari direktori runtime.".to_string());
        }

        if entry.is_dir() {
            fs::create_dir_all(&target_path)
                .map_err(|err| format!("Gagal membuat subdirektori runtime: {err}"))?;
            continue;
        }

        if let Some(parent) = target_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| format!("Gagal menyiapkan folder berkas runtime: {err}"))?;
            let canon_parent = fs::canonicalize(parent)
                .map_err(|err| format!("Gagal memverifikasi folder induk runtime: {err}"))?;
            if !canon_parent.starts_with(&canon_dest) {
                return Err("Folder induk target ekstraksi keluar dari direktori runtime.".to_string());
            }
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

pub async fn download_to_file_atomic<F>(
    client: &reqwest::Client,
    url: &str,
    dest_path: &Path,
    stage: &str,
    label: &str,
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<u64, String>
where
    F: FnMut(AiRuntimeProgress),
{
    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Gagal menyiapkan direktori unduhan: {err}"))?;
    }

    let part_path = temp_part_path(dest_path);
    let _ = fs::remove_file(&part_path);

    let result: Result<u64, String> = async {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err("Unduhan dibatalkan oleh pengguna.".to_string());
        }

        let mut resp = client
            .get(url)
            .send()
            .await
            .map_err(|err| format!("Gagal mengunduh {label}: {err}"))?;
        if !resp.status().is_success() {
            return Err(format!(
                "Gagal mengunduh {label} (HTTP {}).",
                resp.status().as_u16()
            ));
        }

        let total_bytes = resp.content_length();
        let file = File::create(&part_path)
            .map_err(|err| format!("Gagal membuat berkas sementara .part: {err}"))?;
        let mut writer = BufWriter::new(file);
        let mut downloaded_bytes = 0u64;
        let mut last_emit = Instant::now();

        on_progress(AiRuntimeProgress {
            stage: stage.to_string(),
            percent: calc_percent(0, total_bytes),
            downloaded_bytes: 0,
            total_bytes,
            message: format!("Mengunduh {label}..."),
        });

        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|err| format!("Koneksi terputus saat mengunduh {label}: {err}"))?
        {
            if cancel_flag.load(Ordering::SeqCst) {
                return Err("Unduhan dibatalkan oleh pengguna.".to_string());
            }
            writer
                .write_all(&chunk)
                .map_err(|err| format!("Gagal menulis data {label} ke disk: {err}"))?;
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

        writer
            .flush()
            .map_err(|err| format!("Gagal flush berkas sementara {label}: {err}"))?;
        let inner_file = writer
            .into_inner()
            .map_err(|err| format!("Gagal menutup buffer berkas {label}: {err}"))?;
        inner_file
            .sync_all()
            .map_err(|err| format!("Gagal menyinkronkan berkas {label} ke disk: {err}"))?;
        drop(inner_file);

        if downloaded_bytes == 0 {
            return Err(format!("Berkas {label} kosong (0 byte)."));
        }
        if let Some(expected) = total_bytes
            && downloaded_bytes != expected
        {
            return Err(format!(
                "Ukuran unduhan {label} tidak cocok ({downloaded_bytes} dari {expected} byte)."
            ));
        }

        if dest_path.exists() {
            fs::remove_file(dest_path)
                .map_err(|err| format!("Gagal mengganti berkas lama {label}: {err}"))?;
        }
        fs::rename(&part_path, dest_path)
            .map_err(|err| format!("Gagal memindahkan berkas {label} ke lokasi final: {err}"))?;

        on_progress(AiRuntimeProgress {
            stage: stage.to_string(),
            percent: Some(100),
            downloaded_bytes,
            total_bytes: total_bytes.or(Some(downloaded_bytes)),
            message: format!("Unduhan {label} selesai."),
        });
        Ok(downloaded_bytes)
    }
    .await;

    if result.is_err() {
        let _ = fs::remove_file(&part_path);
    }
    result
}

fn build_download_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .connect_timeout(Duration::from_secs(15))
        .user_agent("SI-Guru-BK-Desktop/0.4.0")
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
    let bin_exists = find_server_binary_in(&paths.bin_dir, 0).is_some();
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
                .and_then(|p| p.file_name())
                .and_then(|n| n.to_str())
                .map(ToString::to_string)
        });

    Ok(AiManagedStatus {
        installed: bin_exists && model_path.is_some(),
        running,
        base_url,
        model_name,
        disk_usage_bytes,
        has_incomplete_download,
    })
}

async fn resolve_latest_llama_win_asset(
    client: &reqwest::Client,
    release_api_url: &str,
) -> Result<(String, String), String> {
    let resp = client
        .get(release_api_url)
        .send()
        .await
        .map_err(|err| format!("Gagal memeriksa rilis llama.cpp di GitHub: {err}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "GitHub API mengembalikan status HTTP {}.",
            resp.status().as_u16()
        ));
    }
    let body = read_response_text_capped(
        resp,
        MAX_GITHUB_JSON_BYTES,
        "Gagal membaca metadata rilis llama.cpp.",
        "Metadata rilis llama.cpp terlalu besar.",
    )
    .await?;
    let parsed: GithubReleaseResponse = serde_json::from_str(&body)
        .map_err(|_| "Format metadata rilis GitHub llama.cpp tidak valid.".to_string())?;
    let asset = parsed
        .assets
        .into_iter()
        .find(|a| {
            let lower = a.name.to_ascii_lowercase();
            lower.contains("bin-win-cpu-x64") && lower.ends_with(".zip")
        })
        .ok_or_else(|| {
            "Aset Windows CPU x64 (bin-win-cpu-x64.zip) tidak ditemukan pada rilis terbaru llama.cpp."
                .to_string()
        })?;
    Ok((asset.name, asset.browser_download_url))
}

pub async fn install_managed_runtime_in_dir<F>(
    db_state: &DbState,
    proc_state: &AiManagedProcessState,
    app_dir: &Path,
    mut on_progress: F,
) -> Result<AiManagedStatus, String>
where
    F: FnMut(AiRuntimeProgress),
{
    ensure_db_unlocked(db_state)?;
    if proc_state.active_process_info()?.is_some() {
        return Err(
            "Hentikan server AI lokal terlebih dahulu sebelum memasang atau memperbarui runtime."
                .to_string(),
        );
    }
    if proc_state
        .installing
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("Proses pengunduhan runtime AI lokal sedang berjalan.".to_string());
    }
    let _install_guard = InstallGuard(&proc_state.installing);
    proc_state.cancel_install.store(false, Ordering::SeqCst);

    let paths = RuntimePaths::from_app_dir(app_dir);
    fs::create_dir_all(&paths.bin_dir)
        .map_err(|err| format!("Gagal menyiapkan folder bin runtime AI: {err}"))?;
    fs::create_dir_all(&paths.models_dir)
        .map_err(|err| format!("Gagal menyiapkan folder model AI: {err}"))?;

    let client = build_download_http_client(1800)?;

    on_progress(AiRuntimeProgress {
        stage: "resolving".to_string(),
        percent: None,
        downloaded_bytes: 0,
        total_bytes: None,
        message: "Mencari rilis terbaru llama-server (Windows CPU x64)...".to_string(),
    });

    if find_server_binary_in(&paths.bin_dir, 0).is_none() {
        let (asset_name, asset_url) =
            resolve_latest_llama_win_asset(&client, GITHUB_LATEST_RELEASE_URL).await?;
        let zip_dest = paths.bin_dir.join(&asset_name);

        download_to_file_atomic(
            &client,
            &asset_url,
            &zip_dest,
            "downloading_runtime",
            "llama-server",
            &proc_state.cancel_install,
            &mut on_progress,
        )
        .await?;

        on_progress(AiRuntimeProgress {
            stage: "extracting".to_string(),
            percent: None,
            downloaded_bytes: 0,
            total_bytes: None,
            message: "Mengekstrak biner llama-server ke folder lokal...".to_string(),
        });

        let extract_res = extract_zip_safely(&zip_dest, &paths.bin_dir);
        let _ = fs::remove_file(&zip_dest);
        extract_res?;

        if find_server_binary_in(&paths.bin_dir, 0).is_none() {
            return Err(
                "Ekstraksi selesai, tetapi berkas llama-server tidak ditemukan di arsip."
                    .to_string(),
            );
        }
    }

    let model_dest = paths.models_dir.join(DEFAULT_MODEL_FILENAME);
    if !model_dest.is_file() {
        download_to_file_atomic(
            &client,
            MODEL_DOWNLOAD_URL,
            &model_dest,
            "downloading_model",
            "model Qwen2.5-1.5B (Q4_K_M)",
            &proc_state.cancel_install,
            &mut on_progress,
        )
        .await?;
    }

    on_progress(AiRuntimeProgress {
        stage: "ready".to_string(),
        percent: Some(100),
        downloaded_bytes: 0,
        total_bytes: None,
        message: "Runtime dan model AI lokal siap digunakan.".to_string(),
    });

    get_managed_status_in_dir(db_state, proc_state, app_dir)
}

pub fn cancel_managed_install_in_dir(
    db_state: &DbState,
    proc_state: &AiManagedProcessState,
    app_dir: &Path,
) -> Result<(), String> {
    ensure_db_unlocked(db_state)?;
    proc_state.cancel_install.store(true, Ordering::SeqCst);
    if !proc_state.is_installing() {
        let paths = RuntimePaths::from_app_dir(app_dir);
        remove_part_files_in(&paths.root_dir);
    }
    Ok(())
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
    let bin_path = find_server_binary_in(&paths.bin_dir, 0).ok_or_else(|| {
        "Runtime llama-server belum terpasang. Unduh runtime AI terlebih dahulu.".to_string()
    })?;
    let model_path = find_installed_model(&paths.models_dir).ok_or_else(|| {
        "Berkas model .gguf belum terpasang. Unduh model AI terlebih dahulu.".to_string()
    })?;

    let port = find_available_loopback_port(PREFERRED_PORT)?;
    let model_name = model_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(DEFAULT_MODEL_FILENAME)
        .to_string();

    let mut cmd = Command::new(&bin_path);
    cmd.arg("-m")
        .arg(&model_path)
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(port.to_string())
        .arg("-c")
        .arg("4096")
        .current_dir(bin_path.parent().unwrap_or(&paths.bin_dir))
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
            .lock()
            .map_err(|_| "Kunci internal proses AI tidak tersedia.".to_string())?;
        guard.child = Some(child);
        guard.port = Some(port);
        guard.model_name = Some(model_name);
    }

    let health_client = build_loopback_health_client()?;
    let health_url = format!("http://127.0.0.1:{port}/v1/models");
    let started_at = Instant::now();

    loop {
        if proc_state.active_process_info()?.is_none() {
            return Err("Proses llama-server berhenti sebelum siap menerima permintaan.".to_string());
        }

        if let Ok(resp) = health_client.get(&health_url).send().await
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
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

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

    #[test]
    fn initial_status_and_disk_usage_calculation() {
        let (dir, db_state) = setup_unlocked_db("status_usage");
        let proc_state = AiManagedProcessState::new();

        let initial = get_managed_status_in_dir(&db_state, &proc_state, &dir.0).unwrap();
        assert!(!initial.installed);
        assert!(!initial.running);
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
        assert_eq!(ready.model_name.as_deref(), Some(DEFAULT_MODEL_FILENAME));
    }

    #[test]
    fn zip_slip_protection_and_part_cleanup_on_failed_or_cancelled_download() {
        let dir = TempDirGuard::new("zip_and_part");
        let evil_zip = dir.0.join("evil.zip");
        {
            let mut writer = ZipWriter::new(File::create(&evil_zip).unwrap());
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            writer.start_file("../escape.txt", opts).unwrap();
            writer.write_all(b"evil").unwrap();
            writer.finish().unwrap();
        }
        let extract_dir = dir.0.join("extract");
        let err = extract_zip_safely(&evil_zip, &extract_dir).unwrap_err();
        assert!(err.contains("zip-slip") || err.contains("tidak aman"));
        assert!(!dir.0.join("escape.txt").exists());

        // Simulasikan unduhan terputus (Content-Length 1000 tapi hanya 10 byte lalu EOF)
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let url = format!("http://{}:{}/model.gguf", addr.ip(), addr.port());

        let handle = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut req_buf = [0u8; 512];
                let _ = stream.read(&mut req_buf);
                let _ = stream.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\nConnection: close\r\n\r\n0123456789",
                );
                let _ = stream.flush();
            }
        });

        let client = build_download_http_client(5).unwrap();
        let dest_model = dir.0.join("models").join("model.gguf");
        let part_file = temp_part_path(&dest_model);
        let cancel_flag = AtomicBool::new(false);

        let fail_res = tauri::async_runtime::block_on(download_to_file_atomic(
            &client,
            &url,
            &dest_model,
            "downloading_model",
            "model uji",
            &cancel_flag,
            |_| {},
        ));
        assert!(fail_res.is_err());
        assert!(!part_file.exists());
        assert!(!dest_model.exists());
        let _ = handle.join();

        // Uji pembatalan aktif -> tidak meninggalkan .part
        cancel_flag.store(true, Ordering::SeqCst);
        let cancel_res = tauri::async_runtime::block_on(download_to_file_atomic(
            &client,
            &url,
            &dest_model,
            "downloading_model",
            "model uji",
            &cancel_flag,
            |_| {},
        ));
        assert!(cancel_res.unwrap_err().contains("dibatalkan"));
        assert!(!part_file.exists());
        assert!(!dest_model.exists());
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

        // Database & salt brankas tetap utuh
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
}
