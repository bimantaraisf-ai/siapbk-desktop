use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use tiny_http::{Header, Response, Server, StatusCode};
use tauri::async_runtime::{Mutex as AsyncMutex, spawn_blocking};
use url::Url;
use zeroize::{Zeroize as _, Zeroizing};

use crate::backup::{
    BackupManifest, MAX_DB_ARCHIVE_BYTES, TempDirGuard, create_backup_archive,
    format_utc_filename_stamp, format_utc_iso, inspect_backup_archive, now_unix_secs,
};
use crate::db::{DbPaths, DbState};
use crate::local_ai::ensure_db_unlocked;

const GOOGLE_AUTH_ENDPOINT: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT: &str = "https://oauth2.googleapis.com/token";
pub(crate) const GOOGLE_REVOKE_ENDPOINT: &str = "https://oauth2.googleapis.com/revoke";
const GOOGLE_DRIVE_FILES_ENDPOINT: &str = "https://www.googleapis.com/drive/v3/files";
const GOOGLE_DRIVE_UPLOAD_ENDPOINT: &str = "https://www.googleapis.com/upload/drive/v3/files";
const GOOGLE_DRIVE_ABOUT_ENDPOINT: &str = "https://www.googleapis.com/drive/v3/about";
const DRIVE_FILE_SCOPE: &str = "https://www.googleapis.com/auth/drive.file";
const BACKUP_FOLDER_NAME: &str = "SI Guru BK Backup";
const MAX_BACKUP_VERSIONS: usize = 5;
const PLACEHOLDER_CLIENT_ID: &str = "your-google-desktop-client-id.apps.googleusercontent.com";
const TOKEN_FILE_NAME: &str = "sigurubk.gdrive.bin";
const STATE_FILE_NAME: &str = "sigurubk.gdrive.state.json";
const RESTORE_STAGING_NAME: &str = ".sigurubk_restore_staging.sigurubk";

