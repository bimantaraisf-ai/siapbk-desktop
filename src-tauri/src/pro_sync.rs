use std::net::IpAddr;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use chacha20poly1305::aead::{Aead as _, KeyInit as _};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use rightkit_db::rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};
use url::{Host, Url};
use zeroize::Zeroizing;

use crate::bk_admin::{bk_build_parent_portal_payload_preview_on_conn, is_student_active_status};
use crate::calendar::{is_forbidden_hostname, is_forbidden_ip};
use crate::db::{generate_uuid_v4, now_utc_iso, sha256_hex_str, DbState};
use crate::gdrive::{protect_bytes, unprotect_bytes, GdriveState};
use crate::local_ai::ensure_db_unlocked;

pub const DEFAULT_PRO_SYNC_API_URL: &str = "https://sigurubk-api.bimantara-isf.workers.dev";
const DPAPI_PREFIX: &str = "dpapi:";
const MAX_BATCH_ITEMS: usize = 200;
const MAX_SYNC_LOGO_BYTES: usize = 256 * 1024;
const HTTP_TIMEOUT_SECS: u64 = 25;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudDeviceQuota {
    pub desktop_active: i64,
    pub mobile_active: i64,
    pub max_desktop_devices: i64,
    pub max_mobile_devices: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProSyncStatus {
    pub api_base_url: String,
    pub connected: bool,
    pub school_id: Option<String>,
    pub npsn: Option<String>,
    pub school_code: Option<String>,
    pub school_name: Option<String>,
    pub device_id: Option<String>,
    pub device_name: Option<String>,
    pub role: Option<String>,
    pub plan: Option<String>,
    pub license_status: String,
    pub expires_at: Option<String>,
    pub grace_period: bool,
    pub days_remaining: Option<i64>,
    pub grace_days_remaining: Option<i64>,
    pub devices: Option<CloudDeviceQuota>,
    pub has_e2ee_key: bool,
    pub last_push_at: Option<String>,
    pub last_pull_at: Option<String>,
    pub last_sync_summary: Option<JsonValue>,
    pub remote_refreshed: bool,
    pub offline_fallback: bool,
    pub remote_error: Option<String>,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PairingQrPayload {
    pub v: u8,
    pub mode: String,
    pub api_url: String,
    pub ticket: String,
    pub school_code: String,
    pub role: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub e2ee_key: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingTicketResult {
    pub ticket_code: String,
    pub role: String,
    pub counselor_id: Option<String>,
    pub expires_at: String,
    pub qr_payload: PairingQrPayload,
    pub qr_payload_json: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudPairedDevice {
    pub school_id: String,
    pub device_id: String,
    pub device_name: String,
    pub device_type: String,
    pub role: String,
    pub counselor_id: Option<String>,
    pub is_revoked: bool,
    pub last_seen_at: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProSyncRunSummary {
    pub pushed_school_profile: usize,
    pub pushed_counselors: usize,
    pub pushed_students: usize,
    pub pushed_attendance: usize,
    pub pushed_behavior_points: usize,
    pub pushed_e2ee_bk_deltas: usize,
    pub pushed_parent_portal_views: usize,
    pub pulled_attendance_applied: usize,
    pub pulled_attendance_skipped: usize,
    pub pulled_behavior_applied: usize,
    pub pulled_behavior_skipped: usize,
    pub pulled_e2ee_applied: usize,
    pub pulled_e2ee_skipped: usize,
    pub grace_period: bool,
    pub synced_at: String,
}

#[derive(Deserialize)]
struct ApiErrorBody {
    error: Option<String>,
    message: Option<String>,
}

#[derive(Deserialize)]
struct ActivateLicenseApiResponse {
    token: String,
    school_id: String,
    school_code: String,
    school_name: String,
    device_id: String,
    role: String,
    license: ActivateLicenseMeta,
}

#[derive(Deserialize)]
struct ActivateLicenseMeta {
    state: String,
    grace_period: Option<bool>,
    days_remaining: Option<i64>,
    grace_days_remaining: Option<i64>,
    expires_at: Option<String>,
    plan: Option<String>,
}

#[derive(Deserialize)]
struct RemoteLicenseStatusApiResponse {
    school_id: String,
    school_code: String,
    school_name: String,
    plan: Option<String>,
    expires_at: Option<String>,
    state: String,
    grace_period: Option<bool>,
    days_remaining: Option<i64>,
    grace_days_remaining: Option<i64>,
    devices: Option<RemoteDeviceQuotaApi>,
}

#[derive(Deserialize)]
struct RemoteDeviceQuotaApi {
    desktop_active: i64,
    mobile_active: i64,
    max_desktop_devices: i64,
    max_mobile_devices: i64,
}

#[derive(Deserialize)]
struct CreatePairingTicketApiResponse {
    ticket_code: String,
    role: String,
    counselor_id: Option<String>,
    expires_at: String,
}

#[derive(Deserialize)]
struct ListDevicesApiResponse {
    devices: Vec<CloudDeviceWire>,
}

#[derive(Deserialize)]
struct CloudDeviceWire {
    school_id: String,
    device_id: String,
    device_name: String,
    device_type: String,
    role: String,
    counselor_id: Option<String>,
    is_revoked: i64,
    last_seen_at: String,
    created_at: String,
    updated_at: String,
}

#[derive(Deserialize)]
struct PushApiResponse {
    grace_period: Option<bool>,
}

#[derive(Deserialize)]
struct PullApiResponse {
    items: Vec<JsonValue>,
    next_since: Option<String>,
    grace_period: Option<bool>,
}

struct StoredProSyncConfig {
    api_base_url: String,
    school_id: Option<String>,
    npsn: Option<String>,
    school_code: Option<String>,
    school_name: Option<String>,
    device_id: Option<String>,
    device_name: Option<String>,
    role: Option<String>,
    plan: Option<String>,
    license_status: String,
    expires_at: Option<String>,
    device_jwt_dpapi: Option<String>,
    e2ee_key_dpapi: Option<String>,
    last_push_at: Option<String>,
    last_pull_at: Option<String>,
    last_sync_summary_json: Option<String>,
    updated_at: String,
}

struct PushBatches {
    school_profile_sync: Vec<JsonValue>,
    counselors_sync: Vec<JsonValue>,
    students_directory: Vec<JsonValue>,
    attendance_logs: Vec<JsonValue>,
    behavior_points: Vec<JsonValue>,
    e2ee_bk_deltas: Vec<JsonValue>,
    parent_portal_views: Vec<JsonValue>,
}

#[derive(Serialize, Deserialize)]
struct E2eeEnvelopePayload {
    entity_type: String,
    sync_uuid: String,
    data: JsonValue,
}

fn guard_pro_sync(db_state: &DbState) -> Result<(), String> {
    ensure_db_unlocked(db_state)?;
    if db_state.is_demo_mode() {
        return Err(
            "Pro Sync & Lisensi Cloud dinonaktifkan saat Mode Data Demo aktif.".to_string(),
        );
    }
    Ok(())
}

pub fn validate_pro_sync_base_url(raw_url: &str) -> Result<String, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Ok(DEFAULT_PRO_SYNC_API_URL.to_string());
    }
    let parsed = Url::parse(trimmed).map_err(|_| "Format URL server Pro Sync tidak valid.".to_string())?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("URL server tidak boleh mengandung username/password.".to_string());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("URL server tidak boleh mengandung query string atau fragment.".to_string());
    }

    let Some(host) = parsed.host() else {
        return Err("URL server Pro Sync tidak memiliki host yang valid.".to_string());
    };

    match parsed.scheme() {
        // Izinkan HTTP hanya untuk loopback pengembangan lokal eksplisit (127.0.0.1:<port> atau localhost:<port>).
        "http" => {
            let is_local = match host {
                Host::Ipv4(v4) => v4 == std::net::Ipv4Addr::LOCALHOST,
                Host::Domain(d) => d.eq_ignore_ascii_case("localhost"),
                Host::Ipv6(_) => false,
            };
            if !is_local || parsed.port().is_none() {
                return Err(
                    "Protokol http:// hanya diizinkan untuk http://127.0.0.1:<port> atau http://localhost:<port>."
                        .to_string(),
                );
            }
        }
        "https" => match host {
            Host::Ipv4(v4) => {
                if is_forbidden_ip(IpAddr::V4(v4)) {
                    return Err("Alamat IP privat/loopback/link-local eksternal ditolak.".to_string());
                }
            }
            Host::Ipv6(v6) => {
                if is_forbidden_ip(IpAddr::V6(v6)) {
                    return Err("Alamat IPv6 privat/loopback/link-local eksternal ditolak.".to_string());
                }
            }
            Host::Domain(domain) => {
                if is_forbidden_hostname(domain) {
                    return Err("Nama host lokal/internal tidak diizinkan untuk URL https://.".to_string());
                }
                let port = parsed.port_or_known_default().unwrap_or(443);
                if let Ok(addrs) = std::net::ToSocketAddrs::to_socket_addrs(&(domain, port)) {
                    for addr in addrs {
                        if is_forbidden_ip(addr.ip()) {
                            return Err(
                                "Host tujuan mengarah ke alamat IP privat atau link-local yang ditolak."
                                    .to_string(),
                            );
                        }
                    }
                }
            }
        },
        _ => {
            return Err("URL server Pro Sync harus menggunakan https:// (atau loopback http:// lokal).".to_string());
        }
    }

    let normalized = parsed.as_str().trim_end_matches('/').to_string();
    Ok(normalized)
}

fn protect_dpapi_bytes(plain: &[u8]) -> Result<String, String> {
    if plain.is_empty() {
        return Err("Data rahasia DPAPI tidak boleh kosong.".to_string());
    }
    let cipher = protect_bytes(plain)?;
    Ok(format!("{DPAPI_PREFIX}{}", STANDARD.encode(cipher)))
}

fn unprotect_dpapi_bytes(stored: &str) -> Result<Zeroizing<Vec<u8>>, String> {
    let trimmed = stored.trim();
    let b64 = trimmed
        .strip_prefix(DPAPI_PREFIX)
        .ok_or_else(|| "Format kredensial terenkripsi DPAPI tidak valid.".to_string())?;
    let cipher = STANDARD
        .decode(b64)
        .map_err(|_| "Data base64 DPAPI tidak valid.".to_string())?;
    unprotect_bytes(&cipher)
}

pub(crate) fn protect_dpapi_str(plain: &str) -> Result<String, String> {
    protect_dpapi_bytes(plain.as_bytes())
}

pub(crate) fn unprotect_dpapi_str(stored: &str) -> Result<Zeroizing<String>, String> {
    let bytes = unprotect_dpapi_bytes(stored)?;
    let s = String::from_utf8(bytes.to_vec())
        .map_err(|_| "Isi kredensial DPAPI bukan UTF-8 yang valid.".to_string())?;
    Ok(Zeroizing::new(s))
}

pub(crate) fn protect_e2ee_key(key: &[u8; 32]) -> Result<String, String> {
    protect_dpapi_bytes(key)
}

pub(crate) fn unprotect_e2ee_key(stored: &str) -> Result<Zeroizing<[u8; 32]>, String> {
    let bytes = unprotect_dpapi_bytes(stored)?;
    if bytes.len() != 32 {
        return Err("Panjang kunci E2EE sekolah harus tepat 32 byte.".to_string());
    }
    let mut out = Zeroizing::new([0u8; 32]);
    out.copy_from_slice(&bytes);
    Ok(out)
}

fn generate_e2ee_key_32() -> Result<Zeroizing<[u8; 32]>, String> {
    let mut key = Zeroizing::new([0u8; 32]);
    getrandom::fill(&mut *key).map_err(|_| "Gagal menghasilkan kunci E2EE acak 32-byte.".to_string())?;
    Ok(key)
}

pub(crate) fn encrypt_e2ee_delta(key: &[u8; 32], plaintext_json: &str) -> Result<(String, String), String> {
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut nonce).map_err(|_| "Gagal menghasilkan nonce acak E2EE.".to_string())?;
    let cipher = ChaCha20Poly1305::new(Key::from_slice(key));
    let ct = cipher
        .encrypt(Nonce::from_slice(&nonce), plaintext_json.as_bytes())
        .map_err(|_| "Gagal mengenkripsi delta E2EE BK.".to_string())?;
    Ok((STANDARD.encode(ct), STANDARD.encode(nonce)))
}

pub(crate) fn decrypt_e2ee_delta(
    key: &[u8; 32],
    ciphertext_b64: &str,
    iv_b64: &str,
) -> Result<Zeroizing<String>, String> {
    let ct = STANDARD
        .decode(ciphertext_b64.trim())
        .map_err(|_| "Format ciphertext E2EE tidak valid.".to_string())?;
    let iv = STANDARD
        .decode(iv_b64.trim())
        .map_err(|_| "Format IV E2EE tidak valid.".to_string())?;
    if iv.len() != 12 {
        return Err("Panjang IV E2EE tidak valid.".to_string());
    }
    let cipher = ChaCha20Poly1305::new(Key::from_slice(key));
    let plain = cipher
        .decrypt(Nonce::from_slice(&iv), ct.as_slice())
        .map_err(|_| "Gagal mendekripsi delta E2EE (kunci atau tag autentikasi tidak cocok).".to_string())?;
    let text = String::from_utf8(plain)
        .map_err(|_| "Payload dekripsi E2EE bukan UTF-8 yang valid.".to_string())?;
    Ok(Zeroizing::new(text))
}

pub fn build_cloud_pairing_qr_payload(
    api_url: &str,
    ticket: &str,
    school_code: &str,
    role: &str,
    e2ee_key_b64: Option<&str>,
) -> Result<PairingQrPayload, String> {
    let clean_role = role.trim();
    if !matches!(clean_role, "coordinator" | "counselor" | "piket") {
        return Err("Peran pairing tidak valid.".to_string());
    }
    // Keamanan wajib: peran 'piket' TIDAK BOLEH pernah menerima kunci E2EE sekolah.
    let e2ee_key = if clean_role == "piket" {
        None
    } else {
        let k = e2ee_key_b64
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Kunci E2EE sekolah wajib tersedia untuk peran coordinator/counselor.".to_string())?;
        Some(k.to_string())
    };

    Ok(PairingQrPayload {
        v: 1,
        mode: "cloud".to_string(),
        api_url: api_url.trim_end_matches('/').to_string(),
        ticket: ticket.trim().to_string(),
        school_code: school_code.trim().to_string(),
        role: clean_role.to_string(),
        e2ee_key,
    })
}

pub fn norm_utc_ts(raw: &str) -> String {
    let t = raw.trim();
    if t.is_empty() {
        return "1970-01-01T00:00:00.000Z".to_string();
    }
    let normalized_sep = if t.len() >= 19 && t.as_bytes()[10] == b' ' {
        format!("{}T{}", &t[..10], &t[11..])
    } else {
        t.to_string()
    };
    let core = normalized_sep.trim_end_matches('Z');
    if let Some((sec_part, frac_part)) = core.split_once('.') {
        let digits: String = frac_part.chars().take_while(|c| c.is_ascii_digit()).collect();
        let millis = format!("{digits:0<3}");
        format!("{sec_part}.{}.Z", &millis[..3]).replace(".Z", "Z")
    } else if core.len() == 19 {
        format!("{core}.000Z")
    } else if normalized_sep.ends_with('Z') {
        normalized_sep
    } else {
        format!("{normalized_sep}Z")
    }
}

fn build_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|err| format!("Gagal menginisialisasi klien HTTP Pro Sync: {err}"))
}

