use std::collections::HashSet;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use rightkit_db::rusqlite::{Connection, params, params_from_iter, types::Value as SqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};
use url::{Host, Url};

use crate::backup::{format_utc_iso, now_unix_secs};
use crate::calendar::{
    CalendarScheduleItem, RplTrackerFilter, RplTrackerRow, UpdateRplTrackerInput,
    UpsertCalendarEventInput, get_rpl_tracker_stats_on_conn, list_unified_calendar_events_on_conn,
    normalize_rpl_status, update_rpl_tracker_on_conn, upsert_calendar_event_on_conn,
};
use crate::db::DbState;
use crate::gdrive::read_response_text_capped;
use crate::local_ai_manager::AiManagedProcessState;

const DETECT_TIMEOUT_MS: u64 = 600;
const CHECK_TIMEOUT_SECS: u64 = 3;
const CHAT_TIMEOUT_SECS: u64 = 120;
const MAX_MODELS_RESPONSE_BYTES: usize = 1024 * 1024;
const MAX_CHAT_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
const MAX_TOOL_ITERATIONS: usize = 3;
const MAX_RETURNED_MODELS: usize = 64;
const MAX_CHAT_MESSAGES: usize = 40;

static ACTION_SEQ: AtomicU64 = AtomicU64::new(1);

struct LocalProviderPreset {
    id: &'static str,
    name: &'static str,
    base_url: &'static str,
}