#[derive(Clone)]
pub struct GoogleOAuthConfig {
    pub client_id: String,
    pub client_secret: Option<Zeroizing<String>>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GdrivePrefs {
    pub auto_backup_enabled: bool,
    pub folder_id: Option<String>,
    pub account_email: Option<String>,
    pub account_name: Option<String>,
    pub last_backup_at: Option<String>,
    pub last_backup_name: Option<String>,
    pub last_backup_epoch: u64,
    pub last_status: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredTokens {
    pub(crate) refresh_token: String,
    pub(crate) access_token: String,
    pub(crate) expires_at_epoch: u64,
}

impl Drop for StoredTokens {
    fn drop(&mut self) {
        self.refresh_token.zeroize();
        self.access_token.zeroize();
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdriveStatus {
    pub client_configured: bool,
    pub connected: bool,
    pub auto_backup_enabled: bool,
    pub account_email: String,
    pub account_name: String,
    pub last_backup_at: String,
    pub last_backup_name: String,
    pub last_status: String,
    pub backup_in_progress: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveBackupItem {
    pub id: String,
    pub name: String,
    pub size_bytes: u64,
    pub created_time: String,
    pub modified_time: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedDriveRestore {
    pub staging_path: String,
    pub file_name: String,
    pub manifest: BackupManifest,
}

pub struct GdriveState {
    prefs_lock: Mutex<()>,
    op_lock: Arc<AsyncMutex<()>>,
    backup_in_progress: AtomicBool,
    dirty: AtomicBool,
    last_change_epoch: AtomicU64,
    pub(crate) stop_flag: Arc<AtomicBool>,
}

impl Default for GdriveState {
    fn default() -> Self {
        Self::new()
    }
}

impl GdriveState {
    pub fn new() -> Self {
        Self {
            prefs_lock: Mutex::new(()),
            op_lock: Arc::new(AsyncMutex::new(())),
            backup_in_progress: AtomicBool::new(false),
            dirty: AtomicBool::new(false),
            last_change_epoch: AtomicU64::new(0),
            stop_flag: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn mark_dirty(&self) {
        self.dirty.store(true, Ordering::SeqCst);
        self.last_change_epoch
            .store(now_unix_secs(), Ordering::SeqCst);
    }

    pub fn clear_dirty(&self) {
        self.dirty.store(false, Ordering::SeqCst);
    }

    pub fn is_dirty(&self) -> bool {
        self.dirty.load(Ordering::SeqCst)
    }

    pub fn last_change_epoch(&self) -> u64 {
        self.last_change_epoch.load(Ordering::SeqCst)
    }

    pub fn signal_stop(&self) {
        self.stop_flag.store(true, Ordering::SeqCst);
    }

    pub fn is_stopped(&self) -> bool {
        self.stop_flag.load(Ordering::SeqCst)
    }
}

fn token_file_path(app_dir: &Path) -> PathBuf {
    app_dir.join(TOKEN_FILE_NAME)
}

fn state_file_path(app_dir: &Path) -> PathBuf {
    app_dir.join(STATE_FILE_NAME)
}

pub fn restore_staging_path(app_dir: &Path) -> PathBuf {
    app_dir.join(RESTORE_STAGING_NAME)
}

fn parse_dotenv_line(line: &str) -> Option<(String, String)> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    let clean = trimmed.strip_prefix("export ").unwrap_or(trimmed).trim();
    let (k, v) = clean.split_once('=')?;
    let key = k.trim().to_string();
    let mut val = v.trim().to_string();
    if val.len() >= 2
        && ((val.starts_with('"') && val.ends_with('"'))
            || (val.starts_with('\'') && val.ends_with('\'')))
    {
        val = val[1..val.len() - 1].to_string();
    }
    Some((key, val))
}

fn load_env_pairs_from_file(path: &Path, client_id: &mut Option<String>, client_secret: &mut Option<Zeroizing<String>>) {
    let Ok(raw) = fs::read_to_string(path) else {
        return;
    };
    for line in raw.lines() {
        let Some((key, val)) = parse_dotenv_line(line) else {
            continue;
        };
        if key == "GOOGLE_CLIENT_ID" && client_id.is_none() && is_valid_client_id(&val) {
            *client_id = Some(val);
        } else if key == "GOOGLE_CLIENT_SECRET" && client_secret.is_none() && !val.trim().is_empty()
        {
            *client_secret = Some(Zeroizing::new(val));
        }
    }
}

fn is_valid_client_id(val: &str) -> bool {
    let trimmed = val.trim();
    !trimmed.is_empty() && trimmed != PLACEHOLDER_CLIENT_ID
}

fn resolve_google_oauth_config_with(
    env_id: Option<String>,
    env_secret: Option<String>,
    dotenv_candidates: &[PathBuf],
    embedded_id: Option<&str>,
    embedded_secret: Option<&str>,
) -> Option<GoogleOAuthConfig> {
    let mut client_id = env_id.filter(|v| is_valid_client_id(v));
    let mut client_secret = env_secret
        .filter(|v| !v.trim().is_empty())
        .map(Zeroizing::new);

    for path in dotenv_candidates {
        if client_id.is_some() && client_secret.is_some() {
            break;
        }
        load_env_pairs_from_file(path, &mut client_id, &mut client_secret);
    }

    let valid_embedded_id = embedded_id.map(str::trim).filter(|v| is_valid_client_id(v));
    let id_from_runtime = client_id.is_some();
    if client_id.is_none() {
        client_id = valid_embedded_id.map(str::to_string);
    }
    // Jangan pasang client_secret tertanam jika client_id berasal dari override runtime yang berbeda.
    if client_secret.is_none()
        && let Some(sec) = embedded_secret.map(str::trim).filter(|v| !v.is_empty())
        && (!id_from_runtime || client_id.as_deref().map(str::trim) == valid_embedded_id)
    {
        client_secret = Some(Zeroizing::new(sec.to_string()));
    }

    client_id.map(|id| GoogleOAuthConfig {
        client_id: id.trim().to_string(),
        client_secret,
    })
}

pub fn read_google_oauth_config(app_dir: &Path) -> Option<GoogleOAuthConfig> {
    let mut candidates = vec![app_dir.join(".env")];
    if let Ok(exe) = std::env::current_exe()
        && let Some(exe_dir) = exe.parent()
    {
        candidates.push(exe_dir.join(".env"));
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join(".env"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join(".env"));
        }
    }

    resolve_google_oauth_config_with(
        std::env::var("GOOGLE_CLIENT_ID").ok(),
        std::env::var("GOOGLE_CLIENT_SECRET").ok(),
        &candidates,
        option_env!("GOOGLE_CLIENT_ID"),
        option_env!("GOOGLE_CLIENT_SECRET"),
    )
}

#[cfg(target_os = "windows")]
pub(crate) fn protect_bytes(plain: &[u8]) -> Result<Vec<u8>, String> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData,
    };

    let input = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(plain.len()).map_err(|_| "Data token terlalu besar.".to_string())?,
        pbData: plain.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    let ok = unsafe {
        CryptProtectData(
            &input,
            null(),
            null(),
            null(),
            null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 || output.pbData.is_null() {
        return Err("Gagal mengenkripsi token Google Drive dengan Windows DPAPI.".to_string());
    }
    let slice = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) };
    let protected = slice.to_vec();
    unsafe {
        LocalFree(output.pbData.cast());
    }
    Ok(protected)
}

#[cfg(target_os = "windows")]
pub(crate) fn unprotect_bytes(cipher: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptUnprotectData,
    };

    let input = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(cipher.len())
            .map_err(|_| "Berkas token Google Drive tidak valid.".to_string())?,
        pbData: cipher.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    let ok = unsafe {
        CryptUnprotectData(
            &input,
            null_mut(),
            null(),
            null(),
            null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 || output.pbData.is_null() {
        return Err("Gagal mendekripsi token Google Drive tersimpan.".to_string());
    }
    let slice = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) };
    let mut plain = Zeroizing::new(slice.to_vec());
    unsafe {
        // Bersihkan buffer DPAPI sebelum dilepas ke OS.
        std::ptr::write_bytes(output.pbData, 0, output.cbData as usize);
        LocalFree(output.pbData.cast());
    }
    if plain.is_empty() {
        plain.zeroize();
        return Err("Token Google Drive tersimpan kosong.".to_string());
    }
    Ok(plain)
}

// shortcut: fallback non-Windows menyimpan byte mentah; target utama aplikasi adalah Windows MSVC (DPAPI).
#[cfg(not(target_os = "windows"))]
pub(crate) fn protect_bytes(plain: &[u8]) -> Result<Vec<u8>, String> {
    Ok(plain.to_vec())
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn unprotect_bytes(cipher: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
    Ok(Zeroizing::new(cipher.to_vec()))
}

fn read_prefs_locked(app_dir: &Path) -> GdrivePrefs {
    let path = state_file_path(app_dir);
    fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<GdrivePrefs>(&bytes).ok())
        .unwrap_or_default()
}

fn write_prefs_locked(app_dir: &Path, prefs: &GdrivePrefs) -> Result<(), String> {
    let path = state_file_path(app_dir);
    let tmp = app_dir.join(format!("{STATE_FILE_NAME}.tmp"));
    let data = serde_json::to_vec_pretty(prefs)
        .map_err(|_| "Gagal menyimpan preferensi Google Drive.".to_string())?;
    fs::write(&tmp, data).map_err(|_| "Gagal menulis preferensi Google Drive.".to_string())?;
    if path.exists() {
        let _ = fs::remove_file(&path);
    }
    fs::rename(&tmp, &path).map_err(|_| {
        let _ = fs::remove_file(&tmp);
        "Gagal memperbarui preferensi Google Drive.".to_string()
    })
}

fn save_tokens_locked(app_dir: &Path, tokens: &StoredTokens) -> Result<(), String> {
    let raw = Zeroizing::new(
        serde_json::to_vec(tokens)
            .map_err(|_| "Gagal menyandikan token Google Drive.".to_string())?,
    );
    let protected = protect_bytes(&raw)?;
    let path = token_file_path(app_dir);
    let tmp = app_dir.join(format!("{TOKEN_FILE_NAME}.tmp"));
    fs::write(&tmp, &protected).map_err(|_| "Gagal menulis berkas token aman.".to_string())?;
    if path.exists() {
        let _ = fs::remove_file(&path);
    }
    fs::rename(&tmp, &path).map_err(|_| {
        let _ = fs::remove_file(&tmp);
        "Gagal menyimpan berkas token Google Drive.".to_string()
    })
}

fn load_tokens_locked(app_dir: &Path) -> Result<Option<StoredTokens>, String> {
    let path = token_file_path(app_dir);
    if !path.exists() {
        return Ok(None);
    }
    let cipher =
        fs::read(&path).map_err(|_| "Gagal membaca berkas token Google Drive.".to_string())?;
    let plain = unprotect_bytes(&cipher)?;
    let parsed = serde_json::from_slice::<StoredTokens>(&plain)
        .map_err(|_| "Format token Google Drive tersimpan rusak.".to_string())?;
    if parsed.refresh_token.trim().is_empty() {
        return Ok(None);
    }
    Ok(Some(parsed))
}

fn clear_tokens_locked(app_dir: &Path) {
    let _ = fs::remove_file(token_file_path(app_dir));
}

impl GdriveState {
    pub fn read_prefs(&self, app_dir: &Path) -> GdrivePrefs {
        let _guard = self.prefs_lock.lock();
        read_prefs_locked(app_dir)
    }

    pub fn has_saved_token(&self, app_dir: &Path) -> bool {
        let _guard = self.prefs_lock.lock();
        matches!(load_tokens_locked(app_dir), Ok(Some(_)))
    }

    pub fn status(&self, app_dir: &Path) -> GdriveStatus {
        let client_configured = read_google_oauth_config(app_dir).is_some();
        let _guard = self.prefs_lock.lock();
        let prefs = read_prefs_locked(app_dir);
        let connected = matches!(load_tokens_locked(app_dir), Ok(Some(_)));
        GdriveStatus {
            client_configured,
            connected,
            auto_backup_enabled: prefs.auto_backup_enabled,
            account_email: prefs.account_email.unwrap_or_default(),
            account_name: prefs.account_name.unwrap_or_default(),
            last_backup_at: prefs.last_backup_at.unwrap_or_default(),
            last_backup_name: prefs.last_backup_name.unwrap_or_default(),
            last_status: prefs.last_status.unwrap_or_default(),
            backup_in_progress: self.backup_in_progress.load(Ordering::SeqCst),
        }
    }

    pub fn status_when_unlocked(
        &self,
        db_state: &DbState,
        app_dir: &Path,
    ) -> Result<GdriveStatus, String> {
        ensure_db_unlocked(db_state)?;
        if db_state.is_demo_mode() {
            return Err("Status Google Drive dinonaktifkan saat Mode Demo aktif.".to_string());
        }
        Ok(self.status(app_dir))
    }

    pub fn set_auto_backup(&self, app_dir: &Path, enabled: bool) -> Result<GdriveStatus, String> {
        {
            let _guard = self.prefs_lock.lock();
            let mut prefs = read_prefs_locked(app_dir);
            prefs.auto_backup_enabled = enabled;
            write_prefs_locked(app_dir, &prefs)?;
        }
        Ok(self.status(app_dir))
    }

    pub fn set_auto_backup_when_unlocked(
        &self,
        db_state: &DbState,
        app_dir: &Path,
        enabled: bool,
    ) -> Result<GdriveStatus, String> {
        ensure_db_unlocked(db_state)?;
        if db_state.is_demo_mode() {
            return Err("Mode Demo aktif: pengaturan cadangan Google Drive dinonaktifkan agar data asli sekolah tetap aman.".to_string());
        }
        self.set_auto_backup(app_dir, enabled)
    }

    fn update_prefs<F: FnOnce(&mut GdrivePrefs)>(&self, app_dir: &Path, f: F) {
        let _guard = self.prefs_lock.lock();
        let mut prefs = read_prefs_locked(app_dir);
        f(&mut prefs);
        let _ = write_prefs_locked(app_dir, &prefs);
    }
}

fn generate_pkce_and_state() -> Result<(Zeroizing<String>, String, String), String> {
    let mut verifier_raw = Zeroizing::new([0u8; 32]);
    getrandom::fill(verifier_raw.as_mut())
        .map_err(|_| "Gagal membuat acak PKCE dari sistem operasi.".to_string())?;
    let verifier = Zeroizing::new(URL_SAFE_NO_PAD.encode(*verifier_raw));
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));

    let mut state_raw = [0u8; 16];
    getrandom::fill(&mut state_raw)
        .map_err(|_| "Gagal membuat state OAuth dari sistem operasi.".to_string())?;
    let state = URL_SAFE_NO_PAD.encode(state_raw);
    Ok((verifier, challenge, state))
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.bytes().zip(b.bytes()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub(crate) fn build_google_auth_url_with_scope(
    client_id: &str,
    redirect_uri: &str,
    scope: &str,
    code_challenge: &str,
    state: &str,
) -> Result<String, String> {
    Url::parse_with_params(
        GOOGLE_AUTH_ENDPOINT,
        &[
            ("client_id", client_id),
            ("redirect_uri", redirect_uri),
            ("response_type", "code"),
            ("scope", scope),
            ("code_challenge", code_challenge),
            ("code_challenge_method", "S256"),
            ("state", state),
            ("access_type", "offline"),
            ("prompt", "consent"),
        ],
    )
    .map(|u| u.to_string())
    .map_err(|_| "Gagal menyusun URL otentikasi Google.".to_string())
}

#[cfg(test)]
fn build_google_auth_url(
    client_id: &str,
    redirect_uri: &str,
    code_challenge: &str,
    state: &str,
) -> Result<String, String> {
    build_google_auth_url_with_scope(client_id, redirect_uri, DRIVE_FILE_SCOPE, code_challenge, state)
}

fn parse_oauth_callback_request(
    port: u16,
    req_path_and_query: &str,
    expected_state: &str,
) -> Result<Zeroizing<String>, String> {
    let full = format!("http://127.0.0.1:{port}{req_path_and_query}");
    let parsed = Url::parse(&full)
        .map_err(|_| "URL callback OAuth tidak valid.".to_string())?;
    if parsed.path() != "/callback" {
        return Err("NOT_CALLBACK".to_string());
    }
    let mut code: Option<Zeroizing<String>> = None;
    let mut state: Option<String> = None;
    let mut oauth_err: Option<String> = None;
    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "code" => code = Some(Zeroizing::new(v.into_owned())),
            "state" => state = Some(v.into_owned()),
            "error" => oauth_err = Some(v.into_owned()),
            _ => {}
        }
    }
    if let Some(err_code) = oauth_err {
        return Err(format!("Otorisasi Google Drive dibatalkan atau ditolak ({err_code})."));
    }
    let got_state = state.ok_or_else(|| "Parameter state OAuth tidak ditemukan.".to_string())?;
    if !constant_time_eq(&got_state, expected_state) {
        return Err("Verifikasi state OAuth gagal (kemungkinan CSRF).".to_string());
    }
    code.filter(|c| !c.trim().is_empty())
        .ok_or_else(|| "Kode otorisasi Google tidak ditemukan pada callback.".to_string())
}

fn callback_html_page(ok: bool, message: &str) -> String {
    let title = if ok {
        "SI Guru BK — Terhubung"
    } else {
        "SI Guru BK — Gagal Terhubung"
    };
    let badge_bg = if ok { "#ECFDF5" } else { "#FEF2F2" };
    let badge_fg = if ok { "#047857" } else { "#B91C1C" };
    format!(
        "<!doctype html><html lang=\"id\"><head><meta charset=\"utf-8\"><title>{title}</title></head><body style=\"margin:0;font-family:system-ui,-apple-system,sans-serif;background:#F8FAFC;color:#0F172A;display:flex;align-items:center;justify-content:center;min-height:100vh;\"><div style=\"max-width:420px;background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:28px;box-shadow:0 8px 24px rgba(15,23,42,.08);text-align:center;\"><div style=\"display:inline-block;padding:6px 12px;border-radius:999px;background:{badge_bg};color:{badge_fg};font-size:12px;font-weight:700;margin-bottom:12px;\">SI Guru BK — Sistem Informasi Guru BK</div><h1 style=\"font-size:18px;margin:0 0 8px;\">{title}</h1><p style=\"font-size:14px;line-height:1.5;color:#475569;margin:0;\">{message}</p></div></body></html>"
    )
}

fn send_html_response(req: tiny_http::Request, status: u16, html: String) {
    let mut resp = Response::from_string(html).with_status_code(StatusCode(status));
    if let Ok(ct) = Header::from_bytes("Content-Type", "text/html; charset=utf-8") {
        resp = resp.with_header(ct);
    }
    let _ = req.respond(resp);
}

#[derive(Deserialize)]
struct TokenExchangeResponse {
    access_token: String,
    #[serde(default = "default_expires_in")]
    expires_in: u64,
    refresh_token: Option<String>,
}

fn default_expires_in() -> u64 {
    3600
}

#[derive(Deserialize)]
struct OAuthErrorResponse {
    error: Option<String>,
    error_description: Option<String>,
}

#[derive(Deserialize)]
struct DriveAboutResponse {
    user: Option<DriveUserInfo>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DriveUserInfo {
    email_address: Option<String>,
    display_name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DriveFileItemRaw {
    id: String,
    name: String,
    size: Option<String>,
    created_time: Option<String>,
    modified_time: Option<String>,
    trashed: Option<bool>,
}

#[derive(Deserialize)]
struct DriveFileListRaw {
    files: Vec<DriveFileItemRaw>,
}

const MAX_OAUTH_JSON_BYTES: usize = 256 * 1024;

pub(crate) fn build_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| "Gagal menginisialisasi klien HTTPS Windows Schannel.".to_string())
}

pub(crate) async fn read_response_bytes_capped(
    mut resp: reqwest::Response,
    max_bytes: usize,
    read_err: &str,
    too_large_err: &str,
) -> Result<Vec<u8>, String> {
    if resp.content_length().is_some_and(|len| len > max_bytes as u64) {
        return Err(too_large_err.to_string());
    }
    let mut buf = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|_| read_err.to_string())? {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(too_large_err.to_string());
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

pub(crate) async fn read_response_text_capped(
    resp: reqwest::Response,
    max_bytes: usize,
    read_err: &str,
    too_large_err: &str,
) -> Result<String, String> {
    let bytes = read_response_bytes_capped(resp, max_bytes, read_err, too_large_err).await?;
    String::from_utf8(bytes).map_err(|_| read_err.to_string())
}

fn parse_oauth_error(status: u16, body: &str) -> (String, String) {
    let parsed = serde_json::from_str::<OAuthErrorResponse>(body).ok();
    let code = parsed
        .as_ref()
        .and_then(|e| e.error.clone())
        .unwrap_or_else(|| format!("HTTP {status}"));
    let desc = parsed
        .and_then(|e| e.error_description)
        .unwrap_or_default();
    (code, desc)
}

async fn exchange_auth_code(
    client: &reqwest::Client,
    cfg: &GoogleOAuthConfig,
    code: &str,
    code_verifier: &str,
    redirect_uri: &str,
) -> Result<StoredTokens, String> {
    let mut form = vec![
        ("client_id", cfg.client_id.as_str()),
        ("code", code),
        ("code_verifier", code_verifier),
        ("grant_type", "authorization_code"),
        ("redirect_uri", redirect_uri),
    ];
    if let Some(secret) = cfg.client_secret.as_ref() {
        form.push(("client_secret", secret.as_str()));
    }

    let resp = client
        .post(GOOGLE_TOKEN_ENDPOINT)
        .form(&form)
        .send()
        .await
        .map_err(|_| "Gagal menghubungi server OAuth Google. Periksa koneksi internet.".to_string())?;

    let status = resp.status().as_u16();
    let body = Zeroizing::new(
        read_response_text_capped(
            resp,
            MAX_OAUTH_JSON_BYTES,
            "Gagal membaca respons token Google.",
            "Respons token Google melebihi batas ukuran yang diizinkan.",
        )
        .await?,
    );
    if !(200..300).contains(&status) {
        let (code_str, desc) = parse_oauth_error(status, &body);
        return Err(format!("Pertukaran token Google gagal ({code_str}): {desc}"));
    }

    let parsed: TokenExchangeResponse = serde_json::from_str(&body)
        .map_err(|_| "Format respons token Google tidak valid.".to_string())?;
    let refresh_token = parsed
        .refresh_token
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            "Google tidak mengembalikan refresh token. Cabut akses SI Guru BK di akun Google lalu coba hubungkan ulang."
                .to_string()
        })?;
    let now = now_unix_secs();
    Ok(StoredTokens {
        refresh_token,
        access_token: parsed.access_token,
        expires_at_epoch: now.saturating_add(parsed.expires_in),
    })
}