fn read_pro_sync_config_on_conn(conn: &Connection) -> Result<StoredProSyncConfig, String> {
    let now = now_utc_iso();
    let _ = conn.execute(
        "INSERT OR IGNORE INTO pro_sync_config (id, updated_at) VALUES (1, $1);",
        [&now],
    );
    conn.query_row(
        "SELECT api_base_url, school_id, npsn, school_code, school_name, device_id, device_name,
                role, plan, license_status, expires_at, device_jwt_dpapi, e2ee_key_dpapi,
                last_push_at, last_pull_at, last_sync_summary_json, updated_at
         FROM pro_sync_config WHERE id = 1;",
        [],
        |r| {
            Ok(StoredProSyncConfig {
                api_base_url: r.get(0)?,
                school_id: r.get(1)?,
                npsn: r.get(2)?,
                school_code: r.get(3)?,
                school_name: r.get(4)?,
                device_id: r.get(5)?,
                device_name: r.get(6)?,
                role: r.get(7)?,
                plan: r.get(8)?,
                license_status: r.get(9)?,
                expires_at: r.get(10)?,
                device_jwt_dpapi: r.get(11)?,
                e2ee_key_dpapi: r.get(12)?,
                last_push_at: r.get(13)?,
                last_pull_at: r.get(14)?,
                last_sync_summary_json: r.get(15)?,
                updated_at: r.get(16)?,
            })
        },
    )
    .map_err(|err| format!("Gagal membaca konfigurasi Pro Sync lokal: {err}"))
}

#[derive(Default)]
struct StatusMeta {
    grace_period: bool,
    days_remaining: Option<i64>,
    grace_days_remaining: Option<i64>,
    devices: Option<CloudDeviceQuota>,
    remote_refreshed: bool,
    offline_fallback: bool,
    remote_error: Option<String>,
}

fn config_to_status(cfg: StoredProSyncConfig, meta: StatusMeta) -> ProSyncStatus {
    let connected = cfg
        .device_jwt_dpapi
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());
    let has_e2ee_key = cfg
        .e2ee_key_dpapi
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());
    let last_sync_summary = cfg
        .last_sync_summary_json
        .as_deref()
        .and_then(|s| serde_json::from_str::<JsonValue>(s).ok());
    ProSyncStatus {
        api_base_url: cfg.api_base_url,
        connected,
        school_id: cfg.school_id,
        npsn: cfg.npsn,
        school_code: cfg.school_code,
        school_name: cfg.school_name,
        device_id: cfg.device_id,
        device_name: cfg.device_name,
        role: cfg.role,
        plan: cfg.plan,
        license_status: cfg.license_status,
        expires_at: cfg.expires_at,
        grace_period: meta.grace_period,
        days_remaining: meta.days_remaining,
        grace_days_remaining: meta.grace_days_remaining,
        devices: meta.devices,
        has_e2ee_key,
        last_push_at: cfg.last_push_at,
        last_pull_at: cfg.last_pull_at,
        last_sync_summary,
        remote_refreshed: meta.remote_refreshed,
        offline_fallback: meta.offline_fallback,
        remote_error: meta.remote_error,
        updated_at: cfg.updated_at,
    }
}

fn parse_api_error_msg(status: reqwest::StatusCode, body_text: &str) -> (Option<String>, String) {
    if let Ok(err_body) = serde_json::from_str::<ApiErrorBody>(body_text) {
        let code = err_body.error.clone();
        let msg = err_body
            .message
            .or_else(|| err_body.error.clone())
            .unwrap_or_else(|| format!("Server mengembalikan HTTP {}", status.as_u16()));
        return (code, msg);
    }
    (None, format!("Server mengembalikan HTTP {}", status.as_u16()))
}

fn set_local_license_status_if_configured(db_state: &DbState, new_status: &str) {
    if let Ok(guard) = db_state.lock_conn()
        && let Some(conn) = guard.as_ref()
    {
        let _ = conn.execute(
            "UPDATE pro_sync_config SET license_status = $1, updated_at = $2 WHERE id = 1;",
            params![new_status, now_utc_iso()],
        );
    }
}

fn map_license_rejection_err(
    db_state: &DbState,
    status: reqwest::StatusCode,
    code: Option<&str>,
    server_msg: &str,
) -> String {
    if status.as_u16() == 402 || code == Some("LICENSE_EXPIRED") {
        set_local_license_status_if_configured(db_state, "expired");
        return "Lisensi sekolah telah kedaluwarsa (LICENSE_EXPIRED). Data lokal Anda tetap 100% aman dan dapat dipakai offline."
            .to_string();
    }
    if status.as_u16() == 403 && code == Some("LICENSE_SUSPENDED") {
        set_local_license_status_if_configured(db_state, "suspended");
        return "Lisensi sekolah sedang ditangguhkan (LICENSE_SUSPENDED). Data lokal Anda tetap 100% aman dan dapat dipakai offline."
            .to_string();
    }
    if let Some(c) = code {
        format!("{c}: {server_msg}")
    } else {
        server_msg.to_string()
    }
}

struct AuthContext {
    cfg: StoredProSyncConfig,
    jwt: Zeroizing<String>,
    e2ee_key: Option<Zeroizing<[u8; 32]>>,
}

fn read_auth_context(db_state: &DbState, need_e2ee_key: bool) -> Result<AuthContext, String> {
    let guard = db_state.lock_conn()?;
    let conn = guard
        .as_ref()
        .ok_or_else(|| "Database masih terkunci.".to_string())?;
    let cfg = read_pro_sync_config_on_conn(conn)?;
    let jwt_dpapi = cfg
        .device_jwt_dpapi
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "Perangkat belum terhubung ke Pro Sync. Aktivasi lisensi terlebih dahulu.".to_string())?;
    let jwt = unprotect_dpapi_str(jwt_dpapi)?;
    let e2ee_key = if need_e2ee_key {
        let key_dpapi = cfg
            .e2ee_key_dpapi
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "Kunci E2EE sekolah belum tersedia di perangkat ini.".to_string())?;
        Some(unprotect_e2ee_key(key_dpapi)?)
    } else {
        None
    };
    Ok(AuthContext { cfg, jwt, e2ee_key })
}

pub async fn pro_sync_get_status_svc(
    db_state: &DbState,
    refresh_remote: bool,
) -> Result<ProSyncStatus, String> {
    guard_pro_sync(db_state)?;
    let (cfg, maybe_jwt) = {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        let cfg = read_pro_sync_config_on_conn(conn)?;
        let jwt = cfg
            .device_jwt_dpapi
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(unprotect_dpapi_str)
            .transpose()?;
        (cfg, jwt)
    };

    if !refresh_remote || maybe_jwt.is_none() {
        let grace = cfg.license_status == "grace";
        return Ok(config_to_status(
            cfg,
            StatusMeta {
                grace_period: grace,
                ..Default::default()
            },
        ));
    }

    let jwt = maybe_jwt.unwrap();
    let base_url = validate_pro_sync_base_url(&cfg.api_base_url)?;
    let client = build_http_client()?;
    let url = format!("{base_url}/api/v1/license/status");
    let resp = match client.get(&url).bearer_auth(&*jwt).send().await {
        Ok(r) => r,
        Err(err) => {
            let grace = cfg.license_status == "grace";
            return Ok(config_to_status(
                cfg,
                StatusMeta {
                    grace_period: grace,
                    offline_fallback: true,
                    remote_error: Some(format!("Server cloud tidak terjangkau (mode offline): {err}")),
                    ..Default::default()
                },
            ));
        }
    };

    let status = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let (code, server_msg) = parse_api_error_msg(status, &body_text);
        let mapped = map_license_rejection_err(db_state, status, code.as_deref(), &server_msg);
        let updated_cfg = {
            let guard = db_state.lock_conn()?;
            let conn = guard
                .as_ref()
                .ok_or_else(|| "Database masih terkunci.".to_string())?;
            read_pro_sync_config_on_conn(conn)?
        };
        let grace = updated_cfg.license_status == "grace";
        return Ok(config_to_status(
            updated_cfg,
            StatusMeta {
                grace_period: grace,
                offline_fallback: status.is_server_error(),
                remote_error: Some(mapped),
                ..Default::default()
            },
        ));
    }

    let remote: RemoteLicenseStatusApiResponse = serde_json::from_str(&body_text)
        .map_err(|err| format!("Format respons status lisensi cloud tidak valid: {err}"))?;
    let now = now_utc_iso();
    let updated_cfg = {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        conn.execute(
            "UPDATE pro_sync_config
             SET school_id = $1, school_code = $2, school_name = $3, plan = $4,
                 license_status = $5, expires_at = $6, updated_at = $7
             WHERE id = 1;",
            params![
                remote.school_id,
                remote.school_code,
                remote.school_name,
                remote.plan,
                remote.state,
                remote.expires_at,
                now
            ],
        )
        .map_err(|err| format!("Gagal menyegarkan status lisensi lokal: {err}"))?;
        read_pro_sync_config_on_conn(conn)?
    };

    let quota = remote.devices.map(|d| CloudDeviceQuota {
        desktop_active: d.desktop_active,
        mobile_active: d.mobile_active,
        max_desktop_devices: d.max_desktop_devices,
        max_mobile_devices: d.max_mobile_devices,
    });
    Ok(config_to_status(
        updated_cfg,
        StatusMeta {
            grace_period: remote.grace_period.unwrap_or(false),
            days_remaining: remote.days_remaining,
            grace_days_remaining: remote.grace_days_remaining,
            devices: quota,
            remote_refreshed: true,
            ..Default::default()
        },
    ))
}