const LOCAL_PRESETS: [LocalProviderPreset; 3] = [
    LocalProviderPreset {
        id: "ollama",
        name: "Ollama",
        base_url: "http://127.0.0.1:11434/v1",
    },
    LocalProviderPreset {
        id: "lm_studio",
        name: "LM Studio",
        base_url: "http://127.0.0.1:1234/v1",
    },
    LocalProviderPreset {
        id: "llama_server",
        name: "llama-server",
        base_url: "http://127.0.0.1:8080/v1",
    },
];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DetectedLocalProvider {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub models: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalConnectionStatus {
    pub base_url: String,
    pub reachable: bool,
    pub models: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiChatMessageInput {
    pub role: String,
    pub content: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatRequest {
    #[serde(alias = "base_url")]
    pub base_url: String,
    pub model: String,
    pub messages: Vec<AiChatMessageInput>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CreateCalendarEventPayload {
    pub title: String,
    pub description: Option<String>,
    pub category: Option<String>,
    #[serde(alias = "start_at")]
    pub start_at: String,
    #[serde(alias = "end_at")]
    pub end_at: Option<String>,
    #[serde(alias = "all_day")]
    pub all_day: Option<bool>,
    pub location: Option<String>,
    pub status: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCalendarEventPayload {
    pub id: i64,
    pub title: Option<String>,
    pub description: Option<String>,
    pub category: Option<String>,
    #[serde(alias = "start_at")]
    pub start_at: Option<String>,
    #[serde(alias = "end_at")]
    pub end_at: Option<String>,
    #[serde(alias = "all_day")]
    pub all_day: Option<bool>,
    pub location: Option<String>,
    pub status: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRplStatusPayload {
    pub id: i64,
    pub status: String,
    #[serde(alias = "tanggal_rencana")]
    pub tanggal_rencana: Option<String>,
    #[serde(alias = "waktu_mulai")]
    pub waktu_mulai: Option<String>,
    #[serde(alias = "waktu_selesai")]
    pub waktu_selesai: Option<String>,
    #[serde(alias = "tanggal_realisasi")]
    pub tanggal_realisasi: Option<String>,
    #[serde(alias = "catatan_evaluasi")]
    pub catatan_evaluasi: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "actionType", content = "payload", rename_all = "snake_case")]
pub enum AiActionDetail {
    CreateCalendarEvent(CreateCalendarEventPayload),
    UpdateCalendarEvent(UpdateCalendarEventPayload),
    UpdateRplStatus(UpdateRplStatusPayload),
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiProposedAction {
    pub action_id: String,
    pub summary: String,
    #[serde(flatten)]
    pub detail: AiActionDetail,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatResponse {
    pub reply: String,
    pub proposed_actions: Vec<AiProposedAction>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiApplyActionResult {
    pub action_id: String,
    pub action_type: String,
    pub message: String,
    pub calendar_item: Option<CalendarScheduleItem>,
    pub rpl_row: Option<RplTrackerRow>,
}

#[derive(Deserialize)]
struct OpenAiModelsResponse {
    #[serde(default)]
    data: Vec<OpenAiModelItem>,
    #[serde(default)]
    models: Vec<OpenAiModelItem>,
}

#[derive(Deserialize)]
struct OpenAiModelItem {
    id: Option<String>,
    name: Option<String>,
}

#[derive(Deserialize)]
struct OpenAiChatResponse {
    #[serde(default)]
    choices: Vec<OpenAiChatChoice>,
}

#[derive(Deserialize)]
struct OpenAiChatChoice {
    message: OpenAiResponseMessage,
}

#[derive(Deserialize)]
struct OpenAiResponseMessage {
    content: Option<String>,
    #[serde(default)]
    tool_calls: Option<Vec<OpenAiToolCall>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct OpenAiToolCall {
    #[serde(default)]
    id: Option<String>,
    #[serde(rename = "type", default)]
    call_type: Option<String>,
    function: OpenAiToolFunction,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct OpenAiToolFunction {
    name: String,
    arguments: JsonValue,
}

fn next_action_id() -> String {
    let seq = ACTION_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("ai_act_{}_{}", now_unix_secs(), seq)
}

pub(crate) fn ensure_db_unlocked(db_state: &DbState) -> Result<(), String> {
    let guard = db_state.lock_conn()?;
    if guard.is_none() {
        return Err(
            "Database masih terkunci. Masukkan PIN untuk menggunakan asisten AI lokal."
                .to_string(),
        );
    }
    Ok(())
}

pub fn normalize_and_validate_loopback_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Alamat server AI lokal wajib diisi.".to_string());
    }

    let mut parsed =
        Url::parse(trimmed).map_err(|_| "Format URL server AI lokal tidak valid.".to_string())?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err("URL server AI lokal harus menggunakan protokol http atau https.".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("URL server AI lokal tidak boleh menyertakan kredensial.".to_string());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("URL server AI lokal tidak boleh mengandung query atau fragment.".to_string());
    }

    let is_loopback = match parsed.host() {
        Some(Host::Domain(domain)) => domain.eq_ignore_ascii_case("localhost"),
        Some(Host::Ipv4(ip)) => ip == Ipv4Addr::LOCALHOST,
        Some(Host::Ipv6(ip)) => ip == Ipv6Addr::LOCALHOST,
        None => false,
    };
    if !is_loopback {
        return Err(
            "Koneksi AI ditolak: hanya alamat loopback (127.0.0.1, localhost, [::1]) yang diizinkan."
                .to_string(),
        );
    }

    let clean_path = parsed.path().trim_end_matches('/');
    let normalized_path = if clean_path.is_empty() {
        "/v1".to_string()
    } else if clean_path == "/v1" || clean_path.ends_with("/v1") {
        clean_path.to_string()
    } else {
        format!("{clean_path}/v1")
    };
    parsed.set_path(&normalized_path);

    Ok(parsed.to_string())
}

fn build_local_http_client(timeout: Duration) -> Result<reqwest::Client, String> {
    // `.no_proxy()` dan tanpa redirect memastikan request tidak pernah keluar lewat proxy sistem/redirect.
    reqwest::Client::builder()
        .timeout(timeout)
        .connect_timeout(timeout.min(Duration::from_secs(3)))
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Gagal menginisialisasi klien HTTP lokal.".to_string())
}

async fn fetch_models_from_base_url(
    client: &reqwest::Client,
    normalized_base_url: &str,
    bearer_token: Option<&str>,
) -> Result<Vec<String>, String> {
    let endpoint = format!("{normalized_base_url}/models");
    let mut req = client.get(&endpoint);
    if let Some(token) = bearer_token {
        req = req.bearer_auth(token);
    }
    let resp = req
        .send()
        .await
        .map_err(|err| format!("Server AI lokal tidak dapat dijangkau ({err})."))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!(
            "Server AI lokal mengembalikan status HTTP {}.",
            status.as_u16()
        ));
    }

    let body = read_response_text_capped(
        resp,
        MAX_MODELS_RESPONSE_BYTES,
        "Gagal membaca daftar model dari server AI lokal.",
        "Respons daftar model dari server AI lokal terlalu besar.",
    )
    .await?;

    let parsed: OpenAiModelsResponse = serde_json::from_str(&body)
        .map_err(|_| "Format respons /v1/models tidak sesuai standar OpenAI.".to_string())?;

    let mut seen = HashSet::new();
    let mut models = Vec::new();
    for item in parsed.data.into_iter().chain(parsed.models) {
        let candidate = item.id.or(item.name).unwrap_or_default();
        let clean = candidate.trim().to_string();
        if !clean.is_empty() && seen.insert(clean.clone()) {
            models.push(clean);
            if models.len() >= MAX_RETURNED_MODELS {
                break;
            }
        }
    }
    Ok(models)
}

pub async fn detect_local_servers(
    db_state: &DbState,
    proc_state: &AiManagedProcessState,
) -> Result<Vec<DetectedLocalProvider>, String> {
    ensure_db_unlocked(db_state)?;

    let mut handles = Vec::with_capacity(LOCAL_PRESETS.len());
    for preset in LOCAL_PRESETS {
        let managed_key = proc_state.session_api_key_for_url(preset.base_url);
        handles.push(tauri::async_runtime::spawn(async move {
            let client =
                build_local_http_client(Duration::from_millis(DETECT_TIMEOUT_MS)).ok()?;
            let models = fetch_models_from_base_url(
                &client,
                preset.base_url,
                managed_key.as_deref().map(String::as_str),
            )
            .await
            .ok()?;
            Some(DetectedLocalProvider {
                id: preset.id.to_string(),
                name: preset.name.to_string(),
                base_url: preset.base_url.to_string(),
                models,
            })
        }));
    }

    let mut active = Vec::new();
    for handle in handles {
        if let Ok(Some(provider)) = handle.await {
            active.push(provider);
        }
    }
    Ok(active)
}

pub async fn check_local_connection(
    db_state: &DbState,
    proc_state: &AiManagedProcessState,
    base_url: String,
) -> Result<LocalConnectionStatus, String> {
    ensure_db_unlocked(db_state)?;
    let normalized = normalize_and_validate_loopback_base_url(&base_url)?;
    let managed_key = proc_state.session_api_key_for_url(&normalized);
    let client = build_local_http_client(Duration::from_secs(CHECK_TIMEOUT_SECS))?;
    let models = fetch_models_from_base_url(
        &client,
        &normalized,
        managed_key.as_deref().map(String::as_str),
    )
    .await?;
    Ok(LocalConnectionStatus {
        base_url: normalized,
        reachable: true,
        models,
    })
}

fn truncate_chars(raw: &str, max_chars: usize) -> String {
    let clean = raw.trim();
    if clean.chars().count() <= max_chars {
        return clean.to_string();
    }
    let prefix: String = clean.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{prefix}…")
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            let leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
            if leap { 29 } else { 28 }
        }
        _ => 0,
    }
}

fn validate_iso_date(raw: &str, field_name: &str) -> Result<String, String> {
    let s = raw.trim();
    let bytes = s.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return Err(format!(
            "Format {field_name} harus YYYY-MM-DD (contoh: 2026-12-05)."
        ));
    }
    let year: i32 = s[0..4]
        .parse()
        .map_err(|_| format!("Tahun pada {field_name} tidak valid."))?;
    let month: u32 = s[5..7]
        .parse()
        .map_err(|_| format!("Bulan pada {field_name} tidak valid."))?;
    let day: u32 = s[8..10]
        .parse()
        .map_err(|_| format!("Tanggal pada {field_name} tidak valid."))?;
    if !(1900..=2100).contains(&year) || !(1..=12).contains(&month) {
        return Err(format!("Nilai tanggal pada {field_name} di luar rentang."));
    }
    let max_day = days_in_month(year, month);
    if day == 0 || day > max_day {
        return Err(format!("Tanggal kalender pada {field_name} tidak valid."));
    }
    Ok(s.to_string())
}

fn validate_hhmm(raw: &str, field_name: &str) -> Result<String, String> {
    let s = raw.trim();
    let parts: Vec<&str> = s.split(':').collect();
    if parts.len() != 2 && parts.len() != 3 {
        return Err(format!(
            "Format {field_name} harus HH:MM (contoh: 08:30)."
        ));
    }
    if parts[0].len() != 2 || parts[1].len() != 2 || (parts.len() == 3 && parts[2].len() != 2) {
        return Err(format!(
            "Format {field_name} harus HH:MM (contoh: 08:30)."
        ));
    }
    let hh: u32 = parts[0]
        .parse()
        .map_err(|_| format!("Jam pada {field_name} tidak valid."))?;
    let mm: u32 = parts[1]
        .parse()
        .map_err(|_| format!("Menit pada {field_name} tidak valid."))?;
    let ss: u32 = if parts.len() == 3 {
        parts[2]
            .parse()
            .map_err(|_| format!("Detik pada {field_name} tidak valid."))?
    } else {
        0
    };
    if hh > 23 || mm > 59 || ss > 59 {
        return Err(format!("Nilai waktu pada {field_name} tidak valid."));
    }
    Ok(format!("{hh:02}:{mm:02}"))
}

fn validate_iso_date_or_datetime(raw: &str, field_name: &str) -> Result<String, String> {
    let s = raw.trim();
    if s.len() == 10 {
        return validate_iso_date(s, field_name);
    }
    let Some((date_part, time_part)) = s.split_once('T') else {
        return Err(format!(
            "Format {field_name} harus YYYY-MM-DD atau YYYY-MM-DDTHH:MM:SS."
        ));
    };
    let valid_date = validate_iso_date(date_part, field_name)?;
    let time_no_tz = time_part.trim_end_matches('Z');
    let parts: Vec<&str> = time_no_tz.split(':').collect();
    if parts.len() != 2 && parts.len() != 3 {
        return Err(format!("Format jam pada {field_name} tidak valid."));
    }
    if parts[0].len() != 2 || parts[1].len() != 2 || (parts.len() == 3 && parts[2].len() != 2) {
        return Err(format!("Format jam pada {field_name} tidak valid."));
    }
    let hh: u32 = parts[0]
        .parse()
        .map_err(|_| format!("Jam pada {field_name} tidak valid."))?;
    let mm: u32 = parts[1]
        .parse()
        .map_err(|_| format!("Menit pada {field_name} tidak valid."))?;
    let ss: u32 = if parts.len() == 3 {
        parts[2]
            .parse()
            .map_err(|_| format!("Detik pada {field_name} tidak valid."))?
    } else {
        0
    };
    if hh > 23 || mm > 59 || ss > 59 {
        return Err(format!("Nilai waktu pada {field_name} tidak valid."));
    }
    Ok(format!("{valid_date}T{hh:02}:{mm:02}:{ss:02}"))
}

fn validate_calendar_category(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "rpl" => Ok("rpl"),
        "layanan" => Ok("layanan"),
        "asesmen" => Ok("asesmen"),
        "umum" => Ok("umum"),
        other => Err(format!(
            "Kategori agenda tidak valid: '{other}'. Pilihan: rpl, layanan, asesmen, umum."
        )),
    }
}

fn validate_calendar_status(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "terjadwal" => Ok("terjadwal"),
        "terlaksana" => Ok("terlaksana"),
        "tertunda" => Ok("tertunda"),
        "dibatalkan" => Ok("dibatalkan"),
        other => Err(format!(
            "Status agenda tidak valid: '{other}'. Pilihan: terjadwal, terlaksana, tertunda, dibatalkan."
        )),
    }
}

fn opt_non_empty(val: Option<&str>) -> Option<String> {
    val.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn tool_get_app_summary(conn: &Connection) -> Result<JsonValue, String> {
    let today = format_utc_iso(now_unix_secs())[..10].to_string();

    let (total_students, active_students, risk_students, active_interventions): (i64, i64, i64, i64) =
        conn.query_row(
            "SELECT
                COUNT(*),
                COALESCE(SUM(CASE WHEN status = 'Aktif' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN risk_flag <> 0 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN intervention_status = 'in_progress' THEN 1 ELSE 0 END), 0)
             FROM students;",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|err| format!("Gagal membaca ringkasan siswa: {err}"))?;

    let active_inbox: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM student_inbox WHERE status <> 'Selesai';",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    let pending_followups: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM counseling_records
             WHERE trim(next_session_date) <> '' AND substr(next_session_date, 1, 10) >= $1;",
            [&today],
            |r| r.get(0),
        )
        .unwrap_or(0);

    let rpl_stats = get_rpl_tracker_stats_on_conn(conn, &RplTrackerFilter::default())?;

    let upcoming_agendas: Vec<JsonValue> =
        list_unified_calendar_events_on_conn(conn, Some(&today), None)?
            .into_iter()
            .filter(|it| it.status != "terlaksana" && it.status != "dibatalkan")
            .take(5)
            .map(|it| {
                json!({
                    "id": it.id,
                    "uidKey": it.uid_key,
                    "title": truncate_chars(&it.title, 80),
                    "category": it.category,
                    "startAt": it.start_at,
                    "status": it.status,
                })
            })
            .collect();

    Ok(json!({
        "today": today,
        "students": {
            "total": total_students,
            "active": active_students,
            "highRisk": risk_students,
            "activeInterventions": active_interventions,
        },
        "rplProgress": {
            "total": rpl_stats.total,
            "terlaksana": rpl_stats.terlaksana,
            "terjadwal": rpl_stats.terjadwal,
            "draft": rpl_stats.draft,
            "tertunda": rpl_stats.tertunda,
            "completionPercent": rpl_stats.completion_percent,
        },
        "activeCases": {
            "openInbox": active_inbox,
            "upcomingFollowUps": pending_followups,
        },
        "upcomingAgendas": upcoming_agendas,
    }))
}

fn tool_search_students(conn: &Connection, args: &JsonValue) -> Result<JsonValue, String> {
    let query = args
        .get("query")
        .and_then(JsonValue::as_str)
        .map(str::trim)
        .unwrap_or("");
    let limit = args
        .get("limit")
        .and_then(JsonValue::as_u64)
        .unwrap_or(8)
        .clamp(1, 10) as i64;

    let mut rows_out = Vec::new();
    if query.is_empty() {
        let mut stmt = conn
            .prepare(
                "SELECT id, nisn, full_name, class_name, status, risk_flag, intervention_status
                 FROM students
                 ORDER BY CASE WHEN status = 'Aktif' THEN 0 ELSE 1 END, class_name ASC, full_name ASC
                 LIMIT $1;",
            )
            .map_err(|err| format!("Gagal mencari siswa: {err}"))?;
        let mut rows = stmt
            .query([limit])
            .map_err(|err| format!("Gagal mengambil daftar siswa: {err}"))?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            rows_out.push(json!({
                "id": r.get::<_, i64>(0).unwrap_or_default(),
                "nisn": r.get::<_, String>(1).unwrap_or_default(),
                "fullName": r.get::<_, String>(2).unwrap_or_default(),
                "className": r.get::<_, String>(3).unwrap_or_default(),
                "status": r.get::<_, String>(4).unwrap_or_default(),
                "riskFlag": r.get::<_, i64>(5).unwrap_or(0) != 0,
                "interventionStatus": r.get::<_, String>(6).unwrap_or_default(),
            }));
        }
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, nisn, full_name, class_name, status, risk_flag, intervention_status
                 FROM students
                 WHERE instr(lower(full_name), lower($1)) > 0
                    OR instr(lower(class_name), lower($1)) > 0
                    OR instr(lower(nisn), lower($1)) > 0
                 ORDER BY full_name ASC
                 LIMIT $2;",
            )
            .map_err(|err| format!("Gagal mencari siswa: {err}"))?;
        let mut rows = stmt
            .query(params![query, limit])
            .map_err(|err| format!("Gagal mengambil hasil pencarian siswa: {err}"))?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            rows_out.push(json!({
                "id": r.get::<_, i64>(0).unwrap_or_default(),
                "nisn": r.get::<_, String>(1).unwrap_or_default(),
                "fullName": r.get::<_, String>(2).unwrap_or_default(),
                "className": r.get::<_, String>(3).unwrap_or_default(),
                "status": r.get::<_, String>(4).unwrap_or_default(),
                "riskFlag": r.get::<_, i64>(5).unwrap_or(0) != 0,
                "interventionStatus": r.get::<_, String>(6).unwrap_or_default(),
            }));
        }
    }

    Ok(json!({
        "count": rows_out.len(),
        "students": rows_out,
    }))
}