pub(crate) async fn refresh_access_token(
    client: &reqwest::Client,
    cfg: &GoogleOAuthConfig,
    refresh_token: &str,
) -> Result<(Zeroizing<String>, u64), (bool, String)> {
    let mut form = vec![
        ("client_id", cfg.client_id.as_str()),
        ("refresh_token", refresh_token),
        ("grant_type", "refresh_token"),
    ];
    if let Some(secret) = cfg.client_secret.as_ref() {
        form.push(("client_secret", secret.as_str()));
    }

    let resp = client
        .post(GOOGLE_TOKEN_ENDPOINT)
        .form(&form)
        .send()
        .await
        .map_err(|_| {
            (
                false,
                "Tidak dapat menjangkau server Google untuk memperbarui sesi.".to_string(),
            )
        })?;
    let status = resp.status().as_u16();
    let body = Zeroizing::new(
        read_response_text_capped(
            resp,
            MAX_OAUTH_JSON_BYTES,
            "Gagal membaca respons pembaruan sesi Google.",
            "Respons pembaruan sesi Google melebihi batas ukuran yang diizinkan.",
        )
        .await
        .map_err(|msg| (false, msg))?,
    );
    if !(200..300).contains(&status) {
        let (err_code, _) = parse_oauth_error(status, &body);
        let revoked = err_code == "invalid_grant";
        let msg = if revoked {
            "Sesi Google Drive dicabut atau kedaluwarsa; silakan hubungkan ulang akun.".to_string()
        } else {
            format!("Gagal memperbarui sesi Google Drive ({err_code}).")
        };
        return Err((revoked, msg));
    }

    let parsed: TokenExchangeResponse = serde_json::from_str(&body)
        .map_err(|_| (false, "Format respons pembaruan token tidak valid.".to_string()))?;
    let expires_at = now_unix_secs().saturating_add(parsed.expires_in);
    Ok((Zeroizing::new(parsed.access_token), expires_at))
}