pub async fn pro_sync_activate_license_svc(
    db_state: &DbState,
    gdrive_state: &GdriveState,
    api_base_url: Option<String>,
    npsn: String,
    license_key: String,
    device_name: String,
) -> Result<ProSyncStatus, String> {
    guard_pro_sync(db_state)?;
    let base_url = validate_pro_sync_base_url(api_base_url.as_deref().unwrap_or(DEFAULT_PRO_SYNC_API_URL))?;
    let clean_npsn = npsn.trim().to_string();
    if clean_npsn.len() != 8 || !clean_npsn.bytes().all(|b| b.is_ascii_digit()) {
        return Err("NPSN harus terdiri dari tepat 8 digit angka.".to_string());
    }
    let clean_key = license_key.trim().to_string();
    if !(8..=64).contains(&clean_key.len()) {
        return Err("Kunci lisensi harus antara 8 hingga 64 karakter.".to_string());
    }
    let clean_dev_name = device_name.trim().to_string();
    if clean_dev_name.is_empty() || clean_dev_name.len() > 120 {
        return Err("Nama perangkat wajib diisi (maksimal 120 karakter).".to_string());
    }

    let (device_id, existing_e2ee_dpapi) = {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        let cfg = read_pro_sync_config_on_conn(conn)?;
        let dev_id = match cfg.device_id.filter(|s| !s.trim().is_empty()) {
            Some(id) => id,
            None => {
                let id = generate_uuid_v4()?;
                conn.execute(
                    "UPDATE pro_sync_config SET device_id = $1, updated_at = $2 WHERE id = 1;",
                    params![id, now_utc_iso()],
                )
                .map_err(|err| format!("Gagal menyimpan device_id lokal: {err}"))?;
                id
            }
        };
        (dev_id, cfg.e2ee_key_dpapi)
    };

    let client = build_http_client()?;
    let url = format!("{base_url}/api/v1/license/activate");
    let resp = client
        .post(&url)
        .json(&json!({
            "npsn": clean_npsn,
            "license_key": clean_key,
            "device_name": clean_dev_name,
            "device_id": device_id,
        }))
        .send()
        .await
        .map_err(|err| format!("Gagal menghubungi server aktivasi Pro Sync: {err}"))?;

    let status = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let (code, server_msg) = parse_api_error_msg(status, &body_text);
        return Err(map_license_rejection_err(
            db_state,
            status,
            code.as_deref(),
            &server_msg,
        ));
    }

    let act: ActivateLicenseApiResponse = serde_json::from_str(&body_text)
        .map_err(|err| format!("Format respons aktivasi lisensi tidak valid: {err}"))?;
    let jwt_dpapi = protect_dpapi_str(&act.token)?;
    let e2ee_dpapi = match existing_e2ee_dpapi.filter(|s| s.trim().starts_with(DPAPI_PREFIX)) {
        Some(existing) => existing,
        None => {
            let key = generate_e2ee_key_32()?;
            protect_e2ee_key(&key)?
        }
    };

    let now = now_utc_iso();
    let updated_cfg = {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        conn.execute(
            "UPDATE pro_sync_config
             SET api_base_url = $1, school_id = $2, npsn = $3, school_code = $4, school_name = $5,
                 device_id = $6, device_name = $7, role = $8, plan = $9, license_status = $10,
                 expires_at = $11, device_jwt_dpapi = $12, e2ee_key_dpapi = $13, updated_at = $14
             WHERE id = 1;",
            params![
                base_url,
                act.school_id,
                clean_npsn,
                act.school_code,
                act.school_name,
                act.device_id,
                clean_dev_name,
                act.role,
                act.license.plan,
                act.license.state,
                act.license.expires_at,
                jwt_dpapi,
                e2ee_dpapi,
                now
            ],
        )
        .map_err(|err| format!("Gagal menyimpan konfigurasi aktivasi Pro Sync: {err}"))?;
        read_pro_sync_config_on_conn(conn)?
    };

    gdrive_state.mark_dirty();
    Ok(config_to_status(
        updated_cfg,
        StatusMeta {
            grace_period: act.license.grace_period.unwrap_or(false),
            days_remaining: act.license.days_remaining,
            grace_days_remaining: act.license.grace_days_remaining,
            remote_refreshed: true,
            ..Default::default()
        },
    ))
}

pub fn pro_sync_disconnect_svc(
    db_state: &DbState,
    gdrive_state: &GdriveState,
) -> Result<ProSyncStatus, String> {
    guard_pro_sync(db_state)?;
    let updated_cfg = {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        let _ = read_pro_sync_config_on_conn(conn)?;
        conn.execute(
            "UPDATE pro_sync_config
             SET device_jwt_dpapi = NULL, license_status = 'free', plan = NULL,
                 expires_at = NULL, role = NULL, updated_at = $1
             WHERE id = 1;",
            [now_utc_iso()],
        )
        .map_err(|err| format!("Gagal memutuskan sambungan Pro Sync: {err}"))?;
        read_pro_sync_config_on_conn(conn)?
    };
    gdrive_state.mark_dirty();
    Ok(config_to_status(updated_cfg, StatusMeta::default()))
}

pub async fn pro_sync_create_pairing_ticket_svc(
    db_state: &DbState,
    role: String,
    counselor_id: Option<String>,
) -> Result<PairingTicketResult, String> {
    guard_pro_sync(db_state)?;
    let clean_role = role.trim().to_string();
    if !matches!(clean_role.as_str(), "counselor" | "piket") {
        return Err("Peran tiket pairing cloud harus 'counselor' atau 'piket'.".to_string());
    }
    let clean_counselor = counselor_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if clean_role == "counselor" && clean_counselor.is_none() {
        return Err("counselor_id wajib dipilih untuk peran Guru BK ('counselor').".to_string());
    }

    let need_e2ee = clean_role != "piket";
    let AuthContext { cfg, jwt, e2ee_key: maybe_e2ee } = read_auth_context(db_state, need_e2ee)?;
    let base_url = validate_pro_sync_base_url(&cfg.api_base_url)?;
    let school_code = cfg
        .school_code
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "Kode sekolah belum tersedia. Aktifkan lisensi terlebih dahulu.".to_string())?
        .to_string();

    let mut req_body = json!({ "role": clean_role });
    if let Some(cid) = clean_counselor.as_ref() {
        req_body["counselor_id"] = json!(cid);
    }

    let client = build_http_client()?;
    let url = format!("{base_url}/api/v1/devices/pairing-ticket");
    let resp = client
        .post(&url)
        .bearer_auth(&*jwt)
        .json(&req_body)
        .send()
        .await
        .map_err(|err| format!("Gagal membuat tiket pairing cloud: {err}"))?;

    let status = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let (code, server_msg) = parse_api_error_msg(status, &body_text);
        return Err(map_license_rejection_err(
            db_state,
            status,
            code.as_deref(),
            &server_msg,
        ));
    }

    let ticket_resp: CreatePairingTicketApiResponse = serde_json::from_str(&body_text)
        .map_err(|err| format!("Format respons tiket pairing tidak valid: {err}"))?;
    let e2ee_b64 = maybe_e2ee.map(|k| Zeroizing::new(STANDARD.encode(*k)));
    let qr_payload = build_cloud_pairing_qr_payload(
        &base_url,
        &ticket_resp.ticket_code,
        &school_code,
        &ticket_resp.role,
        e2ee_b64.as_deref().map(String::as_str),
    )?;
    let qr_payload_json = serde_json::to_string(&qr_payload)
        .map_err(|err| format!("Gagal menyerialisasi payload QR pairing: {err}"))?;

    Ok(PairingTicketResult {
        ticket_code: ticket_resp.ticket_code,
        role: ticket_resp.role,
        counselor_id: ticket_resp.counselor_id,
        expires_at: ticket_resp.expires_at,
        qr_payload,
        qr_payload_json,
    })
}

pub async fn pro_sync_list_cloud_devices_svc(
    db_state: &DbState,
) -> Result<Vec<CloudPairedDevice>, String> {
    guard_pro_sync(db_state)?;
    let AuthContext { cfg, jwt, .. } = read_auth_context(db_state, false)?;
    let base_url = validate_pro_sync_base_url(&cfg.api_base_url)?;
    let client = build_http_client()?;
    let url = format!("{base_url}/api/v1/devices");
    let resp = client
        .get(&url)
        .bearer_auth(&*jwt)
        .send()
        .await
        .map_err(|err| format!("Gagal mengambil daftar perangkat cloud: {err}"))?;

    let status = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let (code, server_msg) = parse_api_error_msg(status, &body_text);
        return Err(map_license_rejection_err(
            db_state,
            status,
            code.as_deref(),
            &server_msg,
        ));
    }

    let parsed: ListDevicesApiResponse = serde_json::from_str(&body_text)
        .map_err(|err| format!("Format daftar perangkat cloud tidak valid: {err}"))?;
    let devices: Vec<CloudPairedDevice> = parsed
        .devices
        .into_iter()
        .map(|d| CloudPairedDevice {
            school_id: d.school_id,
            device_id: d.device_id,
            device_name: d.device_name,
            device_type: d.device_type,
            role: d.role,
            counselor_id: d.counselor_id,
            is_revoked: d.is_revoked != 0,
            last_seen_at: d.last_seen_at,
            created_at: d.created_at,
            updated_at: d.updated_at,
        })
        .collect();

    if let Ok(guard) = db_state.lock_conn()
        && let Some(conn) = guard.as_ref()
    {
        for d in &devices {
            let _ = conn.execute(
                "UPDATE paired_devices SET is_revoked = $1, updated_at = $2 WHERE device_id = $3;",
                params![i64::from(d.is_revoked), d.updated_at, d.device_id],
            );
        }
    }

    Ok(devices)
}

pub async fn pro_sync_revoke_cloud_device_svc(
    db_state: &DbState,
    gdrive_state: &GdriveState,
    device_id: String,
) -> Result<(), String> {
    guard_pro_sync(db_state)?;
    let clean_id = device_id.trim().to_string();
    if clean_id.is_empty() {
        return Err("ID perangkat tidak boleh kosong.".to_string());
    }
    let AuthContext { cfg, jwt, .. } = read_auth_context(db_state, false)?;
    let base_url = validate_pro_sync_base_url(&cfg.api_base_url)?;
    let client = build_http_client()?;
    let url = format!("{base_url}/api/v1/devices/{clean_id}/revoke");
    let resp = client
        .post(&url)
        .bearer_auth(&*jwt)
        .send()
        .await
        .map_err(|err| format!("Gagal mencabut perangkat cloud: {err}"))?;

    let status = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let (code, server_msg) = parse_api_error_msg(status, &body_text);
        return Err(map_license_rejection_err(
            db_state,
            status,
            code.as_deref(),
            &server_msg,
        ));
    }

    {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        let _ = conn.execute(
            "UPDATE paired_devices SET is_revoked = 1, updated_at = $1 WHERE device_id = $2;",
            params![now_utc_iso(), clean_id],
        );
    }
    gdrive_state.mark_dirty();
    Ok(())
}

fn ensure_sync_uuid_for_table(conn: &Connection, table: &str) -> Result<(), String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT rowid FROM {table} WHERE sync_uuid IS NULL OR trim(sync_uuid) = '';"
        ))
        .map_err(|err| format!("Gagal memindai sync_uuid {table}: {err}"))?;
    let rowids: Vec<i64> = stmt
        .query_map([], |r| r.get(0))
        .map_err(|err| err.to_string())?
        .filter_map(Result::ok)
        .collect();
    drop(stmt);
    for rid in rowids {
        let uuid = generate_uuid_v4()?;
        conn.execute(
            &format!("UPDATE {table} SET sync_uuid = $1 WHERE rowid = $2;"),
            params![uuid, rid],
        )
        .map_err(|err| format!("Gagal mengisi sync_uuid {table}: {err}"))?;
    }
    Ok(())
}

fn should_push_ts(updated_at: &str, last_push_at: Option<&str>) -> bool {
    let Some(since) = last_push_at.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    norm_utc_ts(updated_at) >= norm_utc_ts(since)
}