fn tool_list_calendar_events(conn: &Connection, args: &JsonValue) -> Result<JsonValue, String> {
    let start_date = match opt_non_empty(args.get("start_date").and_then(JsonValue::as_str)) {
        Some(raw) => Some(validate_iso_date(&raw, "start_date")?),
        None => None,
    };
    let end_date = match opt_non_empty(args.get("end_date").and_then(JsonValue::as_str)) {
        Some(raw) => Some(validate_iso_date(&raw, "end_date")?),
        None => None,
    };
    let limit = args
        .get("limit")
        .and_then(JsonValue::as_u64)
        .unwrap_or(10)
        .clamp(1, 15) as usize;

    let all =
        list_unified_calendar_events_on_conn(conn, start_date.as_deref(), end_date.as_deref())?;
    let total = all.len();
    let events: Vec<JsonValue> = all
        .into_iter()
        .take(limit)
        .map(|it| {
            json!({
                "id": it.id,
                "uidKey": it.uid_key,
                "title": truncate_chars(&it.title, 80),
                "category": it.category,
                "startAt": it.start_at,
                "endAt": it.end_at,
                "allDay": it.all_day,
                "location": truncate_chars(&it.location, 50),
                "status": it.status,
            })
        })
        .collect();

    Ok(json!({
        "totalMatched": total,
        "returned": events.len(),
        "events": events,
    }))
}

fn tool_list_rpl_documents(conn: &Connection, args: &JsonValue) -> Result<JsonValue, String> {
    let status_filter = match opt_non_empty(args.get("status").and_then(JsonValue::as_str)) {
        Some(raw) => Some(normalize_rpl_status(&raw)?.to_string()),
        None => None,
    };
    let class_filter = opt_non_empty(args.get("target_class").and_then(JsonValue::as_str));
    let topic_filter = opt_non_empty(args.get("topic").and_then(JsonValue::as_str));
    let limit = args
        .get("limit")
        .and_then(JsonValue::as_u64)
        .unwrap_or(10)
        .clamp(1, 15) as i64;

    let mut clauses = Vec::new();
    let mut bind_vals: Vec<SqlValue> = Vec::new();
    if let Some(st) = status_filter {
        clauses.push(format!("lower(status) = lower(${})", bind_vals.len() + 1));
        bind_vals.push(SqlValue::Text(st));
    }
    if let Some(cls) = class_filter {
        clauses.push(format!(
            "instr(lower(target_class), lower(${})) > 0",
            bind_vals.len() + 1
        ));
        bind_vals.push(SqlValue::Text(cls));
    }
    if let Some(top) = topic_filter {
        clauses.push(format!(
            "instr(lower(topic), lower(${})) > 0",
            bind_vals.len() + 1
        ));
        bind_vals.push(SqlValue::Text(top));
    }

    let where_sql = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };
    let limit_idx = bind_vals.len() + 1;
    bind_vals.push(SqlValue::Integer(limit));

    let sql = format!(
        "SELECT id, academic_year, semester, target_class, komponen_pop, service_domain,
                topic, status, tanggal_rencana, waktu_mulai, waktu_selesai, tanggal_realisasi
         FROM rpl_documents
         {where_sql}
         ORDER BY id DESC
         LIMIT ${limit_idx};"
    );

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|err| format!("Gagal membaca daftar RPL: {err}"))?;
    let mut rows = stmt
        .query(params_from_iter(bind_vals))
        .map_err(|err| format!("Gagal mengambil daftar RPL: {err}"))?;

    let mut docs = Vec::new();
    while let Some(r) = rows.next().map_err(|err| err.to_string())? {
        docs.push(json!({
            "id": r.get::<_, i64>(0).unwrap_or_default(),
            "academicYear": r.get::<_, String>(1).unwrap_or_default(),
            "semester": r.get::<_, String>(2).unwrap_or_default(),
            "targetClass": r.get::<_, String>(3).unwrap_or_default(),
            "komponenPop": r.get::<_, String>(4).unwrap_or_default(),
            "serviceDomain": r.get::<_, String>(5).unwrap_or_default(),
            "topic": truncate_chars(&r.get::<_, String>(6).unwrap_or_default(), 80),
            "status": r.get::<_, String>(7).unwrap_or_default(),
            "tanggalRencana": r.get::<_, Option<String>>(8).ok().flatten(),
            "waktuMulai": r.get::<_, Option<String>>(9).ok().flatten(),
            "waktuSelesai": r.get::<_, Option<String>>(10).ok().flatten(),
            "tanggalRealisasi": r.get::<_, Option<String>>(11).ok().flatten(),
        }));
    }

    Ok(json!({
        "count": docs.len(),
        "documents": docs,
    }))
}