async fn ensure_valid_access_token(
    state: &GdriveState,
    client: &reqwest::Client,
    app_dir: &Path,
    cfg: &GoogleOAuthConfig,
) -> Result<Zeroizing<String>, String> {
    let current = {
        let _guard = state.prefs_lock.lock();
        load_tokens_locked(app_dir)?
    }
    .ok_or_else(|| "Akun Google Drive belum terhubung.".to_string())?;

    let now = now_unix_secs();
    if !current.access_token.is_empty() && current.expires_at_epoch > now.saturating_add(60) {
        return Ok(Zeroizing::new(current.access_token.clone()));
    }

    match refresh_access_token(client, cfg, &current.refresh_token).await {
        Ok((new_access, new_exp)) => {
            let updated = StoredTokens {
                refresh_token: current.refresh_token.clone(),
                access_token: (*new_access).clone(),
                expires_at_epoch: new_exp,
            };
            let _guard = state.prefs_lock.lock();
            save_tokens_locked(app_dir, &updated)?;
            Ok(new_access)
        }
        Err((revoked, msg)) => {
            if revoked {
                let _guard = state.prefs_lock.lock();
                clear_tokens_locked(app_dir);
                let mut prefs = read_prefs_locked(app_dir);
                prefs.auto_backup_enabled = false;
                prefs.last_status = Some(msg.clone());
                let _ = write_prefs_locked(app_dir, &prefs);
            }
            Err(msg)
        }
    }
}