fn build_push_batches_on_conn(
    conn: &Connection,
    e2ee_key: &[u8; 32],
    last_push_at: Option<&str>,
) -> Result<PushBatches, String> {
    for tbl in ["students", "bk_journals", "counseling_records", "bk_case_documents"] {
        ensure_sync_uuid_for_table(conn, tbl)?;
    }

    // 1. school_profile_sync
    struct SchoolProfileRow {
        school_name: String,
        address: String,
        phone: String,
        principal_name: String,
        npsn: String,
        education_level: String,
        school_email: String,
        school_website: String,
        coordinator_name: String,
        active_academic_year: String,
        logo_left: String,
        logo_b64: String,
        updated_at: String,
    }
    let school_profile_sync = {
        let row = conn
            .query_row(
                "SELECT COALESCE(school_name, ''), COALESCE(address, ''),
                        CASE WHEN trim(COALESCE(school_phone, '')) <> '' THEN school_phone ELSE COALESCE(phone_email, '') END,
                        COALESCE(principal_name, ''), COALESCE(npsn, ''), COALESCE(education_level, ''),
                        COALESCE(school_email, ''), COALESCE(school_website, ''), COALESCE(coordinator_name, ''),
                        COALESCE(active_academic_year, '2025/2026'),
                        COALESCE(logo_left_data_url, ''), COALESCE(logo_base64, ''), COALESCE(updated_at, '')
                 FROM school_settings WHERE id = 1 LIMIT 1;",
                [],
                |r| {
                    Ok(SchoolProfileRow {
                        school_name: r.get(0)?,
                        address: r.get(1)?,
                        phone: r.get(2)?,
                        principal_name: r.get(3)?,
                        npsn: r.get(4)?,
                        education_level: r.get(5)?,
                        school_email: r.get(6)?,
                        school_website: r.get(7)?,
                        coordinator_name: r.get(8)?,
                        active_academic_year: r.get(9)?,
                        logo_left: r.get(10)?,
                        logo_b64: r.get(11)?,
                        updated_at: r.get(12)?,
                    })
                },
            )
            .ok();
        if let Some(sp) = row {
            if should_push_ts(&sp.updated_at, last_push_at) {
                let chosen_logo = if !sp.logo_left.trim().is_empty() { sp.logo_left } else { sp.logo_b64 };
                let logo_safe = if chosen_logo.len() <= MAX_SYNC_LOGO_BYTES {
                    Some(chosen_logo)
                } else {
                    None
                };
                let payload_json = serde_json::to_string(&json!({
                    "npsn": sp.npsn,
                    "education_level": sp.education_level,
                    "school_email": sp.school_email,
                    "school_website": sp.school_website,
                    "coordinator_name": sp.coordinator_name,
                    "active_academic_year": sp.active_academic_year,
                    "logo_data_url": logo_safe,
                }))
                .unwrap_or_else(|_| "{}".to_string());
                vec![json!({
                    "profile_key": "default",
                    "school_name": sp.school_name,
                    "address": sp.address,
                    "phone": sp.phone,
                    "principal_name": sp.principal_name,
                    "payload_json": payload_json,
                    "updated_at": norm_utc_ts(&sp.updated_at),
                    "deleted_at": JsonValue::Null,
                })]
            } else {
                Vec::new()
            }
        } else {
            Vec::new()
        }
    };

    // 2. counselors_sync
    let mut counselors_sync = Vec::new();
    (|| -> rightkit_db::rusqlite::Result<()> {
        let mut stmt = conn.prepare(
            "SELECT id, name, COALESCE(nip, ''), is_active, COALESCE(updated_at, ''), deleted_at
             FROM bk_counselors;",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let updated_at: String = r.get(4)?;
            if !should_push_ts(&updated_at, last_push_at) {
                continue;
            }
            counselors_sync.push(json!({
                "counselor_id": r.get::<_, String>(0)?,
                "name": r.get::<_, String>(1)?,
                "nip": r.get::<_, String>(2)?,
                "email": JsonValue::Null,
                "is_active": r.get::<_, i64>(3)?,
                "updated_at": norm_utc_ts(&updated_at),
                "deleted_at": r.get::<_, Option<String>>(5)?.map(|d| norm_utc_ts(&d)),
            }));
        }
        Ok(())
    })()
    .map_err(|err| format!("Gagal membaca daftar konselor untuk sync: {err}"))?;

    // 3. students_directory (hanya siswa aktif yang dikirim sebagai aktif; alumni/nonaktif ditandai soft-delete saat berubah)
    let mut students_directory = Vec::new();
    (|| -> rightkit_db::rusqlite::Result<()> {
        let mut stmt = conn.prepare(
            "SELECT sync_uuid, COALESCE(nisn, ''), full_name, class_name, COALESCE(gender, 'L'),
                    COALESCE(status, 'active'), COALESCE(updated_at, ''), deleted_at
             FROM students
             WHERE sync_uuid IS NOT NULL AND trim(sync_uuid) <> '';",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let raw_status: String = r.get(5)?;
            let updated_at: String = r.get(6)?;
            let deleted_at: Option<String> = r.get(7)?;
            let is_active = is_student_active_status(&raw_status) && deleted_at.is_none();
            if !is_active && last_push_at.is_none() {
                continue;
            }
            let effective_updated = match deleted_at.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(del) => {
                    let u = norm_utc_ts(&updated_at);
                    let d = norm_utc_ts(del);
                    if d > u { d } else { u }
                }
                None => {
                    if updated_at.trim().is_empty() && !is_active {
                        now_utc_iso()
                    } else {
                        norm_utc_ts(&updated_at)
                    }
                }
            };
            if !should_push_ts(&effective_updated, last_push_at) {
                continue;
            }
            let sync_status = if is_active {
                "active".to_string()
            } else {
                let low = raw_status.trim().to_ascii_lowercase();
                if is_student_active_status(&low) {
                    "inactive".to_string()
                } else {
                    low
                }
            };
            let sync_deleted_at = if is_active {
                None
            } else {
                Some(
                    deleted_at
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(norm_utc_ts)
                        .unwrap_or_else(|| effective_updated.clone()),
                )
            };
            students_directory.push(json!({
                "student_uuid": r.get::<_, String>(0)?,
                "nisn": r.get::<_, String>(1)?,
                "full_name": r.get::<_, String>(2)?,
                "class_name": r.get::<_, String>(3)?,
                "gender": r.get::<_, String>(4)?,
                "status": sync_status,
                "updated_at": effective_updated,
                "deleted_at": sync_deleted_at,
            }));
        }
        Ok(())
    })()
    .map_err(|err| format!("Gagal membaca direktori siswa untuk sync: {err}"))?;

    // 4. attendance_logs
    let mut attendance_logs = Vec::new();
    (|| -> rightkit_db::rusqlite::Result<()> {
        let mut stmt = conn.prepare(
            "SELECT id, student_uuid, log_date, status, notes, recorded_by_counselor_id,
                    updated_at, deleted_at
             FROM attendance_logs;",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let updated_at: String = r.get(6)?;
            if !should_push_ts(&updated_at, last_push_at) {
                continue;
            }
            attendance_logs.push(json!({
                "record_id": r.get::<_, String>(0)?,
                "student_uuid": r.get::<_, String>(1)?,
                "date": r.get::<_, String>(2)?,
                "status": r.get::<_, String>(3)?,
                "notes": r.get::<_, Option<String>>(4)?,
                "recorded_by": r.get::<_, Option<String>>(5)?,
                "updated_at": norm_utc_ts(&updated_at),
                "deleted_at": r.get::<_, Option<String>>(7)?.map(|d| norm_utc_ts(&d)),
            }));
        }
        Ok(())
    })()
    .map_err(|err| format!("Gagal membaca log absensi untuk sync: {err}"))?;

    // 5. behavior_points
    let mut behavior_points = Vec::new();
    (|| -> rightkit_db::rusqlite::Result<()> {
        let mut stmt = conn.prepare(
            "SELECT id, student_uuid, category, points, title, notes, occurred_at,
                    recorded_by_counselor_id, updated_at, deleted_at
             FROM behavior_points;",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let updated_at: String = r.get(8)?;
            if !should_push_ts(&updated_at, last_push_at) {
                continue;
            }
            let title: String = r.get(4)?;
            let notes: Option<String> = r.get(5)?;
            let description = match notes.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(n) => format!("{title}\n{n}"),
                None => title,
            };
            behavior_points.push(json!({
                "record_id": r.get::<_, String>(0)?,
                "student_uuid": r.get::<_, String>(1)?,
                "category": r.get::<_, String>(2)?,
                "points": r.get::<_, i64>(3)?,
                "description": description,
                "occurred_at": r.get::<_, String>(6)?,
                "recorded_by": r.get::<_, Option<String>>(7)?,
                "updated_at": norm_utc_ts(&updated_at),
                "deleted_at": r.get::<_, Option<String>>(9)?.map(|d| norm_utc_ts(&d)),
            }));
        }
        Ok(())
    })()
    .map_err(|err| format!("Gagal membaca poin perilaku untuk sync: {err}"))?;

    // 6. e2ee_bk_deltas (jurnal BK, catatan konseling, & dokumen kasus terenkripsi client-side)
    let mut e2ee_bk_deltas = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT sync_uuid, tanggal, waktu_jp, bidang_layanan, komponen_layanan, jenis_kegiatan,
                        sasaran, jumlah_peserta, jumlah_laki, jumlah_perempuan, uraian_kegiatan,
                        hasil_tindak_lanjut, counselor_id, COALESCE(updated_at, ''), deleted_at
                 FROM bk_journals WHERE sync_uuid IS NOT NULL;",
            )
            .map_err(|err| format!("Gagal membaca jurnal BK untuk E2EE sync: {err}"))?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, i64>(7)?,
                    r.get::<_, i64>(8)?,
                    r.get::<_, i64>(9)?,
                    r.get::<_, String>(10)?,
                    r.get::<_, String>(11)?,
                    r.get::<_, Option<String>>(12)?,
                    r.get::<_, String>(13)?,
                    r.get::<_, Option<String>>(14)?,
                ))
            })
            .map_err(|err| err.to_string())?;
        for row in rows {
            let (
                suuid, tanggal, waktu_jp, bidang_layanan, komponen_layanan, jenis_kegiatan,
                sasaran, jumlah_peserta, jumlah_laki, jumlah_perempuan, uraian_kegiatan,
                hasil_tindak_lanjut, counselor_id, updated_at, deleted_at,
            ) = row.map_err(|err| err.to_string())?;
            if !should_push_ts(&updated_at, last_push_at) {
                continue;
            }
            let plain = serde_json::to_string(&E2eeEnvelopePayload {
                entity_type: "bk_journal".to_string(),
                sync_uuid: suuid.clone(),
                data: json!({
                    "tanggal": tanggal,
                    "waktu_jp": waktu_jp,
                    "bidang_layanan": bidang_layanan,
                    "komponen_layanan": komponen_layanan,
                    "jenis_kegiatan": jenis_kegiatan,
                    "sasaran": sasaran,
                    "jumlah_peserta": jumlah_peserta,
                    "jumlah_laki": jumlah_laki,
                    "jumlah_perempuan": jumlah_perempuan,
                    "uraian_kegiatan": uraian_kegiatan,
                    "hasil_tindak_lanjut": hasil_tindak_lanjut,
                    "counselor_id": counselor_id,
                }),
            })
            .map_err(|err| err.to_string())?;
            let (ciphertext, iv) = encrypt_e2ee_delta(e2ee_key, &plain)?;
            e2ee_bk_deltas.push(json!({
                "record_id": format!("bk_journal:{suuid}"),
                "counselor_id": counselor_id,
                "student_uuid": JsonValue::Null,
                "ciphertext": ciphertext,
                "iv": iv,
                "key_version": 1,
                "updated_at": norm_utc_ts(&updated_at),
                "deleted_at": deleted_at.map(|d| norm_utc_ts(&d)),
            }));
        }
    }
    {
        let mut stmt = conn
            .prepare(
                "SELECT c.sync_uuid, s.sync_uuid, c.session_date, c.session_number, c.service_type,
                        c.referral_source, c.symptoms, c.diagnosis, c.counseling_approach,
                        c.summary, c.follow_up_plan, c.next_session_date, c.counselor_id,
                        COALESCE(c.updated_at, ''), c.deleted_at
                 FROM counseling_records c
                 JOIN students s ON s.id = c.student_id
                 WHERE c.sync_uuid IS NOT NULL AND s.sync_uuid IS NOT NULL;",
            )
            .map_err(|err| format!("Gagal membaca catatan konseling untuk E2EE sync: {err}"))?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, String>(9)?,
                    r.get::<_, String>(10)?,
                    r.get::<_, String>(11)?,
                    r.get::<_, Option<String>>(12)?,
                    r.get::<_, String>(13)?,
                    r.get::<_, Option<String>>(14)?,
                ))
            })
            .map_err(|err| err.to_string())?;
        for row in rows {
            let (
                suuid, student_uuid, session_date, session_number, service_type,
                referral_source, symptoms, diagnosis, counseling_approach,
                summary, follow_up_plan, next_session_date, counselor_id,
                updated_at, deleted_at,
            ) = row.map_err(|err| err.to_string())?;
            if !should_push_ts(&updated_at, last_push_at) {
                continue;
            }
            let plain = serde_json::to_string(&E2eeEnvelopePayload {
                entity_type: "counseling_record".to_string(),
                sync_uuid: suuid.clone(),
                data: json!({
                    "student_uuid": student_uuid,
                    "session_date": session_date,
                    "session_number": session_number,
                    "service_type": service_type,
                    "referral_source": referral_source,
                    "symptoms": symptoms,
                    "diagnosis": diagnosis,
                    "counseling_approach": counseling_approach,
                    "summary": summary,
                    "follow_up_plan": follow_up_plan,
                    "next_session_date": next_session_date,
                    "counselor_id": counselor_id,
                }),
            })
            .map_err(|err| err.to_string())?;
            let (ciphertext, iv) = encrypt_e2ee_delta(e2ee_key, &plain)?;
            e2ee_bk_deltas.push(json!({
                "record_id": format!("counseling_record:{suuid}"),
                "counselor_id": counselor_id,
                "student_uuid": student_uuid,
                "ciphertext": ciphertext,
                "iv": iv,
                "key_version": 1,
                "updated_at": norm_utc_ts(&updated_at),
                "deleted_at": deleted_at.map(|d| norm_utc_ts(&d)),
            }));
        }
    }
    {
        let mut stmt = conn
            .prepare(
                "SELECT d.sync_uuid, s.sync_uuid, d.doc_type, d.document_number, d.event_date,
                        d.event_time, d.location, d.payload_json, d.summary, d.counselor_id,
                        d.share_with_parent, COALESCE(d.updated_at, ''), d.deleted_at
                 FROM bk_case_documents d
                 LEFT JOIN students s ON s.id = d.student_id
                 WHERE d.sync_uuid IS NOT NULL;",
            )
            .map_err(|err| format!("Gagal membaca dokumen kasus untuk E2EE sync: {err}"))?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, Option<String>>(9)?,
                    r.get::<_, i64>(10)?,
                    r.get::<_, String>(11)?,
                    r.get::<_, Option<String>>(12)?,
                ))
            })
            .map_err(|err| err.to_string())?;
        for row in rows {
            let (
                suuid, student_uuid, doc_type, document_number, event_date,
                event_time, location, payload_json, summary, counselor_id,
                share_with_parent, updated_at, deleted_at,
            ) = row.map_err(|err| err.to_string())?;
            if !should_push_ts(&updated_at, last_push_at) {
                continue;
            }
            let plain = serde_json::to_string(&E2eeEnvelopePayload {
                entity_type: "bk_case_document".to_string(),
                sync_uuid: suuid.clone(),
                data: json!({
                    "student_uuid": student_uuid,
                    "doc_type": doc_type,
                    "document_number": document_number,
                    "event_date": event_date,
                    "event_time": event_time,
                    "location": location,
                    "payload_json": payload_json,
                    "summary": summary,
                    "counselor_id": counselor_id,
                    "share_with_parent": share_with_parent,
                }),
            })
            .map_err(|err| err.to_string())?;
            let (ciphertext, iv) = encrypt_e2ee_delta(e2ee_key, &plain)?;
            e2ee_bk_deltas.push(json!({
                "record_id": format!("bk_case_document:{suuid}"),
                "counselor_id": counselor_id,
                "student_uuid": student_uuid,
                "ciphertext": ciphertext,
                "iv": iv,
                "key_version": 1,
                "updated_at": norm_utc_ts(&updated_at),
                "deleted_at": deleted_at.map(|d| norm_utc_ts(&d)),
            }));
        }
    }

    // 7. parent_portal_views (Data Minimization — TANPA plaintext PIN/token/konseling/asesmen/sosiometri/konferensi/referral)
    let parent_portal_views = build_parent_portal_views_batch_on_conn(conn, last_push_at)?;

    Ok(PushBatches {
        school_profile_sync,
        counselors_sync,
        students_directory,
        attendance_logs,
        behavior_points,
        e2ee_bk_deltas,
        parent_portal_views,
    })
}