fn tool_list_recent_counseling(conn: &Connection, args: &JsonValue) -> Result<JsonValue, String> {
    let student_id = args.get("student_id").and_then(JsonValue::as_i64);
    let limit = args
        .get("limit")
        .and_then(JsonValue::as_u64)
        .unwrap_or(8)
        .clamp(1, 10) as i64;

    let mut bind_vals: Vec<SqlValue> = Vec::new();
    let where_sql = if let Some(sid) = student_id {
        if sid <= 0 {
            return Err("student_id harus bernilai positif.".to_string());
        }
        bind_vals.push(SqlValue::Integer(sid));
        "WHERE c.student_id = $1"
    } else {
        ""
    };
    let limit_idx = bind_vals.len() + 1;
    bind_vals.push(SqlValue::Integer(limit));

    let sql = format!(
        "SELECT c.id, c.student_id, COALESCE(s.full_name, 'Siswa'), COALESCE(s.class_name, ''),
                c.session_date, c.service_type, c.summary, c.follow_up_plan, c.next_session_date
         FROM counseling_records c
         LEFT JOIN students s ON s.id = c.student_id
         {where_sql}
         ORDER BY c.session_date DESC, c.id DESC
         LIMIT ${limit_idx};"
    );

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|err| format!("Gagal membaca layanan konseling: {err}"))?;
    let mut rows = stmt
        .query(params_from_iter(bind_vals))
        .map_err(|err| format!("Gagal mengambil layanan konseling: {err}"))?;

    let mut records = Vec::new();
    while let Some(r) = rows.next().map_err(|err| err.to_string())? {
        records.push(json!({
            "id": r.get::<_, i64>(0).unwrap_or_default(),
            "studentId": r.get::<_, i64>(1).unwrap_or_default(),
            "studentName": r.get::<_, String>(2).unwrap_or_default(),
            "className": r.get::<_, String>(3).unwrap_or_default(),
            "sessionDate": r.get::<_, String>(4).unwrap_or_default(),
            "serviceType": r.get::<_, String>(5).unwrap_or_default(),
            "summary": truncate_chars(&r.get::<_, String>(6).unwrap_or_default(), 160),
            "followUpPlan": truncate_chars(&r.get::<_, String>(7).unwrap_or_default(), 120),
            "nextSessionDate": r.get::<_, String>(8).unwrap_or_default(),
        }));
    }

    Ok(json!({
        "count": records.len(),
        "records": records,
    }))
}

fn validate_create_calendar_payload(
    payload: &CreateCalendarEventPayload,
) -> Result<UpsertCalendarEventInput, String> {
    let title = payload.title.trim().to_string();
    if title.is_empty() {
        return Err("Judul agenda wajib diisi.".to_string());
    }
    if title.chars().count() > 200 {
        return Err("Judul agenda maksimal 200 karakter.".to_string());
    }
    let start_at = validate_iso_date_or_datetime(&payload.start_at, "start_at")?;
    let end_at = match opt_non_empty(payload.end_at.as_deref()) {
        Some(raw) => validate_iso_date_or_datetime(&raw, "end_at")?,
        None => start_at.clone(),
    };
    if end_at < start_at {
        return Err("Waktu selesai (end_at) tidak boleh lebih awal dari start_at.".to_string());
    }
    let category = match opt_non_empty(payload.category.as_deref()) {
        Some(raw) => validate_calendar_category(&raw)?,
        None => "umum",
    };
    let status = match opt_non_empty(payload.status.as_deref()) {
        Some(raw) => validate_calendar_status(&raw)?,
        None => "terjadwal",
    };

    Ok(UpsertCalendarEventInput {
        id: None,
        title,
        description: opt_non_empty(payload.description.as_deref()),
        category: Some(category.to_string()),
        source_table: Some("calendar_events".to_string()),
        source_id: None,
        all_day: Some(payload.all_day.unwrap_or(start_at.len() == 10)),
        start_at,
        end_at: Some(end_at),
        location: opt_non_empty(payload.location.as_deref()),
        status: Some(status.to_string()),
    })
}

fn validate_update_calendar_payload(
    conn: &Connection,
    payload: &UpdateCalendarEventPayload,
) -> Result<UpsertCalendarEventInput, String> {
    if payload.id <= 0 {
        return Err("ID agenda kalender tidak valid.".to_string());
    }
    let existing: (String, String, String, String, String, i64, String, String) = conn
        .query_row(
            "SELECT title, description, category, start_at, end_at, all_day, location, status
             FROM calendar_events
             WHERE id = $1 AND status <> 'deleted';",
            [payload.id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                ))
            },
        )
        .map_err(|_| format!("Agenda kalender #{} tidak ditemukan.", payload.id))?;

    let title = match payload.title.as_deref() {
        Some(raw) => {
            let t = raw.trim().to_string();
            if t.is_empty() {
                return Err("Judul agenda tidak boleh kosong.".to_string());
            }
            if t.chars().count() > 200 {
                return Err("Judul agenda maksimal 200 karakter.".to_string());
            }
            t
        }
        None => existing.0,
    };
    let description = payload
        .description
        .as_deref()
        .map(|s| s.trim().to_string())
        .unwrap_or(existing.1);
    let category = match opt_non_empty(payload.category.as_deref()) {
        Some(raw) => validate_calendar_category(&raw)?.to_string(),
        None => existing.2,
    };
    let start_at = match opt_non_empty(payload.start_at.as_deref()) {
        Some(raw) => validate_iso_date_or_datetime(&raw, "start_at")?,
        None => existing.3,
    };
    let end_at = match opt_non_empty(payload.end_at.as_deref()) {
        Some(raw) => validate_iso_date_or_datetime(&raw, "end_at")?,
        None => {
            if existing.4.trim().is_empty() || existing.4 < start_at {
                start_at.clone()
            } else {
                existing.4
            }
        }
    };
    if end_at < start_at {
        return Err("Waktu selesai (end_at) tidak boleh lebih awal dari start_at.".to_string());
    }
    let all_day = payload
        .all_day
        .unwrap_or(existing.5 != 0 || start_at.len() == 10);
    let location = payload
        .location
        .as_deref()
        .map(|s| s.trim().to_string())
        .unwrap_or(existing.6);
    let status = match opt_non_empty(payload.status.as_deref()) {
        Some(raw) => validate_calendar_status(&raw)?.to_string(),
        None => existing.7,
    };

    Ok(UpsertCalendarEventInput {
        id: Some(payload.id),
        title,
        description: Some(description),
        category: Some(category),
        source_table: None,
        source_id: None,
        start_at,
        end_at: Some(end_at),
        all_day: Some(all_day),
        location: Some(location),
        status: Some(status),
    })
}