async fn fetch_drive_user_info(
    client: &reqwest::Client,
    access_token: &str,
) -> (Option<String>, Option<String>) {
    let Ok(resp) = client
        .get(GOOGLE_DRIVE_ABOUT_ENDPOINT)
        .query(&[("fields", "user(emailAddress,displayName)")])
        .header(AUTHORIZATION, format!("Bearer {access_token}"))
        .send()
        .await
    else {
        return (None, None);
    };
    if !resp.status().is_success() {
        return (None, None);
    }
    let Ok(info) = resp.json::<DriveAboutResponse>().await else {
        return (None, None);
    };
    match info.user {
        Some(u) => (u.email_address, u.display_name),
        None => (None, None),
    }
}

async fn ensure_backup_folder(
    state: &GdriveState,
    client: &reqwest::Client,
    app_dir: &Path,
    access_token: &str,
) -> Result<String, String> {
    let cached = state.read_prefs(app_dir).folder_id;
    if let Some(folder_id) = cached
        && !folder_id.is_empty()
    {
        let check_url = format!("{GOOGLE_DRIVE_FILES_ENDPOINT}/{folder_id}");
        if let Ok(resp) = client
            .get(&check_url)
            .query(&[("fields", "id,trashed")])
            .header(AUTHORIZATION, format!("Bearer {access_token}"))
            .send()
            .await
            && resp.status().is_success()
            && let Ok(item) = resp.json::<DriveFileItemRaw>().await
            && item.trashed != Some(true)
        {
            return Ok(item.id);
        }
    }

    let query = format!(
        "name = '{BACKUP_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
    );
    let search_resp = client
        .get(GOOGLE_DRIVE_FILES_ENDPOINT)
        .query(&[
            ("q", query.as_str()),
            ("fields", "files(id,name)"),
            ("spaces", "drive"),
            ("pageSize", "1"),
        ])
        .header(AUTHORIZATION, format!("Bearer {access_token}"))
        .send()
        .await
        .map_err(|_| "Gagal mencari folder cadangan di Google Drive.".to_string())?;

    if !search_resp.status().is_success() {
        return Err(format!(
            "Google Drive menolak pencarian folder (HTTP {}).",
            search_resp.status().as_u16()
        ));
    }
    let list: DriveFileListRaw = search_resp
        .json()
        .await
        .map_err(|_| "Gagal membaca daftar folder Google Drive.".to_string())?;
    if let Some(found) = list.files.into_iter().next() {
        state.update_prefs(app_dir, |p| p.folder_id = Some(found.id.clone()));
        return Ok(found.id);
    }

    let create_resp = client
        .post(GOOGLE_DRIVE_FILES_ENDPOINT)
        .header(AUTHORIZATION, format!("Bearer {access_token}"))
        .json(&serde_json::json!({
            "name": BACKUP_FOLDER_NAME,
            "mimeType": "application/vnd.google-apps.folder"
        }))
        .send()
        .await
        .map_err(|_| "Gagal membuat folder SI Guru BK Backup di Google Drive.".to_string())?;
    if !create_resp.status().is_success() {
        return Err(format!(
            "Gagal membuat folder Google Drive (HTTP {}).",
            create_resp.status().as_u16()
        ));
    }
    let created: DriveFileItemRaw = create_resp
        .json()
        .await
        .map_err(|_| "Gagal membaca respons pembuatan folder Google Drive.".to_string())?;
    state.update_prefs(app_dir, |p| p.folder_id = Some(created.id.clone()));
    Ok(created.id)
}