pub(crate) fn build_parent_portal_views_batch_on_conn(
    conn: &Connection,
    last_push_at: Option<&str>,
) -> Result<Vec<JsonValue>, String> {
    let mut out = Vec::new();
    let mut stmt = conn
        .prepare(
            "SELECT p.student_id, p.student_uuid, COALESCE(s.nisn, ''), p.token_prefix,
                    p.portal_token_hash, p.access_pin, p.token_version, p.is_active,
                    COALESCE(s.status, 'active'), p.updated_at, COALESCE(s.updated_at, ''), s.deleted_at
             FROM parent_portal_access p
             JOIN students s ON s.id = p.student_id;",
        )
        .map_err(|err| format!("Gagal membaca akses portal wali untuk sync: {err}"))?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, i64>(6)?,
                r.get::<_, i64>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, String>(10)?,
                r.get::<_, Option<String>>(11)?,
            ))
        })
        .map_err(|err| err.to_string())?;
    for row in rows {
        let (
            student_id, student_uuid, nisn, token_prefix, token_hash, raw_pin,
            token_version, local_active, student_status, p_updated, s_updated, s_deleted,
        ) = row.map_err(|err| err.to_string())?;
        let access_pin = Zeroizing::new(raw_pin);

        let effective_updated = if norm_utc_ts(&s_updated) > norm_utc_ts(&p_updated) {
            norm_utc_ts(&s_updated)
        } else {
            norm_utc_ts(&p_updated)
        };
        if !should_push_ts(&effective_updated, last_push_at) {
            continue;
        }

        let pin_hash = sha256_hex_str(&access_pin);
        let student_is_active = is_student_active_status(&student_status) && s_deleted.is_none();

        let (is_active, summary_payload_json) = if student_is_active && local_active != 0 {
            let preview = bk_build_parent_portal_payload_preview_on_conn(conn, student_id)?;
            let s = serde_json::to_string(&preview).map_err(|err| err.to_string())?;
            (1i64, s)
        } else {
            (0i64, "{}".to_string())
        };

        out.push(json!({
            "student_uuid": student_uuid,
            "nisn": nisn,
            "token_prefix": token_prefix,
            "token_hash": token_hash,
            "pin_hash": pin_hash,
            "token_version": token_version,
            "is_active": is_active,
            "summary_payload_json": summary_payload_json,
            "last_accessed_at": JsonValue::Null,
            "updated_at": effective_updated,
            "deleted_at": s_deleted.map(|d| norm_utc_ts(&d)),
        }));
    }
    Ok(out)
}

async fn push_table_batches(
    client: &reqwest::Client,
    db_state: &DbState,
    base_url: &str,
    jwt: &str,
    table: &str,
    items: &[JsonValue],
) -> Result<(usize, bool), String> {
    if items.is_empty() {
        return Ok((0, false));
    }
    let url = format!("{base_url}/api/v1/sync/push");
    let mut pushed = 0usize;
    let mut grace = false;
    for chunk in items.chunks(MAX_BATCH_ITEMS) {
        let resp = client
            .post(&url)
            .bearer_auth(jwt)
            .json(&json!({
                "table": table,
                "items": chunk,
            }))
            .send()
            .await
            .map_err(|err| format!("Gagal mengirim batch {table} ke cloud: {err}"))?;
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            let (code, server_msg) = parse_api_error_msg(status, &body_text);
            return Err(map_license_rejection_err(
                db_state,
                status,
                code.as_deref(),
                &server_msg,
            ));
        }
        if let Ok(parsed) = serde_json::from_str::<PushApiResponse>(&body_text)
            && parsed.grace_period.unwrap_or(false)
        {
            grace = true;
        }
        pushed += chunk.len();
    }
    Ok((pushed, grace))
}

async fn pull_table_paginated(
    client: &reqwest::Client,
    db_state: &DbState,
    base_url: &str,
    jwt: &str,
    table: &str,
    initial_since: &str,
) -> Result<(Vec<JsonValue>, bool), String> {
    let mut collected = Vec::new();
    let mut cursor = initial_since.to_string();
    let mut grace = false;
    let url = format!("{base_url}/api/v1/sync/pull");

    loop {
        let resp = client
            .get(&url)
            .bearer_auth(jwt)
            .query(&[
                ("table", table),
                ("since", cursor.as_str()),
                ("limit", "200"),
            ])
            .send()
            .await
            .map_err(|err| format!("Gagal menarik delta {table} dari cloud: {err}"))?;
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            let (code, server_msg) = parse_api_error_msg(status, &body_text);
            return Err(map_license_rejection_err(
                db_state,
                status,
                code.as_deref(),
                &server_msg,
            ));
        }
        let page: PullApiResponse = serde_json::from_str(&body_text)
            .map_err(|err| format!("Format respons pull {table} tidak valid: {err}"))?;
        if page.grace_period.unwrap_or(false) {
            grace = true;
        }
        let count = page.items.len();
        collected.extend(page.items);
        let next_since = page.next_since.unwrap_or_default();
        if count < MAX_BATCH_ITEMS || next_since.is_empty() || next_since == cursor {
            break;
        }
        cursor = next_since;
    }

    Ok((collected, grace))
}