fn validate_update_rpl_payload(
    conn: &Connection,
    payload: &UpdateRplStatusPayload,
) -> Result<UpdateRplTrackerInput, String> {
    if payload.id <= 0 {
        return Err("ID dokumen RPL tidak valid.".to_string());
    }
    let status = normalize_rpl_status(&payload.status)?.to_string();

    let existing: (Option<String>, Option<String>, Option<String>) = conn
        .query_row(
            "SELECT tanggal_rencana, waktu_mulai, waktu_selesai FROM rpl_documents WHERE id = $1;",
            [payload.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|_| format!("Dokumen RPL #{} tidak ditemukan.", payload.id))?;

    let tanggal_rencana = match opt_non_empty(payload.tanggal_rencana.as_deref()) {
        Some(raw) => Some(validate_iso_date(&raw, "tanggal_rencana")?),
        None => existing.0,
    };
    let waktu_mulai = match opt_non_empty(payload.waktu_mulai.as_deref()) {
        Some(raw) => Some(validate_hhmm(&raw, "waktu_mulai")?),
        None => existing.1,
    };
    let waktu_selesai = match opt_non_empty(payload.waktu_selesai.as_deref()) {
        Some(raw) => Some(validate_hhmm(&raw, "waktu_selesai")?),
        None => existing.2,
    };
    if let (Some(st), Some(et)) = (&waktu_mulai, &waktu_selesai)
        && et < st
    {
        return Err("waktu_selesai tidak boleh lebih awal dari waktu_mulai.".to_string());
    }
    let tanggal_realisasi = match opt_non_empty(payload.tanggal_realisasi.as_deref()) {
        Some(raw) => Some(validate_iso_date(&raw, "tanggal_realisasi")?),
        None => None,
    };

    Ok(UpdateRplTrackerInput {
        id: payload.id,
        status,
        tanggal_rencana,
        waktu_mulai,
        waktu_selesai,
        tanggal_realisasi,
        catatan_evaluasi: opt_non_empty(payload.catatan_evaluasi.as_deref()),
        semester: None,
        komponen_pop: None,
    })
}

fn propose_write_action(
    conn: &Connection,
    tool_name: &str,
    args: &JsonValue,
) -> Result<AiProposedAction, String> {
    match tool_name {
        "create_calendar_event" => {
            let payload: CreateCalendarEventPayload = serde_json::from_value(args.clone())
                .map_err(|err| format!("Argumen create_calendar_event tidak valid: {err}"))?;
            let validated = validate_create_calendar_payload(&payload)?;
            let summary = format!("Tambah agenda '{}' ({})", validated.title, validated.start_at);
            Ok(AiProposedAction {
                action_id: next_action_id(),
                summary,
                detail: AiActionDetail::CreateCalendarEvent(payload),
            })
        }
        "update_calendar_event" => {
            let payload: UpdateCalendarEventPayload = serde_json::from_value(args.clone())
                .map_err(|err| format!("Argumen update_calendar_event tidak valid: {err}"))?;
            let validated = validate_update_calendar_payload(conn, &payload)?;
            let summary = format!(
                "Ubah agenda #{} '{}' ({}, status: {})",
                payload.id,
                validated.title,
                validated.start_at,
                validated.status.as_deref().unwrap_or("terjadwal")
            );
            Ok(AiProposedAction {
                action_id: next_action_id(),
                summary,
                detail: AiActionDetail::UpdateCalendarEvent(payload),
            })
        }
        "update_rpl_status" => {
            let payload: UpdateRplStatusPayload = serde_json::from_value(args.clone())
                .map_err(|err| format!("Argumen update_rpl_status tidak valid: {err}"))?;
            let validated = validate_update_rpl_payload(conn, &payload)?;
            let summary = format!(
                "Ubah status RPL #{} menjadi '{}'",
                validated.id, validated.status
            );
            Ok(AiProposedAction {
                action_id: next_action_id(),
                summary,
                detail: AiActionDetail::UpdateRplStatus(payload),
            })
        }
        _ => Err(format!("Tool tulis tidak dikenal: {tool_name}")),
    }
}

fn execute_tool_call_on_db(
    db_state: &DbState,
    tool_name: &str,
    args: &JsonValue,
    proposed_actions: &mut Vec<AiProposedAction>,
) -> JsonValue {
    let guard = match db_state.lock_conn() {
        Ok(g) => g,
        Err(err) => return json!({ "error": err }),
    };
    let Some(conn) = guard.as_ref() else {
        return json!({ "error": "Database masih terkunci." });
    };

    let res: Result<JsonValue, String> = match tool_name {
        "get_app_summary" => tool_get_app_summary(conn),
        "search_students" => tool_search_students(conn, args),
        "list_calendar_events" => tool_list_calendar_events(conn, args),
        "list_rpl_documents" => tool_list_rpl_documents(conn, args),
        "list_recent_counseling" => tool_list_recent_counseling(conn, args),
        "create_calendar_event" | "update_calendar_event" | "update_rpl_status" => {
            match propose_write_action(conn, tool_name, args) {
                Ok(action) => {
                    let out = json!({
                        "status": "proposed_for_user_approval",
                        "actionId": action.action_id,
                        "summary": action.summary,
                    });
                    proposed_actions.push(action);
                    Ok(out)
                }
                Err(err) => Err(err),
            }
        }
        other => Err(format!(
            "Tool '{other}' tidak tersedia dalam allowlist asisten BK."
        )),
    };

    match res {
        Ok(val) => val,
        Err(err) => json!({ "error": err }),
    }
}

fn openai_tool_definitions() -> JsonValue {
    json!([
        {
            "type": "function",
            "function": {
                "name": "get_app_summary",
                "description": "Ringkasan jumlah siswa, agenda terdekat, progres RPL, dan kasus aktif BK.",
                "parameters": { "type": "object", "properties": {} }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "search_students",
                "description": "Cari siswa berdasarkan nama, kelas, atau NISN (maks 10 baris ringkas).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "Kata kunci nama, kelas, atau NISN" },
                        "limit": { "type": "integer", "minimum": 1, "maximum": 10 }
                    }
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "list_calendar_events",
                "description": "Daftar agenda kalender BK pada rentang tanggal YYYY-MM-DD (maks 15 baris).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "start_date": { "type": "string", "description": "Tanggal awal YYYY-MM-DD" },
                        "end_date": { "type": "string", "description": "Tanggal akhir YYYY-MM-DD" },
                        "limit": { "type": "integer", "minimum": 1, "maximum": 15 }
                    }
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "list_rpl_documents",
                "description": "Daftar dokumen RPL berdasarkan status, kelas, atau topik (maks 15 baris).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "status": { "type": "string", "enum": ["draft", "terjadwal", "terlaksana", "tertunda"] },
                        "target_class": { "type": "string" },
                        "topic": { "type": "string" },
                        "limit": { "type": "integer", "minimum": 1, "maximum": 15 }
                    }
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "list_recent_counseling",
                "description": "Ringkasan layanan konseling & tindak lanjut terbaru (maks 10 baris).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "student_id": { "type": "integer" },
                        "limit": { "type": "integer", "minimum": 1, "maximum": 10 }
                    }
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "create_calendar_event",
                "description": "Usulkan pembuatan agenda kalender baru (menunggu persetujuan pengguna).",
                "parameters": {
                    "type": "object",
                    "required": ["title", "start_at"],
                    "properties": {
                        "title": { "type": "string" },
                        "description": { "type": "string" },
                        "category": { "type": "string", "enum": ["rpl", "layanan", "asesmen", "umum"] },
                        "start_at": { "type": "string", "description": "YYYY-MM-DD atau YYYY-MM-DDTHH:MM:SS" },
                        "end_at": { "type": "string", "description": "YYYY-MM-DD atau YYYY-MM-DDTHH:MM:SS" },
                        "all_day": { "type": "boolean" },
                        "location": { "type": "string" },
                        "status": { "type": "string", "enum": ["terjadwal", "terlaksana", "tertunda", "dibatalkan"] }
                    }
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "update_calendar_event",
                "description": "Usulkan perubahan agenda kalender yang sudah ada berdasarkan ID (menunggu persetujuan pengguna).",
                "parameters": {
                    "type": "object",
                    "required": ["id"],
                    "properties": {
                        "id": { "type": "integer" },
                        "title": { "type": "string" },
                        "description": { "type": "string" },
                        "category": { "type": "string", "enum": ["rpl", "layanan", "asesmen", "umum"] },
                        "start_at": { "type": "string" },
                        "end_at": { "type": "string" },
                        "all_day": { "type": "boolean" },
                        "location": { "type": "string" },
                        "status": { "type": "string", "enum": ["terjadwal", "terlaksana", "tertunda", "dibatalkan"] }
                    }
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "update_rpl_status",
                "description": "Usulkan pembaruan status atau jadwal dokumen RPL berdasarkan ID (menunggu persetujuan pengguna).",
                "parameters": {
                    "type": "object",
                    "required": ["id", "status"],
                    "properties": {
                        "id": { "type": "integer" },
                        "status": { "type": "string", "enum": ["draft", "terjadwal", "terlaksana", "tertunda"] },
                        "tanggal_rencana": { "type": "string", "description": "YYYY-MM-DD" },
                        "waktu_mulai": { "type": "string", "description": "HH:MM" },
                        "waktu_selesai": { "type": "string", "description": "HH:MM" },
                        "tanggal_realisasi": { "type": "string", "description": "YYYY-MM-DD" },
                        "catatan_evaluasi": { "type": "string" }
                    }
                }
            }
        }
    ])
}