fn build_drive_multipart_related_body(
    filename: &str,
    folder_id: &str,
    archive_bytes: &[u8],
    boundary: &str,
) -> Result<Vec<u8>, String> {
    let metadata = serde_json::to_string(&serde_json::json!({
        "name": filename,
        "parents": [folder_id],
        "description": "Cadangan database terenkripsi SI Guru BK (.sigurubk)"
    }))
    .map_err(|_| "Gagal membuat metadata unggahan Google Drive.".to_string())?;

    let mut body = Vec::with_capacity(metadata.len() + archive_bytes.len() + 256);
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{metadata}\r\n--{boundary}\r\nContent-Type: application/octet-stream\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(archive_bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    Ok(body)
}

async fn list_folder_backups_internal(
    client: &reqwest::Client,
    access_token: &str,
    folder_id: &str,
    page_size: usize,
) -> Result<Vec<DriveBackupItem>, String> {
    let q = format!("'{folder_id}' in parents and trashed = false and name contains '.sigurubk'");
    let ps = page_size.to_string();
    let resp = client
        .get(GOOGLE_DRIVE_FILES_ENDPOINT)
        .query(&[
            ("q", q.as_str()),
            ("orderBy", "createdTime desc"),
            ("pageSize", ps.as_str()),
            ("fields", "files(id,name,size,createdTime,modifiedTime)"),
        ])
        .header(AUTHORIZATION, format!("Bearer {access_token}"))
        .send()
        .await
        .map_err(|_| "Gagal mengambil riwayat cadangan Google Drive.".to_string())?;
    if !resp.status().is_success() {
        return Err(format!(
            "Gagal membaca riwayat Google Drive (HTTP {}).",
            resp.status().as_u16()
        ));
    }
    let list: DriveFileListRaw = resp
        .json()
        .await
        .map_err(|_| "Format daftar cadangan Google Drive tidak valid.".to_string())?;

    Ok(list
        .files
        .into_iter()
        .map(|f| DriveBackupItem {
            id: f.id,
            name: f.name,
            size_bytes: f.size.and_then(|s| s.parse::<u64>().ok()).unwrap_or(0),
            created_time: f.created_time.unwrap_or_default(),
            modified_time: f.modified_time.unwrap_or_default(),
        })
        .collect())
}

async fn prune_old_drive_backups(
    client: &reqwest::Client,
    access_token: &str,
    folder_id: &str,
) {
    let Ok(items) = list_folder_backups_internal(client, access_token, folder_id, 20).await else {
        return;
    };
    for old in items.into_iter().skip(MAX_BACKUP_VERSIONS) {
        let url = format!("{GOOGLE_DRIVE_FILES_ENDPOINT}/{}", old.id);
        let _ = client
            .delete(&url)
            .header(AUTHORIZATION, format!("Bearer {access_token}"))
            .send()
            .await;
    }
}

pub(crate) async fn run_google_pkce_login<F>(
    cfg: &GoogleOAuthConfig,
    scope: &str,
    stop_flag: Arc<AtomicBool>,
    success_message: &'static str,
    open_browser: F,
) -> Result<(reqwest::Client, StoredTokens), String>
where
    F: FnOnce(&str) -> Result<(), String>,
{
    let (verifier, challenge, expected_state) = generate_pkce_and_state()?;

    let server = Server::http("127.0.0.1:0")
        .map_err(|_| "Gagal membuka port loopback OAuth di 127.0.0.1.".to_string())?;
    let port = server
        .server_addr()
        .to_ip()
        .map(|addr| addr.port())
        .ok_or_else(|| "Gagal membaca port loopback OAuth.".to_string())?;
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");
    let auth_url =
        build_google_auth_url_with_scope(&cfg.client_id, &redirect_uri, scope, &challenge, &expected_state)?;

    open_browser(&auth_url)?;

    let expected_state_clone = expected_state.clone();
    let auth_code = spawn_blocking(move || -> Result<Zeroizing<String>, String> {
        let deadline = std::time::Instant::now() + Duration::from_secs(180);
        while std::time::Instant::now() < deadline && !stop_flag.load(Ordering::SeqCst) {
            match server.recv_timeout(Duration::from_millis(250)) {
                Ok(Some(req)) => {
                    let req_url = req.url().to_string();
                    match parse_oauth_callback_request(port, &req_url, &expected_state_clone) {
                        Ok(code) => {
                            send_html_response(
                                req,
                                200,
                                callback_html_page(true, success_message),
                            );
                            return Ok(code);
                        }
                        Err(err) if err == "NOT_CALLBACK" => {
                            let _ = req.respond(Response::empty(StatusCode(404)));
                        }
                        Err(err) => {
                            send_html_response(req, 400, callback_html_page(false, &err));
                            return Err(err);
                        }
                    }
                }
                Ok(None) => continue,
                Err(_) => break,
            }
        }
        Err("Waktu tunggu otorisasi Google habis atau dibatalkan.".to_string())
    })
    .await
    .map_err(|_| "Proses listener callback OAuth terhenti.".to_string())??;

    let client = build_http_client(30)?;
    let tokens =
        exchange_auth_code(&client, cfg, &auth_code, &verifier, &redirect_uri).await?;
    Ok((client, tokens))
}

pub async fn connect_google_drive<F>(
    state: &GdriveState,
    db_state: &DbState,
    app_dir: &Path,
    open_browser: F,
) -> Result<GdriveStatus, String>
where
    F: FnOnce(&str) -> Result<(), String>,
{
    ensure_db_unlocked(db_state)?;
    if db_state.is_demo_mode() {
        return Err("Mode Demo aktif: koneksi Google Drive dinonaktifkan agar data sekolah asli tidak tertimpa.".to_string());
    }
    let cfg = read_google_oauth_config(app_dir).ok_or_else(|| {
        "GOOGLE_CLIENT_ID belum dikonfigurasi. Tambahkan kredensial Desktop OAuth di berkas .env terlebih dahulu."
            .to_string()
    })?;

    let _op = state.op_lock.lock().await;
    let (client, tokens) = run_google_pkce_login(
        &cfg,
        DRIVE_FILE_SCOPE,
        Arc::clone(&state.stop_flag),
        "Akun Google Drive berhasil ditautkan. Anda boleh menutup tab ini dan kembali ke SI Guru BK.",
        open_browser,
    )
    .await?;
    let (email, display_name) = fetch_drive_user_info(&client, &tokens.access_token).await;

    {
        let _guard = state.prefs_lock.lock();
        save_tokens_locked(app_dir, &tokens)?;
        let mut prefs = read_prefs_locked(app_dir);
        prefs.account_email = email;
        prefs.account_name = display_name;
        prefs.folder_id = None;
        prefs.last_status = Some("Akun Google Drive terhubung.".to_string());
        write_prefs_locked(app_dir, &prefs)?;
    }

    Ok(state.status(app_dir))
}

pub async fn disconnect_google_drive(
    state: &GdriveState,
    db_state: &DbState,
    app_dir: &Path,
) -> Result<GdriveStatus, String> {
    ensure_db_unlocked(db_state)?;
    if db_state.is_demo_mode() {
        return Err("Mode Demo aktif: operasi Google Drive dinonaktifkan sementara.".to_string());
    }
    let _op = state.op_lock.lock().await;
    let existing = {
        let _guard = state.prefs_lock.lock();
        load_tokens_locked(app_dir).ok().flatten()
    };

    if let Some(tok) = existing
        && let Ok(client) = build_http_client(10)
    {
        let _ = client
            .post(GOOGLE_REVOKE_ENDPOINT)
            .form(&[("token", tok.refresh_token.as_str())])
            .send()
            .await;
    }

    {
        let _guard = state.prefs_lock.lock();
        clear_tokens_locked(app_dir);
        let mut prefs = read_prefs_locked(app_dir);
        prefs.auto_backup_enabled = false;
        prefs.folder_id = None;
        prefs.account_email = None;
        prefs.account_name = None;
        prefs.last_status = Some("Akun Google Drive diputuskan.".to_string());
        write_prefs_locked(app_dir, &prefs)?;
    }

    Ok(state.status(app_dir))
}

pub async fn run_google_drive_backup(
    state: &GdriveState,
    db_state: &DbState,
    paths: DbPaths,
    app_dir: &Path,
    timeout_secs: u64,
) -> Result<GdriveStatus, String> {
    let cfg = read_google_oauth_config(app_dir).ok_or_else(|| {
        "GOOGLE_CLIENT_ID belum dikonfigurasi di berkas .env.".to_string()
    })?;

    let _op = state.op_lock.lock().await;
    state.backup_in_progress.store(true, Ordering::SeqCst);

    let outcome: Result<(), String> = (async {
        let now = now_unix_secs();
        let file_name = format!("sigurubk-backup-{}.sigurubk", format_utc_filename_stamp(now));

        // Ambil snapshot terenkripsi dalam lock sinkron yang singkat sebelum request jaringan.
        let tmp_dir = TempDirGuard::in_dir(app_dir, "gdrive_up")?;
        let tmp_zip = tmp_dir.0.join(&file_name);
        let manifest = {
            let mut guard = db_state.lock_conn()?;
            if db_state.is_demo_mode() {
                return Err(
                    "Mode Demo aktif: cadangan Google Drive dibatalkan agar data asli sekolah tidak tertimpa."
                        .to_string(),
                );
            }
            create_backup_archive(&mut guard, &paths, &tmp_zip)?
        };
        let archive_bytes = fs::read(&tmp_zip)
            .map_err(|_| "Gagal membaca arsip .sigurubk untuk diunggah.".to_string())?;

        let client = build_http_client(timeout_secs)?;
        let access_token = ensure_valid_access_token(state, &client, app_dir, &cfg).await?;
        let folder_id = ensure_backup_folder(state, &client, app_dir, &access_token).await?;

        let boundary = format!("sigurubk_boundary_{now}");
        let body =
            build_drive_multipart_related_body(&file_name, &folder_id, &archive_bytes, &boundary)?;
        let resp = client
            .post(GOOGLE_DRIVE_UPLOAD_ENDPOINT)
            .query(&[
                ("uploadType", "multipart"),
                ("fields", "id,name,size,createdTime,modifiedTime"),
            ])
            .header(AUTHORIZATION, format!("Bearer {}", *access_token))
            .header(
                CONTENT_TYPE,
                format!("multipart/related; boundary={boundary}"),
            )
            .body(body)
            .send()
            .await
            .map_err(|_| {
                "Gagal mengunggah cadangan ke Google Drive. Periksa koneksi internet.".to_string()
            })?;

        if !resp.status().is_success() {
            return Err(format!(
                "Unggahan ke Google Drive ditolak (HTTP {}).",
                resp.status().as_u16()
            ));
        }

        prune_old_drive_backups(&client, &access_token, &folder_id).await;
        state.dirty.store(false, Ordering::SeqCst);
        let iso_now = format_utc_iso(now);
        let school_note = if manifest.school_name.trim().is_empty() {
            String::new()
        } else {
            format!(" ({})", manifest.school_name.trim())
        };
        state.update_prefs(app_dir, |p| {
            p.last_backup_at = Some(iso_now);
            p.last_backup_name = Some(file_name.clone());
            p.last_backup_epoch = now;
            p.last_status = Some(format!("Cadangan terenkripsi berhasil diunggah{school_note}."));
        });
        Ok(())
    })
    .await;

    state.backup_in_progress.store(false, Ordering::SeqCst);
    if let Err(err) = outcome {
        state.update_prefs(app_dir, |p| {
            p.last_status = Some(err.clone());
        });
        return Err(err);
    }

    Ok(state.status(app_dir))
}

pub async fn list_google_drive_backups(
    state: &GdriveState,
    db_state: &DbState,
    app_dir: &Path,
) -> Result<Vec<DriveBackupItem>, String> {
    ensure_db_unlocked(db_state)?;
    if db_state.is_demo_mode() {
        return Err("Mode Demo aktif: daftar cadangan Google Drive dinonaktifkan sementara.".to_string());
    }
    let cfg = read_google_oauth_config(app_dir)
        .ok_or_else(|| "GOOGLE_CLIENT_ID belum dikonfigurasi.".to_string())?;
    let _op = state.op_lock.lock().await;
    let client = build_http_client(20)?;
    let access_token = ensure_valid_access_token(state, &client, app_dir, &cfg).await?;
    let folder_id = ensure_backup_folder(state, &client, app_dir, &access_token).await?;
    list_folder_backups_internal(&client, &access_token, &folder_id, MAX_BACKUP_VERSIONS).await
}

pub async fn prepare_restore_from_drive(
    state: &GdriveState,
    db_state: &DbState,
    app_dir: &Path,
    file_id: String,
    file_name: String,
) -> Result<PreparedDriveRestore, String> {
    ensure_db_unlocked(db_state)?;
    if db_state.is_demo_mode() {
        return Err("Mode Demo aktif: pemulihan Google Drive dinonaktifkan sementara.".to_string());
    }
    if file_id.trim().is_empty() {
        return Err("ID berkas Google Drive tidak valid.".to_string());
    }
    let cfg = read_google_oauth_config(app_dir)
        .ok_or_else(|| "GOOGLE_CLIENT_ID belum dikonfigurasi.".to_string())?;
    let _op = state.op_lock.lock().await;
    let client = build_http_client(60)?;
    let access_token = ensure_valid_access_token(state, &client, app_dir, &cfg).await?;

    let download_url = format!("{GOOGLE_DRIVE_FILES_ENDPOINT}/{}", file_id.trim());
    let resp = client
        .get(&download_url)
        .query(&[("alt", "media")])
        .header(AUTHORIZATION, format!("Bearer {}", *access_token))
        .send()
        .await
        .map_err(|_| "Gagal mengunduh berkas cadangan dari Google Drive.".to_string())?;
    if !resp.status().is_success() {
        return Err(format!(
            "Gagal mengunduh cadangan dari Google Drive (HTTP {}).",
            resp.status().as_u16()
        ));
    }

    let max_archive = usize::try_from(MAX_DB_ARCHIVE_BYTES).unwrap_or(usize::MAX);
    let bytes = read_response_bytes_capped(
        resp,
        max_archive,
        "Gagal membaca isi berkas cadangan dari Google Drive.",
        "Ukuran berkas cadangan dari Google Drive melebihi batas maksimal 512 MB.",
    )
    .await?;
    if bytes.is_empty() {
        return Err("Berkas cadangan yang diunduh dari Google Drive kosong.".to_string());
    }

    let staging = restore_staging_path(app_dir);
    let staging_tmp = app_dir.join(format!("{RESTORE_STAGING_NAME}.tmp"));
    fs::write(&staging_tmp, &bytes)
        .map_err(|_| "Gagal menyimpan unduhan cadangan sementara.".to_string())?;
    if staging.exists() {
        let _ = fs::remove_file(&staging);
    }
    fs::rename(&staging_tmp, &staging).map_err(|_| {
        let _ = fs::remove_file(&staging_tmp);
        "Gagal menyiapkan berkas unduhan Google Drive.".to_string()
    })?;

    let manifest = inspect_backup_archive(&staging).inspect_err(|_| {
        let _ = fs::remove_file(&staging);
    })?;

    Ok(PreparedDriveRestore {
        staging_path: staging.to_string_lossy().into_owned(),
        file_name,
        manifest,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dotenv_parser_extracts_valid_credentials_and_ignores_placeholder() {
        let mut id = None;
        let mut secret = None;
        let sample = format!(
            "# comment\nGOOGLE_CLIENT_ID={PLACEHOLDER_CLIENT_ID}\nGOOGLE_CLIENT_SECRET=\"\"\n"
        );
        for line in sample.lines() {
            if let Some((k, v)) = parse_dotenv_line(line) {
                if k == "GOOGLE_CLIENT_ID" && is_valid_client_id(&v) {
                    id = Some(v);
                } else if k == "GOOGLE_CLIENT_SECRET" && !v.trim().is_empty() {
                    secret = Some(Zeroizing::new(v));
                }
            }
        }
        assert!(id.is_none());
        assert!(secret.is_none());

        for line in "GOOGLE_CLIENT_ID='123-abc.apps.googleusercontent.com'\nexport GOOGLE_CLIENT_SECRET=sec-42".lines() {
            if let Some((k, v)) = parse_dotenv_line(line) {
                if k == "GOOGLE_CLIENT_ID" && is_valid_client_id(&v) {
                    id = Some(v);
                } else if k == "GOOGLE_CLIENT_SECRET" && !v.trim().is_empty() {
                    secret = Some(Zeroizing::new(v));
                }
            }
        }
        assert_eq!(id.as_deref(), Some("123-abc.apps.googleusercontent.com"));
        assert_eq!(secret.as_deref().map(String::as_str), Some("sec-42"));
    }

    #[test]
    fn pkce_and_callback_parser_verify_state_and_extract_code() {
        let (verifier, challenge, state) = generate_pkce_and_state().unwrap();
        assert_eq!(verifier.len(), 43);
        assert_eq!(
            challenge,
            URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
        );

        let url = build_google_auth_url(
            "cid-test",
            "http://127.0.0.1:45123/callback",
            &challenge,
            &state,
        )
        .unwrap();
        assert!(url.contains("drive.file"));
        assert!(url.contains("code_challenge_method=S256"));

        assert_eq!(
            parse_oauth_callback_request(45123, "/favicon.ico", &state).unwrap_err(),
            "NOT_CALLBACK"
        );
        assert!(
            parse_oauth_callback_request(45123, "/callback?code=abc&state=wrong", &state)
                .is_err()
        );
        let code = parse_oauth_callback_request(
            45123,
            &format!("/callback?code=auth-code-99&state={state}"),
            &state,
        )
        .unwrap();
        assert_eq!(&*code, "auth-code-99");
    }

    #[test]
    fn multipart_related_body_embeds_metadata_and_archive_bytes() {
        let body = build_drive_multipart_related_body(
            "tes.sigurubk",
            "folder-1",
            b"PK\x03\x04demo",
            "bnd123",
        )
        .unwrap();
        let text = String::from_utf8_lossy(&body);
        assert!(text.contains("--bnd123\r\nContent-Type: application/json; charset=UTF-8"));
        assert!(text.contains("\"parents\":[\"folder-1\"]"));
        assert!(text.contains("PK\x03\x04demo"));
        assert!(text.ends_with("--bnd123--\r\n"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn dpapi_roundtrips_and_obfuscates_token_bytes() {
        let secret = b"{\"refreshToken\":\"1//demo-refresh-token\"}";
        let protected = protect_bytes(secret).unwrap();
        assert_ne!(protected.as_slice(), secret);
        assert!(!protected.windows(b"demo-refresh".len()).any(|w| w == b"demo-refresh"));
        let restored = unprotect_bytes(&protected).unwrap();
        assert_eq!(restored.as_slice(), secret);
    }

    #[test]
    fn oauth_config_priority_env_then_dotenv_then_embedded_fallback() {
        let dir = TempDirGuard::in_dir(&std::env::temp_dir(), "oauth_prio").unwrap();
        let dotenv_path = dir.0.join(".env");
        fs::write(
            &dotenv_path,
            "# file env\nGOOGLE_CLIENT_ID='file-id.apps.googleusercontent.com'\nGOOGLE_CLIENT_SECRET=\"file-sec\"\n",
        )
        .unwrap();

        // (a) std::env::var mengalahkan .env runtime dan embedded
        let from_env = resolve_google_oauth_config_with(
            Some("env-id.apps.googleusercontent.com".into()),
            Some("env-sec".into()),
            std::slice::from_ref(&dotenv_path),
            Some("emb-id.apps.googleusercontent.com"),
            Some("emb-sec"),
        )
        .unwrap();
        assert_eq!(from_env.client_id, "env-id.apps.googleusercontent.com");
        assert_eq!(
            from_env.client_secret.as_deref().map(String::as_str),
            Some("env-sec")
        );

        // (b) file .env runtime mengalahkan embedded (placeholder di env diabaikan)
        let from_file = resolve_google_oauth_config_with(
            Some(PLACEHOLDER_CLIENT_ID.into()),
            None,
            std::slice::from_ref(&dotenv_path),
            Some("emb-id.apps.googleusercontent.com"),
            Some("emb-sec"),
        )
        .unwrap();
        assert_eq!(from_file.client_id, "file-id.apps.googleusercontent.com");
        assert_eq!(
            from_file.client_secret.as_deref().map(String::as_str),
            Some("file-sec")
        );

        // (c) fallback embedded saat env dan .env runtime tidak ada
        let missing_path = dir.0.join("missing.env");
        let from_embedded = resolve_google_oauth_config_with(
            None,
            None,
            &[missing_path],
            Some("emb-id.apps.googleusercontent.com"),
            Some("emb-sec"),
        )
        .unwrap();
        assert_eq!(from_embedded.client_id, "emb-id.apps.googleusercontent.com");
        assert_eq!(
            from_embedded.client_secret.as_deref().map(String::as_str),
            Some("emb-sec")
        );

        // Placeholder di embedded juga tetap ditolak
        assert!(
            resolve_google_oauth_config_with(
                None,
                None,
                &[],
                Some(PLACEHOLDER_CLIENT_ID),
                Some("emb-sec"),
            )
            .is_none()
        );
    }

    #[test]
    fn locked_db_rejects_gdrive_commands() {
        let dir = TempDirGuard::in_dir(&std::env::temp_dir(), "gdrive_locked").unwrap();
        let locked_db = DbState::new();
        let gdrive_state = GdriveState::new();

        assert!(
            gdrive_state
                .status_when_unlocked(&locked_db, &dir.0)
                .err()
                .unwrap()
                .contains("terkunci")
        );
        assert!(
            gdrive_state
                .set_auto_backup_when_unlocked(&locked_db, &dir.0, true)
                .err()
                .unwrap()
                .contains("terkunci")
        );
        assert!(
            tauri::async_runtime::block_on(connect_google_drive(
                &gdrive_state,
                &locked_db,
                &dir.0,
                |_| Ok(()),
            ))
            .err()
            .unwrap()
            .contains("terkunci")
        );
        assert!(
            tauri::async_runtime::block_on(disconnect_google_drive(
                &gdrive_state,
                &locked_db,
                &dir.0,
            ))
            .err()
            .unwrap()
            .contains("terkunci")
        );
        assert!(
            tauri::async_runtime::block_on(list_google_drive_backups(
                &gdrive_state,
                &locked_db,
                &dir.0,
            ))
            .err()
            .unwrap()
            .contains("terkunci")
        );
        assert!(
            tauri::async_runtime::block_on(prepare_restore_from_drive(
                &gdrive_state,
                &locked_db,
                &dir.0,
                "file-1".to_string(),
                "bak.sigurubk".to_string(),
            ))
            .err()
            .unwrap()
            .contains("terkunci")
        );
    }
}