fn json_opt_str(v: &JsonValue, key: &str) -> Option<String> {
    v.get(key)
        .and_then(JsonValue::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn json_str(v: &JsonValue, key: &str) -> String {
    v.get(key)
        .and_then(JsonValue::as_str)
        .unwrap_or("")
        .to_string()
}

pub(crate) fn apply_pull_merge_on_conn(
    conn: &Connection,
    e2ee_key: &[u8; 32],
    att_items: &[JsonValue],
    beh_items: &[JsonValue],
    e2ee_items: &[JsonValue],
    summary: &mut ProSyncRunSummary,
) -> Result<Option<String>, String> {
    let acad_year: String = conn
        .query_row(
            "SELECT COALESCE(NULLIF(trim(active_academic_year), ''), '2025/2026')
             FROM school_settings WHERE id = 1;",
            [],
            |r| r.get(0),
        )
        .unwrap_or_else(|_| "2025/2026".to_string());

    conn.execute_batch("SAVEPOINT sp_pro_sync_pull;")
        .map_err(|err| format!("Gagal memulai transaksi pull Pro Sync: {err}"))?;

    let result: Result<Option<String>, String> = (|| {
        let mut max_pulled_ts: Option<String> = None;
        let mut track_ts = |ts: &str| {
            let norm = norm_utc_ts(ts);
            if max_pulled_ts.as_deref().is_none_or(|cur| norm.as_str() > cur) {
                max_pulled_ts = Some(norm);
            }
        };

        // 1. attendance_logs LWW
        for item in att_items {
            let Some(record_id) = json_opt_str(item, "record_id") else {
                summary.pulled_attendance_skipped += 1;
                continue;
            };
            let Some(student_uuid) = json_opt_str(item, "student_uuid") else {
                summary.pulled_attendance_skipped += 1;
                continue;
            };
            let Some(log_date) = json_opt_str(item, "date") else {
                summary.pulled_attendance_skipped += 1;
                continue;
            };
            let Some(inc_updated_raw) = json_opt_str(item, "updated_at") else {
                summary.pulled_attendance_skipped += 1;
                continue;
            };
            let inc_updated = norm_utc_ts(&inc_updated_raw);
            track_ts(&inc_updated);

            let status = json_str(item, "status");
            if !matches!(
                status.as_str(),
                "hadir" | "terlambat" | "izin" | "sakit" | "alpa"
            ) {
                summary.pulled_attendance_skipped += 1;
                continue;
            }
            let notes = json_opt_str(item, "notes");
            let recorded_by = json_opt_str(item, "recorded_by");
            let deleted_at = json_opt_str(item, "deleted_at").map(|d| norm_utc_ts(&d));

            let student_id: Option<i64> = conn
                .query_row(
                    "SELECT id FROM students WHERE sync_uuid = $1 LIMIT 1;",
                    [&student_uuid],
                    |r| r.get(0),
                )
                .ok();
            let Some(sid) = student_id else {
                summary.pulled_attendance_skipped += 1;
                continue;
            };

            let existing: Option<(String, String)> = conn
                .query_row(
                    "SELECT id, updated_at FROM attendance_logs
                     WHERE id = $1 OR (student_uuid = $2 AND log_date = $3) OR (student_id = $4 AND log_date = $3)
                     ORDER BY CASE WHEN deleted_at IS NULL THEN 0 ELSE 1 END ASC, updated_at DESC
                     LIMIT 1;",
                    params![record_id, student_uuid, log_date, sid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .ok();

            if let Some((existing_id, prev_updated)) = existing {
                if norm_utc_ts(&prev_updated) >= inc_updated {
                    summary.pulled_attendance_skipped += 1;
                    continue;
                }
                conn.execute(
                    "UPDATE attendance_logs
                     SET student_id = $1, student_uuid = $2, status = $3, notes = $4,
                         recorded_by_counselor_id = COALESCE($5, recorded_by_counselor_id),
                         updated_at = $6, deleted_at = $7
                     WHERE id = $8;",
                    params![sid, student_uuid, status, notes, recorded_by, inc_updated, deleted_at, existing_id],
                )
                .map_err(|err| format!("Gagal memperbarui attendance_logs dari cloud: {err}"))?;
                summary.pulled_attendance_applied += 1;
            } else {
                conn.execute(
                    "INSERT INTO attendance_logs (
                        id, student_id, student_uuid, academic_year, log_date, status,
                        recorded_by_counselor_id, recorded_by_device, notes, updated_at, deleted_at
                     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'cloud', $8, $9, $10)
                     ON CONFLICT(student_uuid, log_date) DO UPDATE SET
                        student_id = excluded.student_id,
                        status = excluded.status,
                        notes = excluded.notes,
                        recorded_by_counselor_id = COALESCE(excluded.recorded_by_counselor_id, attendance_logs.recorded_by_counselor_id),
                        updated_at = excluded.updated_at,
                        deleted_at = excluded.deleted_at
                     WHERE excluded.updated_at > attendance_logs.updated_at;",
                    params![
                        record_id, sid, student_uuid, acad_year, log_date, status,
                        recorded_by, notes, inc_updated, deleted_at
                    ],
                )
                .map_err(|err| format!("Gagal menyisipkan attendance_logs dari cloud: {err}"))?;
                summary.pulled_attendance_applied += 1;
            }
        }

        // 2. behavior_points LWW
        for item in beh_items {
            let Some(record_id) = json_opt_str(item, "record_id") else {
                summary.pulled_behavior_skipped += 1;
                continue;
            };
            let Some(student_uuid) = json_opt_str(item, "student_uuid") else {
                summary.pulled_behavior_skipped += 1;
                continue;
            };
            let Some(inc_updated_raw) = json_opt_str(item, "updated_at") else {
                summary.pulled_behavior_skipped += 1;
                continue;
            };
            let inc_updated = norm_utc_ts(&inc_updated_raw);
            track_ts(&inc_updated);

            let category = json_str(item, "category");
            if !matches!(category.as_str(), "pelanggaran" | "prestasi") {
                summary.pulled_behavior_skipped += 1;
                continue;
            }
            let points = item.get("points").and_then(JsonValue::as_i64).unwrap_or(0);
            let description = json_str(item, "description");
            let (title, notes) = match description.split_once('\n') {
                Some((t, n)) => (t.to_string(), Some(n.to_string())),
                None => (
                    if description.trim().is_empty() {
                        "Catatan Perilaku".to_string()
                    } else {
                        description
                    },
                    None,
                ),
            };
            let occurred_at = json_opt_str(item, "occurred_at").unwrap_or_else(|| inc_updated.clone());
            let recorded_by = json_opt_str(item, "recorded_by");
            let deleted_at = json_opt_str(item, "deleted_at").map(|d| norm_utc_ts(&d));

            let student_id: Option<i64> = conn
                .query_row(
                    "SELECT id FROM students WHERE sync_uuid = $1 LIMIT 1;",
                    [&student_uuid],
                    |r| r.get(0),
                )
                .ok();
            let Some(sid) = student_id else {
                summary.pulled_behavior_skipped += 1;
                continue;
            };

            let existing_updated: Option<String> = conn
                .query_row(
                    "SELECT updated_at FROM behavior_points WHERE id = $1 LIMIT 1;",
                    [&record_id],
                    |r| r.get(0),
                )
                .ok();

            if let Some(prev_updated) = existing_updated {
                if norm_utc_ts(&prev_updated) >= inc_updated {
                    summary.pulled_behavior_skipped += 1;
                    continue;
                }
                conn.execute(
                    "UPDATE behavior_points
                     SET category = $1, title = $2, points = $3, notes = $4, occurred_at = $5,
                         recorded_by_counselor_id = COALESCE($6, recorded_by_counselor_id),
                         updated_at = $7, deleted_at = $8
                     WHERE id = $9;",
                    params![
                        category, title, points, notes, occurred_at, recorded_by,
                        inc_updated, deleted_at, record_id
                    ],
                )
                .map_err(|err| format!("Gagal memperbarui behavior_points dari cloud: {err}"))?;
                summary.pulled_behavior_applied += 1;
            } else {
                conn.execute(
                    "INSERT INTO behavior_points (
                        id, student_id, student_uuid, academic_year, occurred_at, category, title,
                        points, notes, recorded_by_counselor_id, recorded_by_device,
                        share_with_parent, updated_at, deleted_at
                     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'cloud', 1, $11, $12);",
                    params![
                        record_id, sid, student_uuid, acad_year, occurred_at, category, title,
                        points, notes, recorded_by, inc_updated, deleted_at
                    ],
                )
                .map_err(|err| format!("Gagal menyisipkan behavior_points dari cloud: {err}"))?;
                summary.pulled_behavior_applied += 1;
            }
        }

        // 3. e2ee_bk_deltas LWW (dekripsi client-side memakai e2ee_key)
        for item in e2ee_items {
            let Some(inc_updated_raw) = json_opt_str(item, "updated_at") else {
                summary.pulled_e2ee_skipped += 1;
                continue;
            };
            let inc_updated = norm_utc_ts(&inc_updated_raw);
            track_ts(&inc_updated);

            let Some(ct_b64) = json_opt_str(item, "ciphertext") else {
                summary.pulled_e2ee_skipped += 1;
                continue;
            };
            let Some(iv_b64) = json_opt_str(item, "iv") else {
                summary.pulled_e2ee_skipped += 1;
                continue;
            };
            let Ok(plain_json) = decrypt_e2ee_delta(e2ee_key, &ct_b64, &iv_b64) else {
                summary.pulled_e2ee_skipped += 1;
                continue;
            };
            let Ok(env) = serde_json::from_str::<E2eeEnvelopePayload>(&plain_json) else {
                summary.pulled_e2ee_skipped += 1;
                continue;
            };
            let deleted_at = json_opt_str(item, "deleted_at").map(|d| norm_utc_ts(&d));

            match env.entity_type.as_str() {
                "bk_journal" => {
                    let prev: Option<String> = conn
                        .query_row(
                            "SELECT COALESCE(updated_at, '') FROM bk_journals WHERE sync_uuid = $1 LIMIT 1;",
                            [&env.sync_uuid],
                            |r| r.get(0),
                        )
                        .ok();
                    if let Some(prev_ts) = prev {
                        if norm_utc_ts(&prev_ts) >= inc_updated {
                            summary.pulled_e2ee_skipped += 1;
                            continue;
                        }
                        conn.execute(
                            "UPDATE bk_journals
                             SET tanggal = $1, waktu_jp = $2, bidang_layanan = $3, komponen_layanan = $4,
                                 jenis_kegiatan = $5, sasaran = $6, jumlah_peserta = $7, jumlah_laki = $8,
                                 jumlah_perempuan = $9, uraian_kegiatan = $10, hasil_tindak_lanjut = $11,
                                 counselor_id = $12, updated_at = $13, deleted_at = $14
                             WHERE sync_uuid = $15;",
                            params![
                                json_str(&env.data, "tanggal"),
                                json_str(&env.data, "waktu_jp"),
                                json_str(&env.data, "bidang_layanan"),
                                json_str(&env.data, "komponen_layanan"),
                                json_str(&env.data, "jenis_kegiatan"),
                                json_str(&env.data, "sasaran"),
                                env.data.get("jumlah_peserta").and_then(JsonValue::as_i64).unwrap_or(0),
                                env.data.get("jumlah_laki").and_then(JsonValue::as_i64).unwrap_or(0),
                                env.data.get("jumlah_perempuan").and_then(JsonValue::as_i64).unwrap_or(0),
                                json_str(&env.data, "uraian_kegiatan"),
                                json_str(&env.data, "hasil_tindak_lanjut"),
                                json_opt_str(&env.data, "counselor_id"),
                                inc_updated,
                                deleted_at,
                                env.sync_uuid,
                            ],
                        )
                        .map_err(|err| format!("Gagal memperbarui bk_journals E2EE: {err}"))?;
                    } else {
                        conn.execute(
                            "INSERT INTO bk_journals (
                                tanggal, waktu_jp, bidang_layanan, komponen_layanan, jenis_kegiatan,
                                sasaran, jumlah_peserta, jumlah_laki, jumlah_perempuan, uraian_kegiatan,
                                hasil_tindak_lanjut, source_type, source_id, counselor_id,
                                sync_uuid, updated_at, deleted_at
                             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'manual',NULL,$12,$13,$14,$15);",
                            params![
                                json_str(&env.data, "tanggal"),
                                json_str(&env.data, "waktu_jp"),
                                json_str(&env.data, "bidang_layanan"),
                                json_str(&env.data, "komponen_layanan"),
                                json_str(&env.data, "jenis_kegiatan"),
                                json_str(&env.data, "sasaran"),
                                env.data.get("jumlah_peserta").and_then(JsonValue::as_i64).unwrap_or(0),
                                env.data.get("jumlah_laki").and_then(JsonValue::as_i64).unwrap_or(0),
                                env.data.get("jumlah_perempuan").and_then(JsonValue::as_i64).unwrap_or(0),
                                json_str(&env.data, "uraian_kegiatan"),
                                json_str(&env.data, "hasil_tindak_lanjut"),
                                json_opt_str(&env.data, "counselor_id"),
                                env.sync_uuid,
                                inc_updated,
                                deleted_at,
                            ],
                        )
                        .map_err(|err| format!("Gagal menyisipkan bk_journals E2EE: {err}"))?;
                    }
                    summary.pulled_e2ee_applied += 1;
                }
                "counseling_record" => {
                    let Some(suuid) = json_opt_str(&env.data, "student_uuid") else {
                        summary.pulled_e2ee_skipped += 1;
                        continue;
                    };
                    let student_id: Option<i64> = conn
                        .query_row(
                            "SELECT id FROM students WHERE sync_uuid = $1 LIMIT 1;",
                            [&suuid],
                            |r| r.get(0),
                        )
                        .ok();
                    let Some(sid) = student_id else {
                        summary.pulled_e2ee_skipped += 1;
                        continue;
                    };
                    let prev: Option<String> = conn
                        .query_row(
                            "SELECT COALESCE(updated_at, '') FROM counseling_records WHERE sync_uuid = $1 LIMIT 1;",
                            [&env.sync_uuid],
                            |r| r.get(0),
                        )
                        .ok();
                    if let Some(prev_ts) = prev {
                        if norm_utc_ts(&prev_ts) >= inc_updated {
                            summary.pulled_e2ee_skipped += 1;
                            continue;
                        }
                        conn.execute(
                            "UPDATE counseling_records
                             SET session_date = $1, session_number = $2, service_type = $3,
                                 referral_source = $4, symptoms = $5, diagnosis = $6,
                                 counseling_approach = $7, summary = $8, follow_up_plan = $9,
                                 next_session_date = $10, counselor_id = $11, updated_at = $12, deleted_at = $13
                             WHERE sync_uuid = $14;",
                            params![
                                json_str(&env.data, "session_date"),
                                env.data.get("session_number").and_then(JsonValue::as_i64).unwrap_or(1),
                                json_str(&env.data, "service_type"),
                                json_str(&env.data, "referral_source"),
                                json_str(&env.data, "symptoms"),
                                json_str(&env.data, "diagnosis"),
                                json_str(&env.data, "counseling_approach"),
                                json_str(&env.data, "summary"),
                                json_str(&env.data, "follow_up_plan"),
                                json_str(&env.data, "next_session_date"),
                                json_opt_str(&env.data, "counselor_id"),
                                inc_updated,
                                deleted_at,
                                env.sync_uuid,
                            ],
                        )
                        .map_err(|err| format!("Gagal memperbarui counseling_records E2EE: {err}"))?;
                    } else {
                        conn.execute(
                            "INSERT INTO counseling_records (
                                student_id, session_date, session_number, service_type, referral_source,
                                symptoms, diagnosis, counseling_approach, summary, follow_up_plan,
                                next_session_date, counselor_id, synced_at, sync_uuid, updated_at, deleted_at
                             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16);",
                            params![
                                sid,
                                json_str(&env.data, "session_date"),
                                env.data.get("session_number").and_then(JsonValue::as_i64).unwrap_or(1),
                                json_str(&env.data, "service_type"),
                                json_str(&env.data, "referral_source"),
                                json_str(&env.data, "symptoms"),
                                json_str(&env.data, "diagnosis"),
                                json_str(&env.data, "counseling_approach"),
                                json_str(&env.data, "summary"),
                                json_str(&env.data, "follow_up_plan"),
                                json_str(&env.data, "next_session_date"),
                                json_opt_str(&env.data, "counselor_id"),
                                inc_updated,
                                env.sync_uuid,
                                inc_updated,
                                deleted_at,
                            ],
                        )
                        .map_err(|err| format!("Gagal menyisipkan counseling_records E2EE: {err}"))?;
                    }
                    summary.pulled_e2ee_applied += 1;
                }
                "bk_case_document" => {
                    let doc_type = json_str(&env.data, "doc_type");
                    if !matches!(
                        doc_type.as_str(),
                        "home_visit" | "case_conference" | "informed_consent" | "referral"
                    ) {
                        summary.pulled_e2ee_skipped += 1;
                        continue;
                    }
                    let student_id: Option<i64> = json_opt_str(&env.data, "student_uuid").and_then(|su| {
                        conn.query_row(
                            "SELECT id FROM students WHERE sync_uuid = $1 LIMIT 1;",
                            [&su],
                            |r| r.get(0),
                        )
                        .ok()
                    });
                    let prev: Option<String> = conn
                        .query_row(
                            "SELECT COALESCE(updated_at, '') FROM bk_case_documents WHERE sync_uuid = $1 LIMIT 1;",
                            [&env.sync_uuid],
                            |r| r.get(0),
                        )
                        .ok();
                    if let Some(prev_ts) = prev {
                        if norm_utc_ts(&prev_ts) >= inc_updated {
                            summary.pulled_e2ee_skipped += 1;
                            continue;
                        }
                        conn.execute(
                            "UPDATE bk_case_documents
                             SET doc_type = $1, student_id = $2, event_date = $3, event_time = $4,
                                 location = $5, payload_json = $6, summary = $7, counselor_id = $8,
                                 share_with_parent = $9, updated_at = $10, deleted_at = $11
                             WHERE sync_uuid = $12;",
                            params![
                                doc_type,
                                student_id,
                                json_str(&env.data, "event_date"),
                                json_str(&env.data, "event_time"),
                                json_str(&env.data, "location"),
                                json_str(&env.data, "payload_json"),
                                json_str(&env.data, "summary"),
                                json_opt_str(&env.data, "counselor_id"),
                                env.data.get("share_with_parent").and_then(JsonValue::as_i64).unwrap_or(0),
                                inc_updated,
                                deleted_at,
                                env.sync_uuid,
                            ],
                        )
                        .map_err(|err| format!("Gagal memperbarui bk_case_documents E2EE: {err}"))?;
                    } else {
                        let doc_num = json_str(&env.data, "document_number");
                        let num_conflict: bool = !doc_num.trim().is_empty()
                            && conn
                                .query_row(
                                    "SELECT count(*) > 0 FROM bk_case_documents WHERE document_number = $1;",
                                    [&doc_num],
                                    |r| r.get(0),
                                )
                                .unwrap_or(false);
                        let final_num = if num_conflict {
                            format!("{doc_num}-{}", &env.sync_uuid[..6.min(env.sync_uuid.len())])
                        } else {
                            doc_num
                        };
                        conn.execute(
                            "INSERT INTO bk_case_documents (
                                doc_type, document_number, student_id, event_date, event_time,
                                location, payload_json, summary, counselor_id, share_with_parent,
                                sync_uuid, updated_at, deleted_at
                             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13);",
                            params![
                                doc_type,
                                final_num,
                                student_id,
                                json_str(&env.data, "event_date"),
                                json_str(&env.data, "event_time"),
                                json_str(&env.data, "location"),
                                json_str(&env.data, "payload_json"),
                                json_str(&env.data, "summary"),
                                json_opt_str(&env.data, "counselor_id"),
                                env.data.get("share_with_parent").and_then(JsonValue::as_i64).unwrap_or(0),
                                env.sync_uuid,
                                inc_updated,
                                deleted_at,
                            ],
                        )
                        .map_err(|err| format!("Gagal menyisipkan bk_case_documents E2EE: {err}"))?;
                    }
                    summary.pulled_e2ee_applied += 1;
                }
                _ => {
                    summary.pulled_e2ee_skipped += 1;
                }
            }
        }

        Ok(max_pulled_ts)
    })();

    match result {
        Ok(max_ts) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_pro_sync_pull;")
                .map_err(|err| format!("Gagal mengesahkan transaksi pull Pro Sync: {err}"))?;
            Ok(max_ts)
        }
        Err(err) => {
            let _ = conn.execute_batch(
                "ROLLBACK TO SAVEPOINT sp_pro_sync_pull; RELEASE SAVEPOINT sp_pro_sync_pull;",
            );
            Err(err)
        }
    }
}