fn parse_tool_arguments(raw: &JsonValue) -> Result<JsonValue, String> {
    match raw {
        JsonValue::Object(_) => Ok(raw.clone()),
        JsonValue::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                Ok(json!({}))
            } else {
                serde_json::from_str::<JsonValue>(trimmed)
                    .map_err(|err| format!("Format JSON argumen tool tidak valid: {err}"))
            }
        }
        JsonValue::Null => Ok(json!({})),
        _ => Err("Format argumen tool harus berupa objek JSON.".to_string()),
    }
}

pub async fn run_ai_chat(
    db_state: &DbState,
    proc_state: &AiManagedProcessState,
    request: AiChatRequest,
) -> Result<AiChatResponse, String> {
    ensure_db_unlocked(db_state)?;
    let normalized_base = normalize_and_validate_loopback_base_url(&request.base_url)?;
    let managed_key = proc_state.session_api_key_for_url(&normalized_base);

    let model = request.model.trim().to_string();
    if model.is_empty() {
        return Err("Nama model AI lokal wajib dipilih.".to_string());
    }
    if request.messages.is_empty() {
        return Err("Riwayat pesan chat tidak boleh kosong.".to_string());
    }
    if request.messages.len() > MAX_CHAT_MESSAGES {
        return Err("Jumlah pesan chat melebihi batas maksimum.".to_string());
    }

    let mut conversation = Vec::with_capacity(request.messages.len() + 1);
    let has_system = request
        .messages
        .iter()
        .any(|m| m.role.trim().eq_ignore_ascii_case("system"));
    if !has_system {
        conversation.push(json!({
            "role": "system",
            "content": "Anda adalah asisten lokal SI Guru BK. Gunakan tool baca yang tersedia untuk memeriksa data nyata. Untuk mengubah kalender atau status RPL, panggil tool tulis; perubahan hanya diajukan untuk persetujuan pengguna. Jawab singkat dan jelas dalam Bahasa Indonesia."
        }));
    }

    for msg in request.messages {
        let role = msg.role.trim().to_ascii_lowercase();
        if role != "system" && role != "user" && role != "assistant" {
            return Err(format!("Peran pesan chat tidak valid: '{role}'."));
        }
        conversation.push(json!({
            "role": role,
            "content": msg.content,
        }));
    }

    let client = build_local_http_client(Duration::from_secs(CHAT_TIMEOUT_SECS))?;
    let endpoint = format!("{normalized_base}/chat/completions");
    let tools_schema = openai_tool_definitions();
    let mut proposed_actions: Vec<AiProposedAction> = Vec::new();

    for iter in 0..=MAX_TOOL_ITERATIONS {
        let mut body = json!({
            "model": model,
            "messages": conversation,
            "temperature": 0.2,
        });
        if iter < MAX_TOOL_ITERATIONS {
            body["tools"] = tools_schema.clone();
            body["tool_choice"] = json!("auto");
        }

        let mut req = client.post(&endpoint).json(&body);
        if let Some(ref token) = managed_key {
            req = req.bearer_auth(token.as_str());
        }
        let resp = req
            .send()
            .await
            .map_err(|err| format!("Gagal menghubungi server AI lokal ({err})."))?;
        let status = resp.status();
        let raw_text = read_response_text_capped(
            resp,
            MAX_CHAT_RESPONSE_BYTES,
            "Gagal membaca respons AI lokal.",
            "Respons AI lokal melebihi batas ukuran.",
        )
        .await?;
        if !status.is_success() {
            return Err(format!(
                "Server AI lokal mengembalikan HTTP {}: {}",
                status.as_u16(),
                truncate_chars(&raw_text, 200)
            ));
        }

        let parsed: OpenAiChatResponse = serde_json::from_str(&raw_text)
            .map_err(|_| "Format respons /v1/chat/completions tidak valid.".to_string())?;
        let choice = parsed
            .choices
            .into_iter()
            .next()
            .ok_or_else(|| "Server AI lokal tidak mengembalikan pilihan jawaban.".to_string())?;

        let tool_calls = choice.message.tool_calls.unwrap_or_default();
        let text_reply = choice.message.content.unwrap_or_default();

        if tool_calls.is_empty() || iter == MAX_TOOL_ITERATIONS {
            let final_reply = if text_reply.trim().is_empty() && !proposed_actions.is_empty() {
                let list = proposed_actions
                    .iter()
                    .map(|a| format!("- {}", a.summary))
                    .collect::<Vec<_>>()
                    .join("\n");
                format!("Berikut usulan perubahan yang menunggu persetujuan Anda:\n{list}")
            } else {
                text_reply
            };
            return Ok(AiChatResponse {
                reply: final_reply,
                proposed_actions,
            });
        }

        let normalized_calls: Vec<JsonValue> = tool_calls
            .iter()
            .enumerate()
            .map(|(idx, tc)| {
                let call_id = tc
                    .id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| format!("call_{iter}_{idx}"));
                let args_str = match &tc.function.arguments {
                    JsonValue::String(s) => s.clone(),
                    other => other.to_string(),
                };
                json!({
                    "id": call_id,
                    "type": tc.call_type.as_deref().unwrap_or("function"),
                    "function": {
                        "name": tc.function.name,
                        "arguments": args_str,
                    }
                })
            })
            .collect();

        conversation.push(json!({
            "role": "assistant",
            "content": text_reply,
            "tool_calls": normalized_calls,
        }));

        for (idx, tc) in tool_calls.iter().enumerate() {
            let call_id = tc
                .id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| format!("call_{iter}_{idx}"));
            let tool_name = tc.function.name.trim();
            let tool_result = match parse_tool_arguments(&tc.function.arguments) {
                Ok(parsed_args) => {
                    execute_tool_call_on_db(db_state, tool_name, &parsed_args, &mut proposed_actions)
                }
                Err(err) => json!({ "error": err }),
            };

            conversation.push(json!({
                "role": "tool",
                "tool_call_id": call_id,
                "name": tool_name,
                "content": tool_result.to_string(),
            }));
        }
    }

    unreachable!("loop always returns on iter == MAX_TOOL_ITERATIONS")
}