pub async fn pro_sync_sync_now_svc(
    db_state: &DbState,
    gdrive_state: &GdriveState,
) -> Result<ProSyncRunSummary, String> {
    guard_pro_sync(db_state)?;
    let AuthContext { cfg, jwt, e2ee_key: maybe_e2ee } = read_auth_context(db_state, true)?;
    let e2ee_key = maybe_e2ee.unwrap();
    let base_url = validate_pro_sync_base_url(&cfg.api_base_url)?;
    let push_started_at = now_utc_iso();

    let batches = {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        build_push_batches_on_conn(conn, &e2ee_key, cfg.last_push_at.as_deref())?
    };

    let client = build_http_client()?;
    let mut summary = ProSyncRunSummary {
        synced_at: now_utc_iso(),
        ..Default::default()
    };

    let (n, g) = push_table_batches(&client, db_state, &base_url, &jwt, "school_profile_sync", &batches.school_profile_sync).await?;
    summary.pushed_school_profile = n;
    summary.grace_period |= g;

    let (n, g) = push_table_batches(&client, db_state, &base_url, &jwt, "counselors_sync", &batches.counselors_sync).await?;
    summary.pushed_counselors = n;
    summary.grace_period |= g;

    let (n, g) = push_table_batches(&client, db_state, &base_url, &jwt, "students_directory", &batches.students_directory).await?;
    summary.pushed_students = n;
    summary.grace_period |= g;

    let (n, g) = push_table_batches(&client, db_state, &base_url, &jwt, "attendance_logs", &batches.attendance_logs).await?;
    summary.pushed_attendance = n;
    summary.grace_period |= g;

    let (n, g) = push_table_batches(&client, db_state, &base_url, &jwt, "behavior_points", &batches.behavior_points).await?;
    summary.pushed_behavior_points = n;
    summary.grace_period |= g;

    let (n, g) = push_table_batches(&client, db_state, &base_url, &jwt, "e2ee_bk_deltas", &batches.e2ee_bk_deltas).await?;
    summary.pushed_e2ee_bk_deltas = n;
    summary.grace_period |= g;

    let (n, g) = push_table_batches(&client, db_state, &base_url, &jwt, "parent_portal_views", &batches.parent_portal_views).await?;
    summary.pushed_parent_portal_views = n;
    summary.grace_period |= g;

    let since = cfg
        .last_pull_at
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("1970-01-01T00:00:00.000Z");

    let (att_pull, g) = pull_table_paginated(&client, db_state, &base_url, &jwt, "attendance_logs", since).await?;
    summary.grace_period |= g;
    let (beh_pull, g) = pull_table_paginated(&client, db_state, &base_url, &jwt, "behavior_points", since).await?;
    summary.grace_period |= g;
    let (e2ee_pull, g) = pull_table_paginated(&client, db_state, &base_url, &jwt, "e2ee_bk_deltas", since).await?;
    summary.grace_period |= g;

    {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        let max_pull_ts = apply_pull_merge_on_conn(
            conn,
            &e2ee_key,
            &att_pull,
            &beh_pull,
            &e2ee_pull,
            &mut summary,
        )?;
        let new_pull_at = max_pull_ts.unwrap_or_else(|| since.to_string());
        let summary_json = serde_json::to_string(&summary).unwrap_or_else(|_| "{}".to_string());
        conn.execute(
            "UPDATE pro_sync_config
             SET last_push_at = $1, last_pull_at = $2, last_sync_summary_json = $3,
                 license_status = CASE WHEN $4 = 1 THEN 'grace' ELSE 'active' END,
                 updated_at = $5
             WHERE id = 1;",
            params![
                push_started_at,
                new_pull_at,
                summary_json,
                i64::from(summary.grace_period),
                summary.synced_at
            ],
        )
        .map_err(|err| format!("Gagal menyimpan status hasil Pro Sync: {err}"))?;
    }

    gdrive_state.mark_dirty();
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bk_admin::bk_generate_parent_portal_access_batch_on_conn;
    use crate::bk_admin::GenerateParentPortalBatchInput;
    use crate::db::{setup_pin_with_paths, DbPaths};
    use std::path::PathBuf;

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let unique = format!(
                "sigurubk_pro_sync_test_{label}_{}_{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            );
            let dir = std::env::temp_dir().join(unique);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn setup_unlocked(label: &str) -> (TempDirGuard, DbState) {
        let dir = TempDirGuard::new(label);
        let paths = DbPaths::from_dir(&dir.0);
        let state = DbState::new();
        {
            let mut guard = state.lock_conn().unwrap();
            setup_pin_with_paths(&mut guard, &paths, "123456".to_string()).unwrap();
        }
        (dir, state)
    }

    #[test]
    fn url_validation_allows_https_and_loopback_and_rejects_public_http() {
        assert_eq!(
            validate_pro_sync_base_url("https://api.sigurubk.com/").unwrap(),
            "https://api.sigurubk.com"
        );
        assert_eq!(
            validate_pro_sync_base_url("http://127.0.0.1:8787/").unwrap(),
            "http://127.0.0.1:8787"
        );
        assert_eq!(
            validate_pro_sync_base_url("http://localhost:8787").unwrap(),
            "http://localhost:8787"
        );
        for bad in [
            "http://example.com",
            "http://api.sigurubk.com",
            "http://192.168.1.10:8787",
            "http://127.0.0.1",
            "https://127.0.0.1:8787",
            "https://169.254.169.254",
            "https://10.0.0.1",
            "https://user:pass@api.sigurubk.com",
            "https://api.sigurubk.com?x=1",
            "ftp://api.sigurubk.com",
        ] {
            assert!(
                validate_pro_sync_base_url(bad).is_err(),
                "URL harus ditolak: {bad}"
            );
        }
    }

    #[test]
    fn dpapi_secrets_and_e2ee_bk_deltas_roundtrip() {
        let jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJkZXYtMSJ9.sig";
        let jwt_dpapi = protect_dpapi_str(jwt).unwrap();
        assert!(jwt_dpapi.starts_with(DPAPI_PREFIX));
        assert!(!jwt_dpapi.contains(jwt));
        assert_eq!(&*unprotect_dpapi_str(&jwt_dpapi).unwrap(), jwt);

        let key = generate_e2ee_key_32().unwrap();
        let key_dpapi = protect_e2ee_key(&key).unwrap();
        assert!(key_dpapi.starts_with(DPAPI_PREFIX));
        let key_back = unprotect_e2ee_key(&key_dpapi).unwrap();
        assert_eq!(&*key_back, &*key);

        let plaintext = r#"{"entity_type":"bk_journal","sync_uuid":"u-1","data":{"uraian":"Rahasia BK"}}"#;
        let (ct1, iv1) = encrypt_e2ee_delta(&key, plaintext).unwrap();
        let (ct2, iv2) = encrypt_e2ee_delta(&key, plaintext).unwrap();
        assert_ne!(iv1, iv2);
        assert_ne!(ct1, ct2);
        assert!(!ct1.contains("Rahasia BK"));
        assert_eq!(&*decrypt_e2ee_delta(&key_back, &ct1, &iv1).unwrap(), plaintext);

        let wrong_key = generate_e2ee_key_32().unwrap();
        assert!(decrypt_e2ee_delta(&wrong_key, &ct1, &iv1).is_err());
    }

    #[test]
    fn pairing_qr_payload_excludes_e2ee_key_for_piket_and_includes_for_counselor() {
        let piket_qr = build_cloud_pairing_qr_payload(
            "https://api.sigurubk.com",
            "TKT-PIKET",
            "SMKN1",
            "piket",
            Some("secret-key-should-never-leak"),
        )
        .unwrap();
        assert!(piket_qr.e2ee_key.is_none());
        let piket_json = serde_json::to_string(&piket_qr).unwrap();
        assert!(!piket_json.contains("e2ee_key"));
        assert!(!piket_json.contains("secret-key-should-never-leak"));

        let counselor_qr = build_cloud_pairing_qr_payload(
            "https://api.sigurubk.com",
            "TKT-BK",
            "SMKN1",
            "counselor",
            Some("YWJjZGVm"),
        )
        .unwrap();
        assert_eq!(counselor_qr.e2ee_key.as_deref(), Some("YWJjZGVm"));
        let counselor_json = serde_json::to_string(&counselor_qr).unwrap();
        assert!(counselor_json.contains("\"e2ee_key\":\"YWJjZGVm\""));
    }

    #[test]
    fn parent_portal_views_push_enforces_strict_data_minimization() {
        let (_dir, state) = setup_unlocked("portal_min");
        let guard = state.lock_conn().unwrap();
        let conn = guard.as_ref().unwrap();

        conn.execute(
            "INSERT INTO students (nisn, full_name, class_name, status, sync_uuid)
             VALUES ('0088112233', 'Siti Aminah', 'XI IPA 1', 'active', 'stu-uuid-1');",
            [],
        )
        .unwrap();
        let sid = conn.last_insert_rowid();

        let batch = bk_generate_parent_portal_access_batch_on_conn(
            conn,
            GenerateParentPortalBatchInput::default(),
        )
        .unwrap();
        let card = &batch.cards[0];
        let plain_token = card.portal_token.as_ref().unwrap().clone();
        let plain_pin = card.access_pin.as_ref().unwrap().clone();

        // Data rahasia yang TIDAK BOLEH pernah muncul di payload portal wali
        conn.execute(
            "INSERT INTO counseling_records (student_id, session_date, session_number, service_type, symptoms, diagnosis, summary)
             VALUES (?1, '2026-10-01', 1, 'Konseling Individu', 'GEJALA_RAHASIA', 'DIAGNOSIS_RAHASIA', 'RINGKASAN_KONSELING_RAHASIA');",
            [sid],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO akpd_responses (academic_year, student_id, answers_json, score_pribadi)
             VALUES ('2025/2026', ?1, '[{\"akpd\":\"AKPD_MENTAH_RAHASIA\"}]', 99);",
            [sid],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO sociometry_sessions (academic_year, class_name, criteria_question, choices_json)
             VALUES ('2025/2026', 'XI IPA 1', 'SOSIOMETRI_RAHASIA', '[]');",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bk_case_documents (doc_type, document_number, student_id, summary, share_with_parent)
             VALUES ('case_conference', '01/KK/2026', ?1, 'KONFERENSI_KASUS_RAHASIA', 1),
                    ('referral', '02/RF/2026', ?1, 'REFERRAL_RAHASIA', 1),
                    ('home_visit', '03/HV/2026', ?1, 'Kunjungan Rumah Disetujui', 1);",
            [sid],
        )
        .unwrap();

        let views = build_parent_portal_views_batch_on_conn(conn, None).unwrap();
        assert_eq!(views.len(), 1);
        let view = &views[0];
        assert_eq!(view["token_prefix"].as_str().unwrap(), &plain_token[..8]);
        assert_eq!(view["token_hash"].as_str().unwrap(), sha256_hex_str(&plain_token));
        assert_eq!(view["pin_hash"].as_str().unwrap(), sha256_hex_str(&plain_pin));
        assert_eq!(view["is_active"].as_i64().unwrap(), 1);

        let serialized = serde_json::to_string(view).unwrap();
        for forbidden in [
            plain_token.as_str(),
            plain_pin.as_str(),
            "GEJALA_RAHASIA",
            "DIAGNOSIS_RAHASIA",
            "RINGKASAN_KONSELING_RAHASIA",
            "AKPD_MENTAH_RAHASIA",
            "SOSIOMETRI_RAHASIA",
            "KONFERENSI_KASUS_RAHASIA",
            "REFERRAL_RAHASIA",
        ] {
            assert!(
                !serialized.contains(forbidden),
                "Payload parent_portal_views bocor: {forbidden}"
            );
        }
        assert!(serialized.contains("Kunjungan Rumah Disetujui"));
    }

    #[test]
    fn all_pro_sync_commands_reject_when_locked_or_demo_mode_without_dirtying_gdrive() {
        let locked = DbState::new();
        let gdrive = GdriveState::new();
        macro_rules! rt {
            ($e:expr) => {
                tauri::async_runtime::block_on($e)
            };
        }

        assert!(rt!(pro_sync_get_status_svc(&locked, false))
            .unwrap_err()
            .contains("terkunci"));
        assert!(rt!(pro_sync_activate_license_svc(
            &locked,
            &gdrive,
            None,
            "12345678".into(),
            "SBK-2026-ABCD-EFGH".into(),
            "PC BK".into()
        ))
        .unwrap_err()
        .contains("terkunci"));
        assert!(pro_sync_disconnect_svc(&locked, &gdrive)
            .unwrap_err()
            .contains("terkunci"));
        assert!(rt!(pro_sync_create_pairing_ticket_svc(
            &locked,
            "piket".into(),
            None
        ))
        .unwrap_err()
        .contains("terkunci"));
        assert!(rt!(pro_sync_list_cloud_devices_svc(&locked))
            .unwrap_err()
            .contains("terkunci"));
        assert!(rt!(pro_sync_revoke_cloud_device_svc(
            &locked,
            &gdrive,
            "dev-1".into()
        ))
        .unwrap_err()
        .contains("terkunci"));
        assert!(rt!(pro_sync_sync_now_svc(&locked, &gdrive))
            .unwrap_err()
            .contains("terkunci"));

        let (_dir, demo_state) = setup_unlocked("demo_guard");
        demo_state.set_demo_mode(true);
        assert!(rt!(pro_sync_get_status_svc(&demo_state, false))
            .unwrap_err()
            .contains("Mode Data Demo"));
        assert!(rt!(pro_sync_activate_license_svc(
            &demo_state,
            &gdrive,
            None,
            "12345678".into(),
            "SBK-2026-ABCD-EFGH".into(),
            "PC BK".into()
        ))
        .unwrap_err()
        .contains("Mode Data Demo"));
        assert!(pro_sync_disconnect_svc(&demo_state, &gdrive)
            .unwrap_err()
            .contains("Mode Data Demo"));
        assert!(rt!(pro_sync_create_pairing_ticket_svc(
            &demo_state,
            "piket".into(),
            None
        ))
        .unwrap_err()
        .contains("Mode Data Demo"));
        assert!(rt!(pro_sync_list_cloud_devices_svc(&demo_state))
            .unwrap_err()
            .contains("Mode Data Demo"));
        assert!(rt!(pro_sync_revoke_cloud_device_svc(
            &demo_state,
            &gdrive,
            "dev-1".into()
        ))
        .unwrap_err()
        .contains("Mode Data Demo"));
        assert!(rt!(pro_sync_sync_now_svc(&demo_state, &gdrive))
            .unwrap_err()
            .contains("Mode Data Demo"));
        assert!(!gdrive.is_dirty());
    }

    #[test]
    fn pull_lww_merge_applies_newer_ignores_older_and_respects_tombstones() {
        let (_dir, state) = setup_unlocked("lww_merge");
        let guard = state.lock_conn().unwrap();
        let conn = guard.as_ref().unwrap();

        conn.execute(
            "INSERT INTO students (nisn, full_name, class_name, status, sync_uuid)
             VALUES ('0099112233', 'Budi Santoso', 'X A', 'active', 'stu-lww-1');",
            [],
        )
        .unwrap();
        let sid = conn.last_insert_rowid();

        conn.execute(
            "INSERT INTO attendance_logs (id, student_id, student_uuid, academic_year, log_date, status, notes, updated_at)
             VALUES ('att-1', ?1, 'stu-lww-1', '2025/2026', '2026-10-10', 'hadir', 'Awal', '2026-10-10T08:00:00.000Z');",
            [sid],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO behavior_points (id, student_id, student_uuid, academic_year, occurred_at, category, title, points, updated_at)
             VALUES ('beh-1', ?1, 'stu-lww-1', '2025/2026', '2026-10-10', 'prestasi', 'Juara Lomba', 20, '2026-10-10T09:00:00.000Z');",
            [sid],
        )
        .unwrap();

        let key = generate_e2ee_key_32().unwrap();
        let (ct_j, iv_j) = encrypt_e2ee_delta(
            &key,
            &serde_json::to_string(&E2eeEnvelopePayload {
                entity_type: "bk_journal".to_string(),
                sync_uuid: "jrn-lww-1".to_string(),
                data: json!({
                    "tanggal": "2026-10-10",
                    "waktu_jp": "08:00",
                    "bidang_layanan": "Pribadi",
                    "komponen_layanan": "Layanan Responsif",
                    "jenis_kegiatan": "Konseling",
                    "sasaran": "Budi",
                    "jumlah_peserta": 1,
                    "jumlah_laki": 1,
                    "jumlah_perempuan": 0,
                    "uraian_kegiatan": "Sesi E2EE Cloud",
                    "hasil_tindak_lanjut": "Baik",
                    "counselor_id": null
                }),
            })
            .unwrap(),
        )
        .unwrap();

        let att_items = vec![
            // Lebih lama -> diabaikan
            json!({
                "record_id": "att-1",
                "student_uuid": "stu-lww-1",
                "date": "2026-10-10",
                "status": "alpa",
                "notes": "Lama",
                "updated_at": "2026-10-10T07:00:00.000Z"
            }),
            // Lebih baru -> menang
            json!({
                "record_id": "att-1",
                "student_uuid": "stu-lww-1",
                "date": "2026-10-10",
                "status": "izin",
                "notes": "Terbaru",
                "updated_at": "2026-10-10T10:00:00.000Z"
            }),
        ];
        let beh_items = vec![
            // Tombstone lebih baru -> hapus logis diterapkan
            json!({
                "record_id": "beh-1",
                "student_uuid": "stu-lww-1",
                "category": "prestasi",
                "points": 20,
                "description": "Juara Lomba",
                "occurred_at": "2026-10-10",
                "updated_at": "2026-10-10T11:00:00.000Z",
                "deleted_at": "2026-10-10T11:00:00.000Z"
            }),
        ];
        let e2ee_items = vec![json!({
            "record_id": "bk_journal:jrn-lww-1",
            "ciphertext": ct_j,
            "iv": iv_j,
            "key_version": 1,
            "updated_at": "2026-10-10T12:00:00.000Z"
        })];

        let mut summary = ProSyncRunSummary::default();
        let max_ts = apply_pull_merge_on_conn(
            conn,
            &key,
            &att_items,
            &beh_items,
            &e2ee_items,
            &mut summary,
        )
        .unwrap();

        assert_eq!(summary.pulled_attendance_skipped, 1);
        assert_eq!(summary.pulled_attendance_applied, 1);
        assert_eq!(summary.pulled_behavior_applied, 1);
        assert_eq!(summary.pulled_e2ee_applied, 1);
        assert_eq!(max_ts.as_deref(), Some("2026-10-10T12:00:00.000Z"));

        let (att_status, att_notes): (String, Option<String>) = conn
            .query_row(
                "SELECT status, notes FROM attendance_logs WHERE id = 'att-1';",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(att_status, "izin");
        assert_eq!(att_notes.as_deref(), Some("Terbaru"));

        let beh_deleted: Option<String> = conn
            .query_row(
                "SELECT deleted_at FROM behavior_points WHERE id = 'beh-1';",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(beh_deleted.as_deref(), Some("2026-10-10T11:00:00.000Z"));

        let jrn_uraian: String = conn
            .query_row(
                "SELECT uraian_kegiatan FROM bk_journals WHERE sync_uuid = 'jrn-lww-1';",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(jrn_uraian, "Sesi E2EE Cloud");
    }

    #[test]
    fn students_directory_filters_alumni_and_marks_status_change_as_soft_deleted() {
        let (_dir, state) = setup_unlocked("students_dir_filter");
        let guard = state.lock_conn().unwrap();
        let conn = guard.as_ref().unwrap();
        let key = generate_e2ee_key_32().unwrap();

        conn.execute(
            "INSERT INTO students (nisn, full_name, class_name, status, sync_uuid, updated_at)
             VALUES ('001', 'Siswa Aktif', 'X A', 'active', 'u-aktif', '2026-10-01 08:00:00'),
                    ('002', 'Alumni Lama', 'XII A', 'alumni', 'u-alumni', '2026-10-01 08:00:00'),
                    ('003', 'Siswa Keluar', 'X B', 'keluar', 'u-keluar', '2026-10-01 08:00:00'),
                    ('004', 'Siswa Nonaktif', 'X C', 'nonaktif', 'u-nonaktif', '2026-10-01 08:00:00');",
            [],
        )
        .unwrap();

        // Initial push: only active students are pushed
        let initial = build_push_batches_on_conn(conn, &key, None).unwrap();
        assert_eq!(initial.students_directory.len(), 1);
        assert_eq!(initial.students_directory[0]["student_uuid"], "u-aktif");
        assert_eq!(initial.students_directory[0]["status"], "active");
        assert!(initial.students_directory[0]["deleted_at"].is_null());

        // Siswa Aktif graduated -> incremental push marks nonaktif/soft-delete
        conn.execute(
            "UPDATE students SET status = 'alumni', updated_at = '2026-10-15 10:00:00' WHERE sync_uuid = 'u-aktif';",
            [],
        )
        .unwrap();
        let incr = build_push_batches_on_conn(conn, &key, Some("2026-10-02T00:00:00.000Z")).unwrap();
        assert_eq!(incr.students_directory.len(), 1);
        assert_eq!(incr.students_directory[0]["student_uuid"], "u-aktif");
        assert_eq!(incr.students_directory[0]["status"], "alumni");
        assert_eq!(incr.students_directory[0]["deleted_at"], "2026-10-15T10:00:00.000Z");
    }

    #[test]
    fn pro_sync_excludes_sensitive_student_fields_and_resyncs_rolled_back_students() {
        let (_dir, state) = setup_unlocked("pro_sync_privacy_rollback");
        let sid = {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO students (
                    nisn, full_name, class_name, grade_level, status, sync_uuid,
                    birth_place, birth_date, address, father_or_guardian_name, mother_name,
                    father_or_guardian_wa, mother_wa, parent_status, is_kip, living_with, updated_at
                 ) VALUES (
                    '0091122334', 'Siswa Privat', 'XII-A', 'XII', 'active', 'u-priv-1',
                    'Surabaya', '2008-05-12', 'Jl. Rahasia 123', 'Ayah Rahasia', 'Ibu Rahasia',
                    '08123456789', '08198765432', 'Pisah', 1, 'Kost', '2026-10-01 08:00:00'
                 );",
                [],
            )
            .unwrap();
            conn.last_insert_rowid()
        };

        let key = generate_e2ee_key_32().unwrap();
        {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            let batch = build_push_batches_on_conn(conn, &key, None).unwrap();
            assert_eq!(batch.students_directory.len(), 1);
            let serialized = serde_json::to_string(&batch.students_directory).unwrap();
            for forbidden in [
                "birth_place",
                "birth_date",
                "address",
                "father_or_guardian_name",
                "mother_name",
                "father_or_guardian_wa",
                "mother_wa",
                "parent_status",
                "has_kip",
                "is_kip",
                "living_with",
                "Jl. Rahasia 123",
                "Ayah Rahasia",
            ] {
                assert!(
                    !serialized.contains(forbidden),
                    "students_directory tidak boleh mengandung field sensitif: {forbidden}"
                );
            }
        }

        // Graduate then rollback; rolled-back student must be picked up by incremental Pro Sync as active
        let grad = crate::bk_admin::promote_and_graduate_students(
            &state,
            crate::bk_admin::BulkPromotionInput {
                new_academic_year: None,
                plans: vec![crate::bk_admin::ClassPromotionPlan {
                    source_class: "XII-A".to_string(),
                    action: "graduate".to_string(),
                    target_class: None,
                    target_grade_level: None,
                    graduation_year: Some("2026".to_string()),
                    excluded_student_ids: vec![],
                }],
            },
        )
        .unwrap();
        let rb = crate::bk_admin::rollback_promotion_batch(&state, grad.batch_id.unwrap()).unwrap();
        assert_eq!(rb.restored_count, 1);

        let guard = state.lock_conn().unwrap();
        let conn = guard.as_ref().unwrap();
        let incr = build_push_batches_on_conn(conn, &key, Some("2026-10-02T00:00:00.000Z")).unwrap();
        assert_eq!(incr.students_directory.len(), 1);
        assert_eq!(incr.students_directory[0]["student_uuid"], "u-priv-1");
        assert_eq!(incr.students_directory[0]["status"], "active");
        assert!(incr.students_directory[0]["deleted_at"].is_null());
        let st_check: String = conn
            .query_row("SELECT status FROM students WHERE id = ?1;", [sid], |r| r.get(0))
            .unwrap();
        assert_eq!(st_check, "active");
    }
}