pub fn apply_ai_action(
    db_state: &DbState,
    action: AiProposedAction,
) -> Result<AiApplyActionResult, String> {
    if action.action_id.trim().is_empty() {
        return Err("ID aksi usulan tidak valid.".to_string());
    }

    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| {
        "Database masih terkunci. Masukkan PIN untuk menerapkan perubahan.".to_string()
    })?;

    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|err| format!("Gagal memulai transaksi database: {err}"))?;

    let outcome = (|| -> Result<AiApplyActionResult, String> {
        match &action.detail {
            AiActionDetail::CreateCalendarEvent(payload) => {
                let input = validate_create_calendar_payload(payload)?;
                let item = upsert_calendar_event_on_conn(conn, input)?;
                Ok(AiApplyActionResult {
                    action_id: action.action_id.clone(),
                    action_type: "create_calendar_event".to_string(),
                    message: format!("Agenda '{}' berhasil ditambahkan.", item.title),
                    calendar_item: Some(item),
                    rpl_row: None,
                })
            }
            AiActionDetail::UpdateCalendarEvent(payload) => {
                let input = validate_update_calendar_payload(conn, payload)?;
                let item = upsert_calendar_event_on_conn(conn, input)?;
                Ok(AiApplyActionResult {
                    action_id: action.action_id.clone(),
                    action_type: "update_calendar_event".to_string(),
                    message: format!("Agenda '{}' berhasil diperbarui.", item.title),
                    calendar_item: Some(item),
                    rpl_row: None,
                })
            }
            AiActionDetail::UpdateRplStatus(payload) => {
                let input = validate_update_rpl_payload(conn, payload)?;
                let row = update_rpl_tracker_on_conn(conn, input)?;
                Ok(AiApplyActionResult {
                    action_id: action.action_id.clone(),
                    action_type: "update_rpl_status".to_string(),
                    message: format!(
                        "Status RPL '{}' diperbarui menjadi '{}'.",
                        row.topic, row.status
                    ),
                    calendar_item: None,
                    rpl_row: Some(row),
                })
            }
        }
    })();

    match outcome {
        Ok(res) => {
            conn.execute_batch("COMMIT;")
                .map_err(|err| format!("Gagal menyimpan transaksi perubahan AI: {err}"))?;
            Ok(res)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(err)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{DbPaths, setup_pin_with_paths};

    struct TempDirGuard(std::path::PathBuf);
    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let unique = format!(
                "sigurubk_ai_test_{label}_{}_{}",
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
    fn url_normalization_allows_loopback_and_rejects_external_hosts() {
        assert_eq!(
            normalize_and_validate_loopback_base_url("http://127.0.0.1:11434").unwrap(),
            "http://127.0.0.1:11434/v1"
        );
        assert_eq!(
            normalize_and_validate_loopback_base_url("http://127.0.0.1:11434/").unwrap(),
            "http://127.0.0.1:11434/v1"
        );
        assert_eq!(
            normalize_and_validate_loopback_base_url("http://127.0.0.1:11434/v1/").unwrap(),
            "http://127.0.0.1:11434/v1"
        );
        assert_eq!(
            normalize_and_validate_loopback_base_url("http://localhost:1234/v1").unwrap(),
            "http://localhost:1234/v1"
        );
        assert_eq!(
            normalize_and_validate_loopback_base_url("http://[::1]:8080").unwrap(),
            "http://[::1]:8080/v1"
        );
        assert_eq!(
            normalize_and_validate_loopback_base_url("http://127.0.0.1:9999/custom/").unwrap(),
            "http://127.0.0.1:9999/custom/v1"
        );

        for rejected in [
            "",
            "https://api.openai.com/v1",
            "http://192.168.1.10:11434/v1",
            "http://10.0.0.5:8080",
            "http://0.0.0.0:11434",
            "http://localhost.evil.com:11434/v1",
            "http://user:pass@127.0.0.1:11434/v1",
            "ftp://127.0.0.1:11434/v1",
            "http://127.0.0.1:11434/v1?leak=1",
        ] {
            assert!(
                normalize_and_validate_loopback_base_url(rejected).is_err(),
                "Expected rejection for URL: {rejected}"
            );
        }
    }

    #[test]
    fn all_ai_commands_reject_when_db_locked() {
        let locked_db = DbState::new();
        let proc_state = AiManagedProcessState::new();

        let detect_err =
            tauri::async_runtime::block_on(detect_local_servers(&locked_db, &proc_state))
                .unwrap_err();
        assert!(detect_err.contains("terkunci"));

        let check_err = tauri::async_runtime::block_on(check_local_connection(
            &locked_db,
            &proc_state,
            "http://127.0.0.1:11434".to_string(),
        ))
        .unwrap_err();
        assert!(check_err.contains("terkunci"));

        let chat_err = tauri::async_runtime::block_on(run_ai_chat(
            &locked_db,
            &proc_state,
            AiChatRequest {
                base_url: "http://127.0.0.1:11434".to_string(),
                model: "qwen2.5:3b".to_string(),
                messages: vec![AiChatMessageInput {
                    role: "user".to_string(),
                    content: "Ringkas jadwal".to_string(),
                }],
            },
        ))
        .unwrap_err();
        assert!(chat_err.contains("terkunci"));

        let apply_err = apply_ai_action(
            &locked_db,
            AiProposedAction {
                action_id: "act_locked".to_string(),
                summary: "Uji terkunci".to_string(),
                detail: AiActionDetail::CreateCalendarEvent(CreateCalendarEventPayload {
                    title: "Rapat".to_string(),
                    description: None,
                    category: Some("umum".to_string()),
                    start_at: "2026-12-10".to_string(),
                    end_at: None,
                    all_day: Some(true),
                    location: None,
                    status: None,
                }),
            },
        )
        .unwrap_err();
        assert!(apply_err.contains("terkunci"));
    }

    #[test]
    fn apply_action_rejects_malformed_inputs_and_fictitious_ids_without_mutating_db() {
        let (_dir, db_state) = setup_unlocked_db("apply_reject");
        {
            let guard = db_state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO rpl_documents (
                    academic_year, semester, target_class, service_component, service_domain,
                    topic, skkpd_goal, method, media, status
                 ) VALUES ('2026/2027', 'Ganjil', 'X-A', 'Layanan Dasar', 'Pribadi', 'Manajemen Stres', 'Kematangan Emosi', 'Diskusi', 'Slide', 'draft');",
                [],
            )
            .unwrap();
        }

        // 1. Tanggal cacat pada create_calendar_event
        let bad_date = apply_ai_action(
            &db_state,
            AiProposedAction {
                action_id: "bad_1".to_string(),
                summary: "Invalid date".to_string(),
                detail: AiActionDetail::CreateCalendarEvent(CreateCalendarEventPayload {
                    title: "Konseling Kelompok".to_string(),
                    description: None,
                    category: Some("layanan".to_string()),
                    start_at: "2026-02-30".to_string(),
                    end_at: None,
                    all_day: Some(true),
                    location: None,
                    status: None,
                }),
            },
        );
        assert!(bad_date.is_err());

        // 2. Kategori tidak valid
        let bad_cat = apply_ai_action(
            &db_state,
            AiProposedAction {
                action_id: "bad_2".to_string(),
                summary: "Invalid category".to_string(),
                detail: AiActionDetail::CreateCalendarEvent(CreateCalendarEventPayload {
                    title: "Agenda A".to_string(),
                    description: None,
                    category: Some("rahasia".to_string()),
                    start_at: "2026-12-10T09:00:00".to_string(),
                    end_at: Some("2026-12-10T08:00:00".to_string()),
                    all_day: Some(false),
                    location: None,
                    status: None,
                }),
            },
        );
        assert!(bad_cat.is_err());

        // 3. ID agenda fiktif pada update_calendar_event
        let missing_cal = apply_ai_action(
            &db_state,
            AiProposedAction {
                action_id: "bad_3".to_string(),
                summary: "Missing calendar ID".to_string(),
                detail: AiActionDetail::UpdateCalendarEvent(UpdateCalendarEventPayload {
                    id: 99999,
                    title: Some("Diubah".to_string()),
                    description: None,
                    category: None,
                    start_at: None,
                    end_at: None,
                    all_day: None,
                    location: None,
                    status: None,
                }),
            },
        );
        assert!(missing_cal.is_err());

        // 4. ID RPL fiktif & status RPL tidak valid & jam tidak valid
        let missing_rpl = apply_ai_action(
            &db_state,
            AiProposedAction {
                action_id: "bad_4".to_string(),
                summary: "Missing RPL ID".to_string(),
                detail: AiActionDetail::UpdateRplStatus(UpdateRplStatusPayload {
                    id: 88888,
                    status: "terjadwal".to_string(),
                    tanggal_rencana: Some("2026-12-15".to_string()),
                    waktu_mulai: None,
                    waktu_selesai: None,
                    tanggal_realisasi: None,
                    catatan_evaluasi: None,
                }),
            },
        );
        assert!(missing_rpl.is_err());

        let bad_rpl_status = apply_ai_action(
            &db_state,
            AiProposedAction {
                action_id: "bad_5".to_string(),
                summary: "Invalid RPL status".to_string(),
                detail: AiActionDetail::UpdateRplStatus(UpdateRplStatusPayload {
                    id: 1,
                    status: "batal_total".to_string(),
                    tanggal_rencana: None,
                    waktu_mulai: None,
                    waktu_selesai: None,
                    tanggal_realisasi: None,
                    catatan_evaluasi: None,
                }),
            },
        );
        assert!(bad_rpl_status.is_err());

        let bad_rpl_time = apply_ai_action(
            &db_state,
            AiProposedAction {
                action_id: "bad_6".to_string(),
                summary: "Invalid RPL time".to_string(),
                detail: AiActionDetail::UpdateRplStatus(UpdateRplStatusPayload {
                    id: 1,
                    status: "terjadwal".to_string(),
                    tanggal_rencana: Some("2026-12-15".to_string()),
                    waktu_mulai: Some("10:00".to_string()),
                    waktu_selesai: Some("09:00".to_string()),
                    tanggal_realisasi: None,
                    catatan_evaluasi: None,
                }),
            },
        );
        assert!(bad_rpl_time.is_err());

        // Pastikan DB tetap utuh (0 calendar_events, rpl_documents #1 masih 'draft')
        let guard = db_state.lock_conn().unwrap();
        let conn = guard.as_ref().unwrap();
        let cal_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM calendar_events;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(cal_count, 0);
        let rpl_status: String = conn
            .query_row("SELECT status FROM rpl_documents WHERE id = 1;", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(rpl_status, "draft");
    }

    #[test]
    fn apply_action_executes_create_calendar_and_update_rpl_transactionally() {
        let (_dir, db_state) = setup_unlocked_db("apply_ok");
        let rpl_id = {
            let guard = db_state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO rpl_documents (
                    academic_year, semester, target_class, service_component, service_domain,
                    topic, skkpd_goal, method, media, status
                 ) VALUES ('2026/2027', 'Ganjil', 'XI-B', 'Layanan Dasar', 'Karier', 'Perencanaan Karir', 'Wawasan Karir', 'Diskusi', 'Slide', 'draft');",
                [],
            )
            .unwrap();
            conn.last_insert_rowid()
        };

        let created = apply_ai_action(
            &db_state,
            AiProposedAction {
                action_id: "ok_1".to_string(),
                summary: "Tambah agenda rapat BK".to_string(),
                detail: AiActionDetail::CreateCalendarEvent(CreateCalendarEventPayload {
                    title: "Koordinasi Wali Kelas".to_string(),
                    description: Some("Evaluasi kehadiran siswa".to_string()),
                    category: Some("layanan".to_string()),
                    start_at: "2026-12-12T09:00:00".to_string(),
                    end_at: Some("2026-12-12T10:00:00".to_string()),
                    all_day: Some(false),
                    location: Some("Ruang BK".to_string()),
                    status: Some("terjadwal".to_string()),
                }),
            },
        )
        .unwrap();
        let cal_item = created.calendar_item.unwrap();
        assert_eq!(cal_item.title, "Koordinasi Wali Kelas");
        assert_eq!(cal_item.category, "layanan");

        let updated_rpl = apply_ai_action(
            &db_state,
            AiProposedAction {
                action_id: "ok_2".to_string(),
                summary: "Jadwalkan RPL".to_string(),
                detail: AiActionDetail::UpdateRplStatus(UpdateRplStatusPayload {
                    id: rpl_id,
                    status: "terjadwal".to_string(),
                    tanggal_rencana: Some("2026-12-14".to_string()),
                    waktu_mulai: Some("08:00".to_string()),
                    waktu_selesai: Some("08:45".to_string()),
                    tanggal_realisasi: None,
                    catatan_evaluasi: Some("Siap dilaksanakan".to_string()),
                }),
            },
        )
        .unwrap();
        let row = updated_rpl.rpl_row.unwrap();
        assert_eq!(row.status, "terjadwal");
        assert_eq!(row.tanggal_rencana.as_deref(), Some("2026-12-14"));
        assert_eq!(row.waktu_mulai.as_deref(), Some("08:00"));
        assert_eq!(row.waktu_selesai.as_deref(), Some("08:45"));
    }

    #[test]
    fn ai_chat_proposes_write_action_without_mutating_db_until_applied() {
        let (_dir, db_state) = setup_unlocked_db("chat_hitl");
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let addr = server.server_addr().to_ip().unwrap();
        let base_url = format!("http://{}:{}", addr.ip(), addr.port());

        let handle = std::thread::spawn(move || {
            // Iterasi 1: model memanggil tool baca + tool tulis
            let req1 = server.recv().unwrap();
            assert_eq!(req1.url(), "/v1/chat/completions");
            let resp1 = json!({
                "choices": [{
                    "message": {
                        "content": null,
                        "tool_calls": [
                            {
                                "id": "tc_1",
                                "type": "function",
                                "function": {
                                    "name": "get_app_summary",
                                    "arguments": "{}"
                                }
                            },
                            {
                                "id": "tc_2",
                                "type": "function",
                                "function": {
                                    "name": "create_calendar_event",
                                    "arguments": "{\"title\":\"Konseling Siswa\",\"start_at\":\"2026-12-20T10:00:00\",\"category\":\"layanan\"}"
                                }
                            }
                        ]
                    }
                }]
            });
            let _ = req1.respond(
                tiny_http::Response::from_string(resp1.to_string()).with_header(
                    tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap(),
                ),
            );

            // Iterasi 2: model menjawab dengan ringkasan
            let req2 = server.recv().unwrap();
            assert_eq!(req2.url(), "/v1/chat/completions");
            let resp2 = json!({
                "choices": [{
                    "message": {
                        "content": "Saya telah menyiapkan usulan agenda Konseling Siswa untuk Anda setujui."
                    }
                }]
            });
            let _ = req2.respond(
                tiny_http::Response::from_string(resp2.to_string()).with_header(
                    tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap(),
                ),
            );
        });

        let proc_state = AiManagedProcessState::new();
        let chat_res = tauri::async_runtime::block_on(run_ai_chat(
            &db_state,
            &proc_state,
            AiChatRequest {
                base_url,
                model: "qwen2.5:1.5b".to_string(),
                messages: vec![AiChatMessageInput {
                    role: "user".to_string(),
                    content: "Buatkan jadwal konseling siswa tanggal 20 Des jam 10".to_string(),
                }],
            },
        ))
        .unwrap();
        handle.join().unwrap();

        assert!(chat_res.reply.contains("usulan"));
        assert_eq!(chat_res.proposed_actions.len(), 1);

        // Sebelum ai_apply_action dipanggil, database harus masih kosong
        {
            let guard = db_state.lock_conn().unwrap();
            let count: i64 = guard
                .as_ref()
                .unwrap()
                .query_row("SELECT COUNT(*) FROM calendar_events;", [], |r| r.get(0))
                .unwrap();
            assert_eq!(count, 0);
        }

        // Terapkan setelah persetujuan
        let action = chat_res.proposed_actions.into_iter().next().unwrap();
        apply_ai_action(&db_state, action).unwrap();

        let guard = db_state.lock_conn().unwrap();
        let count: i64 = guard
            .as_ref()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM calendar_events;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn bearer_token_injected_only_for_active_managed_url() {
        let (_dir, db_state) = setup_unlocked_db("bearer_scope");
        let managed_srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let managed_port = managed_srv.server_addr().to_ip().unwrap().port();
        let other_srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let other_port = other_srv.server_addr().to_ip().unwrap().port();

        let secret = "0123456789abcdef0123456789abcdef0123456789abcdef";
        let proc_state = AiManagedProcessState::new();
        proc_state.set_test_session(managed_port, secret);

        let expected_auth = format!("Bearer {secret}");
        let h_managed = std::thread::spawn(move || {
            let req = managed_srv.recv().unwrap();
            let auth = req
                .headers()
                .iter()
                .find(|h| h.field.equiv("Authorization"))
                .map(|h| h.value.as_str().to_string());
            assert_eq!(auth.as_deref(), Some(expected_auth.as_str()));
            let _ = req.respond(tiny_http::Response::from_string(
                r#"{"data":[{"id":"qwen2.5-1.5b"}]}"#,
            ));
        });
        let h_other = std::thread::spawn(move || {
            let req = other_srv.recv().unwrap();
            let auth = req
                .headers()
                .iter()
                .find(|h| h.field.equiv("Authorization"))
                .map(|h| h.value.as_str().to_string());
            assert_eq!(auth, None);
            let _ = req.respond(tiny_http::Response::from_string(
                r#"{"data":[{"id":"external-model"}]}"#,
            ));
        });

        let managed_status = tauri::async_runtime::block_on(check_local_connection(
            &db_state,
            &proc_state,
            format!("http://127.0.0.1:{managed_port}/v1"),
        ))
        .unwrap();
        assert_eq!(managed_status.models, vec!["qwen2.5-1.5b"]);

        let other_status = tauri::async_runtime::block_on(check_local_connection(
            &db_state,
            &proc_state,
            format!("http://127.0.0.1:{other_port}/v1"),
        ))
        .unwrap();
        assert_eq!(other_status.models, vec!["external-model"]);

        h_managed.join().unwrap();
        h_other.join().unwrap();
    }
}
