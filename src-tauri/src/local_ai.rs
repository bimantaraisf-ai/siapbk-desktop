use std::collections::HashSet;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use rightkit_db::rusqlite::{Connection, params, params_from_iter, types::Value as SqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};
use url::{Host, Url};

use crate::backup::{format_utc_iso, now_unix_secs};
use crate::bk_admin::{
    AttendancePointsSummaryFilter, PrincipalDashboardFilter,
    bk_get_attendance_points_summary_on_conn, get_alumni_tracer_summary_on_conn,
    get_class_assignment_matrix_on_conn, get_principal_dashboard_summary_on_conn,
    get_sociometry_analysis_on_conn, list_bk_counselors_on_conn,
};
use crate::calendar::{
    CalendarScheduleItem, RplTrackerFilter, RplTrackerRow, UpdateRplTrackerInput,
    UpsertCalendarEventInput, get_rpl_tracker_stats_on_conn, list_unified_calendar_events_on_conn,
    normalize_rpl_status, update_rpl_tracker_on_conn, upsert_calendar_event_on_conn,
};
use crate::db::DbState;
use crate::gdrive::read_response_text_capped;
use crate::local_ai_manager::{AiManagedProcessState, format_model_display_name};

const DETECT_TIMEOUT_MS: u64 = 600;
const CHECK_TIMEOUT_SECS: u64 = 3;
const CHAT_TIMEOUT_SECS: u64 = 120;
const MAX_MODELS_RESPONSE_BYTES: usize = 1024 * 1024;
const MAX_CHAT_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
const MAX_TOOL_ITERATIONS: usize = 3;
const MAX_RETURNED_MODELS: usize = 64;
const MAX_CHAT_MESSAGES: usize = 40;
const MAX_LLM_HISTORY_MESSAGES: usize = 6;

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
        let trimmed = candidate.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Bersihkan path Windows/Unix dan ekstensi .gguf dari llama-server agar UI tidak menampilkan path mentah.
        let clean = if bearer_token.is_some()
            || trimmed.contains('\\')
            || trimmed.contains(":/")
            || trimmed.starts_with('/')
            || trimmed.to_ascii_lowercase().ends_with(".gguf")
        {
            format_model_display_name(trimmed)
        } else {
            trimmed.to_string()
        };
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
                COALESCE(SUM(CASE WHEN lower(trim(status)) IN ('active', 'aktif') THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN lower(trim(status)) IN ('active', 'aktif') AND risk_flag <> 0 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN lower(trim(status)) IN ('active', 'aktif') AND intervention_status = 'in_progress' THEN 1 ELSE 0 END), 0)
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
    let journal_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM bk_journals;", [], |r| r.get(0))
        .unwrap_or(0);
    let eval_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM bk_evaluations;", [], |r| r.get(0))
        .unwrap_or(0);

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
        "administration": {
            "journalCount": journal_count,
            "evaluationCount": eval_count,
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
                 ORDER BY CASE WHEN lower(trim(status)) IN ('active', 'aktif') THEN 0 ELSE 1 END, class_name ASC, full_name ASC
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
                topic, status, tanggal_rencana, waktu_mulai, waktu_selesai, tanggal_realisasi,
                jenis_layanan, alokasi_waktu, status_pelaksanaan, dimensi_profil_lulusan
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
            "jenisLayanan": r.get::<_, String>(12).unwrap_or_default(),
            "alokasiWaktu": r.get::<_, String>(13).unwrap_or_default(),
            "statusPelaksanaan": r.get::<_, String>(14).unwrap_or_default(),
            "dimensiProfilLulusan": r.get::<_, String>(15).unwrap_or_default(),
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

fn local_today_ymd(conn: &Connection) -> String {
    if let Ok(raw) = conn.query_row("SELECT date('now', 'localtime');", [], |r| r.get::<_, String>(0))
        && let Ok(valid) = validate_iso_date(&raw, "today")
    {
        return valid;
    }
    format_utc_iso(now_unix_secs())[..10].to_string()
}

fn parse_ymd(ymd: &str) -> Option<(i32, u32, u32)> {
    let valid = validate_iso_date(ymd, "date").ok()?;
    let year: i32 = valid[0..4].parse().ok()?;
    let month: u32 = valid[5..7].parse().ok()?;
    let day: u32 = valid[8..10].parse().ok()?;
    Some((year, month, day))
}

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = y - i64::from(m <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m64 = u64::from(m);
    let d64 = u64::from(d);
    let doy = (153 * (if m64 > 2 { m64 - 3 } else { m64 + 9 }) + 2) / 5 + d64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let year = y + i64::from(m <= 2);
    (year, m, d)
}

fn add_days_ymd(ymd: &str, delta_days: i64) -> Option<String> {
    let (y, m, d) = parse_ymd(ymd)?;
    let days = days_from_civil(i64::from(y), m, d) + delta_days;
    let (ny, nm, nd) = civil_from_days(days);
    Some(format!("{ny:04}-{nm:02}-{nd:02}"))
}

fn weekday_monday_zero(ymd: &str) -> Option<u32> {
    let (y, m, d) = parse_ymd(ymd)?;
    let days = days_from_civil(i64::from(y), m, d);
    // 1970-01-01 (days=0) adalah Kamis -> (0 + 3) % 7 = 3 (0=Senin .. 6=Minggu).
    Some((days + 3).rem_euclid(7) as u32)
}

fn format_indonesian_date(ymd: &str) -> String {
    let Some((y, m, d)) = parse_ymd(ymd) else {
        return ymd.to_string();
    };
    let day_name = match weekday_monday_zero(ymd) {
        Some(0) => "Senin",
        Some(1) => "Selasa",
        Some(2) => "Rabu",
        Some(3) => "Kamis",
        Some(4) => "Jumat",
        Some(5) => "Sabtu",
        Some(6) => "Minggu",
        _ => "",
    };
    let month_name = match m {
        1 => "Januari",
        2 => "Februari",
        3 => "Maret",
        4 => "April",
        5 => "Mei",
        6 => "Juni",
        7 => "Juli",
        8 => "Agustus",
        9 => "September",
        10 => "Oktober",
        11 => "November",
        12 => "Desember",
        _ => "",
    };
    format!("{day_name}, {d} {month_name} {y}")
}

fn week_bounds_monday_sunday(ymd: &str) -> Option<(String, String)> {
    let wd = weekday_monday_zero(ymd)?;
    let monday = add_days_ymd(ymd, -i64::from(wd))?;
    let sunday = add_days_ymd(&monday, 6)?;
    Some((monday, sunday))
}

fn contains_any_keyword(text_lower: &str, keywords: &[&str]) -> bool {
    keywords.iter().any(|kw| text_lower.contains(kw))
}

fn has_word(text_lower: &str, word: &str) -> bool {
    text_lower
        .split(|c: char| !c.is_alphanumeric())
        .any(|tok| tok == word)
}

fn is_stopword_token(tok: &str) -> bool {
    matches!(
        tok,
        "yang"
            | "dan"
            | "atau"
            | "untuk"
            | "dari"
            | "dengan"
            | "pada"
            | "hari"
            | "ini"
            | "besok"
            | "esok"
            | "lusa"
            | "minggu"
            | "bulan"
            | "tahun"
            | "pukul"
            | "jam"
            | "pkl"
            | "pagi"
            | "siang"
            | "sore"
            | "malam"
            | "ruang"
            | "kelas"
            | "siswa"
            | "jadwal"
            | "agenda"
            | "kalender"
            | "kegiatan"
            | "konseling"
            | "tindak"
            | "lanjut"
            | "buat"
            | "buatkan"
            | "bikin"
            | "usul"
            | "usulkan"
            | "tambah"
            | "tambahkan"
            | "jadwalkan"
            | "agendakan"
            | "cek"
            | "cari"
            | "lihat"
            | "tampilkan"
            | "ringkas"
            | "data"
            | "progres"
            | "program"
            | "layanan"
            | "rpl"
            | "belum"
            | "terlaksana"
            | "terjadwal"
            | "prioritas"
            | "early"
            | "warning"
            | "kasus"
            | "tolong"
            | "apa"
            | "siapa"
            | "kapan"
            | "dimana"
            | "berapa"
            | "ada"
            | "bisa"
            | "akan"
            | "sudah"
            | "masih"
            | "aktif"
            | "draft"
            | "tertunda"
            | "risiko"
            | "intervensi"
            | "pelanggaran"
            | "kotak"
            | "masalah"
            | "saat"
            | "beserta"
            | "dokumen"
            | "tanda"
            | "ringkasan"
    )
}

struct StudentContextRow {
    id: i64,
    nisn: String,
    full_name: String,
    class_name: String,
    status: String,
    risk_flag: i64,
    intervention_status: String,
    match_score: i32,
}

fn find_matching_students(conn: &Connection, prompt_lower: &str) -> Vec<StudentContextRow> {
    let tokens: Vec<&str> = prompt_lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| t.chars().count() >= 3 && !is_stopword_token(t))
        .collect();

    let Ok(mut stmt) = conn.prepare(
        "SELECT id, nisn, full_name, class_name, status, risk_flag, intervention_status
         FROM students
         ORDER BY CASE WHEN lower(trim(status)) IN ('active', 'aktif') THEN 0 ELSE 1 END, class_name ASC, full_name ASC;",
    ) else {
        return Vec::new();
    };
    let Ok(mut rows) = stmt.query([]) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    while let Ok(Some(r)) = rows.next() {
        let id: i64 = r.get(0).unwrap_or_default();
        let nisn: String = r.get(1).unwrap_or_default();
        let full_name: String = r.get(2).unwrap_or_default();
        let class_name: String = r.get(3).unwrap_or_default();
        let status: String = r.get(4).unwrap_or_default();
        let risk_flag: i64 = r.get(5).unwrap_or(0);
        let intervention_status: String = r.get(6).unwrap_or_default();

        let name_lower = full_name.to_ascii_lowercase();
        let class_lower = class_name.to_ascii_lowercase();
        let nisn_lower = nisn.to_ascii_lowercase();

        let mut score = 0i32;
        if !name_lower.is_empty() && prompt_lower.contains(&name_lower) {
            score += 100;
        }
        for tok in &tokens {
            if name_lower
                .split(|c: char| !c.is_alphanumeric())
                .any(|part| !part.is_empty() && (part == *tok || part.starts_with(tok)))
            {
                score += 15;
            } else if !nisn_lower.is_empty() && nisn_lower == *tok {
                score += 20;
            } else if !class_lower.is_empty() && class_lower == *tok {
                score += 5;
            }
        }
        if risk_flag != 0 {
            score += 2;
        }
        if intervention_status == "in_progress" {
            score += 1;
        }

        out.push(StudentContextRow {
            id,
            nisn,
            full_name,
            class_name,
            status,
            risk_flag,
            intervention_status,
            match_score: score,
        });
    }
    out
}

fn summarize_student_issue(
    conn: &Connection,
    row: &StudentContextRow,
    include_sensitive_snippets: bool,
) -> String {
    let mut parts = Vec::new();

    if let Ok((pts, alpa_cnt)) = conn.query_row(
        "SELECT
            COALESCE(SUM(CASE WHEN category = 'Pelanggaran' THEN ABS(points) ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN category = 'Pelanggaran' AND (
                instr(lower(description), 'alpa') > 0
                OR instr(lower(description), 'tanpa keterangan') > 0
                OR instr(lower(description), 'bolos') > 0
            ) THEN 1 ELSE 0 END), 0)
         FROM behavior_logs WHERE student_id = $1;",
        [row.id],
        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
    ) {
        if pts > 0 {
            parts.push(format!("{pts} poin pelanggaran"));
        }
        if alpa_cnt > 0 {
            parts.push(format!("{alpa_cnt}x alpa"));
        }
    }

    if include_sensitive_snippets
        && let Ok((sdate, stype, summary, follow_up)) = conn.query_row(
            "SELECT session_date, service_type, summary, follow_up_plan
             FROM counseling_records
             WHERE student_id = $1
             ORDER BY session_date DESC, id DESC
             LIMIT 1;",
            [row.id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            },
        )
    {
        let desc = if !summary.trim().is_empty() {
            truncate_chars(&summary, 80)
        } else if !follow_up.trim().is_empty() {
            truncate_chars(&follow_up, 80)
        } else {
            stype
        };
        parts.push(format!("konseling {sdate}: {desc}"));
    }

    if include_sensitive_snippets
        && let Ok((cat, msg, urgency)) = conn.query_row(
            "SELECT category, message, urgency
             FROM student_inbox
             WHERE status <> 'Selesai'
               AND (lower(student_name) = lower($1) OR (trim(nisn) <> '' AND nisn = $2))
             ORDER BY id DESC LIMIT 1;",
            params![row.full_name, row.nisn],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            },
        )
    {
        parts.push(format!(
            "kotak masalah [{urgency} - {cat}]: {}",
            truncate_chars(&msg, 70)
        ));
    }

    // Ringkas status/jumlah dokumen tindak lanjut POP BK tanpa membocorkan isi sensitif payload_json.
    if let Ok(mut stmt) = conn.prepare(
        "SELECT doc_type, payload_json
         FROM bk_case_documents
         WHERE student_id = $1
         ORDER BY event_date DESC, id DESC;",
    ) && let Ok(mut rows) = stmt.query([row.id])
    {
        let mut hv_cnt = 0i64;
        let mut cc_cnt = 0i64;
        let mut ic_cnt = 0i64;
        let mut rf_cnt = 0i64;
        let mut latest_ic_status: Option<String> = None;

        while let Ok(Some(r)) = rows.next() {
            let dtype: String = r.get(0).unwrap_or_default();
            match dtype.as_str() {
                "home_visit" => hv_cnt += 1,
                "case_conference" => cc_cnt += 1,
                "informed_consent" => {
                    ic_cnt += 1;
                    if latest_ic_status.is_none() {
                        let p_raw: String = r.get(1).unwrap_or_default();
                        if let Ok(val) = serde_json::from_str::<JsonValue>(&p_raw)
                            && let Some(st) = val.get("consentStatus").and_then(JsonValue::as_str)
                        {
                            let clean = st.trim();
                            if clean.eq_ignore_ascii_case("Setuju")
                                || clean.eq_ignore_ascii_case("Tidak Setuju")
                            {
                                latest_ic_status = Some(clean.to_string());
                            }
                        }
                    }
                }
                "referral" => rf_cnt += 1,
                _ => {}
            }
        }

        let mut doc_parts = Vec::new();
        if hv_cnt > 0 {
            doc_parts.push(format!("Home Visit {hv_cnt}x"));
        }
        if cc_cnt > 0 {
            doc_parts.push(format!("Konferensi Kasus {cc_cnt}x"));
        }
        if ic_cnt > 0 {
            if let Some(st) = latest_ic_status {
                doc_parts.push(format!("Informed Consent {ic_cnt}x ({st})"));
            } else {
                doc_parts.push(format!("Informed Consent {ic_cnt}x"));
            }
        }
        if rf_cnt > 0 {
            doc_parts.push(format!("Referral {rf_cnt}x"));
        }
        if !doc_parts.is_empty() {
            parts.push(format!("dokumen POP BK: {}", doc_parts.join(", ")));
        }
    }

    if parts.is_empty() {
        "Belum ada catatan masalah/konseling".to_string()
    } else {
        parts.join("; ")
    }
}

fn agenda_status_label(status: &str) -> &'static str {
    match status {
        "terlaksana" => "Terlaksana",
        "terjadwal" => "Belum terlaksana (Terjadwal)",
        "tertunda" => "Belum terlaksana (Tertunda)",
        "dibatalkan" => "Dibatalkan",
        _ => "Belum terlaksana",
    }
}

fn format_agenda_when(item: &CalendarScheduleItem) -> String {
    if item.all_day || item.start_at.len() <= 10 {
        format!("{} (Seharian)", item.start_at.chars().take(10).collect::<String>())
    } else if item.start_at.len() >= 16 {
        let date_part = &item.start_at[0..10];
        let time_part = &item.start_at[11..16];
        format!("{date_part} pukul {time_part}")
    } else {
        item.start_at.clone()
    }
}

pub(crate) fn build_grounded_context_block(
    conn: &Connection,
    latest_user_msg: &str,
    today_ymd: &str,
) -> String {
    use std::fmt::Write as _;

    let msg_lower = latest_user_msg.trim().to_ascii_lowercase();
    let tomorrow_ymd = add_days_ymd(today_ymd, 1).unwrap_or_else(|| today_ymd.to_string());
    let (week_start, week_end) = week_bounds_monday_sunday(today_ymd)
        .unwrap_or_else(|| (today_ymd.to_string(), tomorrow_ymd.clone()));

    let mut out = String::new();
    let _ = writeln!(out, "[DATA AKTUAL SI GURU BK]");
    let _ = writeln!(
        out,
        "Waktu Lokal: Hari ini {} ({}) | Besok {} ({}) | Minggu ini (Senin–Minggu): {} s.d. {}",
        format_indonesian_date(today_ymd),
        today_ymd,
        format_indonesian_date(&tomorrow_ymd),
        tomorrow_ymd,
        week_start,
        week_end
    );

    let wants_agenda = contains_any_keyword(
        &msg_lower,
        &[
            "jadwal",
            "agenda",
            "kalender",
            "minggu ini",
            "hari ini",
            "besok",
            "lusa",
            "belum terlaksana",
            "kegiatan",
        ],
    );
    let wants_rpl = contains_any_keyword(
        &msg_lower,
        &["rpl", "program", "progres", "layanan", "deep learning", "dimensi"],
    );
    let wants_journal = contains_any_keyword(
        &msg_lower,
        &["jurnal", "kegiatan", "laporan", "rekap", "layanan", "pelayanan", "konseling"],
    );
    let wants_evaluation = contains_any_keyword(
        &msg_lower,
        &[
            "evaluasi",
            "tindak lanjut",
            "understanding",
            "comfortable",
            "action",
            "ketuntasan",
            "sintaks",
            "deep learning",
        ],
    );
    let wants_team_or_school = contains_any_keyword(
        &msg_lower,
        &[
            "guru bk",
            "konselor",
            "tim bk",
            "rombel",
            "pengampu",
            "binaan",
            "pembagian",
            "kepala sekolah",
            "tingkat sekolah",
            "statistik sekolah",
            "rekap sekolah",
            "eksekutif",
            "beban kerja",
            "rasio",
            "koordinator",
        ],
    );
    let wants_sociometry = contains_any_keyword(
        &msg_lower,
        &[
            "sosiometri",
            "terisolir",
            "isolate",
            "populer",
            "star",
            "perundungan",
            "bully",
            "jejaring",
            "saling pilih",
            "mutual",
        ],
    );
    let wants_tracer = contains_any_keyword(
        &msg_lower,
        &[
            "tracer",
            "alumni",
            "lulusan",
            "serapan",
            "kuliah",
            "bekerja",
            "wirausaha",
            "lulus",
        ],
    );
    let wants_attendance_or_points = contains_any_keyword(
        &msg_lower,
        &[
            "absensi",
            "kehadiran",
            "terlambat",
            "alpa",
            "izin",
            "sakit",
            "qr",
            "poin",
            "pelanggaran",
            "prestasi",
            "kedisiplinan",
            "early warning",
        ],
    );
    let wants_students_kw = contains_any_keyword(
        &msg_lower,
        &[
            "siswa",
            "prioritas",
            "early warning",
            "kelas",
            "kasus",
            "konseling",
            "risiko",
            "intervensi",
            "pelanggaran",
            "kotak masalah",
            "home visit",
            "konferensi kasus",
            "informed consent",
            "referral",
            "alih tangan",
            "dokumen kasus",
            "tindak lanjut",
        ],
    );

    let all_students = find_matching_students(conn, &msg_lower);
    let has_student_name_match = all_students.iter().any(|s| s.match_score >= 15);
    let wants_students = wants_students_kw || has_student_name_match;

    if wants_agenda {
        let filter_uncompleted = msg_lower.contains("belum terlaksana");
        let events = list_unified_calendar_events_on_conn(conn, Some(&week_start), None)
            .unwrap_or_default();
        let mut filtered: Vec<CalendarScheduleItem> = events
            .into_iter()
            .filter(|it| {
                if filter_uncompleted {
                    it.status != "terlaksana" && it.status != "dibatalkan"
                } else {
                    it.status != "dibatalkan"
                }
            })
            .collect();
        if msg_lower.contains("minggu ini") {
            let in_week: Vec<CalendarScheduleItem> = filtered
                .iter()
                .filter(|it| {
                    let d: String = it.start_at.chars().take(10).collect();
                    d.as_str() >= week_start.as_str() && d.as_str() <= week_end.as_str()
                })
                .cloned()
                .collect();
            if !in_week.is_empty() {
                filtered = in_week;
            }
        }
        filtered.truncate(15);

        let _ = writeln!(out, "\nAgenda & Jadwal BK (maks 15 terdekat):");
        if filtered.is_empty() {
            let _ = writeln!(out, "- Tidak ada agenda yang sesuai pada rentang waktu ini.");
        } else {
            for item in &filtered {
                let loc = if item.location.trim().is_empty() {
                    "-".to_string()
                } else {
                    truncate_chars(&item.location, 45)
                };
                let _ = writeln!(
                    out,
                    "- {} | {} | Lokasi: {} | Status: {}",
                    format_agenda_when(item),
                    truncate_chars(&item.title, 80),
                    loc,
                    agenda_status_label(&item.status)
                );
            }
        }
    }

    if wants_students {
        let mut ranked = all_students;
        ranked.sort_by_key(|a| std::cmp::Reverse(a.match_score));

        let mut selected: Vec<StudentContextRow> = Vec::new();
        for row in ranked {
            if selected.len() >= 10 {
                break;
            }
            let is_active = row.status.trim().eq_ignore_ascii_case("active")
                || row.status.trim().eq_ignore_ascii_case("aktif");
            if !is_active && row.match_score < 15 {
                continue;
            }
            if has_student_name_match && !wants_students_kw && row.match_score < 15 {
                continue;
            }
            if row.match_score > 0 || wants_students_kw {
                selected.push(row);
            }
        }

        let (total_active, total_risk, total_in_progress): (i64, i64, i64) = conn
            .query_row(
                "SELECT
                    COALESCE(SUM(CASE WHEN lower(trim(status)) IN ('active', 'aktif') THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN lower(trim(status)) IN ('active', 'aktif') AND risk_flag <> 0 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN lower(trim(status)) IN ('active', 'aktif') AND intervention_status = 'in_progress' THEN 1 ELSE 0 END), 0)
                 FROM students;",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap_or((0, 0, 0));

        let _ = writeln!(
            out,
            "\nSiswa & Early Warning (Total aktif: {total_active}, Tanda risiko: {total_risk}, Intervensi aktif: {total_in_progress}):"
        );
        if selected.is_empty() {
            let _ = writeln!(out, "- Tidak ada siswa yang cocok atau bertanda prioritas.");
        } else {
            for row in &selected {
                let mut flags = Vec::new();
                if row.risk_flag != 0 {
                    flags.push("Prioritas Early Warning");
                }
                match row.intervention_status.as_str() {
                    "in_progress" => flags.push("Intervensi Aktif"),
                    "completed" => flags.push("Intervensi Selesai"),
                    _ => {}
                }
                let flag_label = if flags.is_empty() {
                    row.status.clone()
                } else {
                    flags.join(", ")
                };
                let nisn_label = if row.nisn.trim().is_empty() {
                    "-".to_string()
                } else {
                    row.nisn.clone()
                };
                let issue = summarize_student_issue(conn, row, !wants_team_or_school);
                let _ = writeln!(
                    out,
                    "- {} | Kelas: {} | NISN: {} | Status: {} | Ringkasan: {}",
                    row.full_name, row.class_name, nisn_label, flag_label, issue
                );
            }
        }
    }

    if wants_rpl {
        let stats = get_rpl_tracker_stats_on_conn(conn, &RplTrackerFilter::default()).ok();
        let _ = writeln!(out, "\nProgram & RPL Deep Learning:");
        if let Some(st) = stats {
            let _ = writeln!(
                out,
                "- Ringkasan: Total {} dokumen | Terlaksana: {} ({:.0}%) | Terjadwal: {} | Draft: {} | Tertunda: {}",
                st.total,
                st.terlaksana,
                st.completion_percent,
                st.terjadwal,
                st.draft,
                st.tertunda
            );
            if st.total > 0
                && let Ok(mut stmt) = conn.prepare(
                    "SELECT target_class, komponen_pop, service_domain, topic, status, tanggal_rencana,
                            jenis_layanan, dimensi_profil_lulusan, praktik_pedagogis
                     FROM rpl_documents
                     ORDER BY CASE status WHEN 'tertunda' THEN 0 WHEN 'draft' THEN 1 WHEN 'terjadwal' THEN 2 ELSE 3 END, id DESC
                     LIMIT 10;",
                )
                && let Ok(mut rows) = stmt.query([])
            {
                while let Ok(Some(r)) = rows.next() {
                    let cls: String = r.get(0).unwrap_or_default();
                    let pop: String = r.get(1).unwrap_or_default();
                    let dom: String = r.get(2).unwrap_or_default();
                    let topic: String = r.get(3).unwrap_or_default();
                    let status: String = r.get(4).unwrap_or_else(|_| "draft".to_string());
                    let plan: String = r
                        .get::<_, Option<String>>(5)
                        .ok()
                        .flatten()
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| "belum dijadwalkan".to_string());
                    let jenis: String = r.get(6).unwrap_or_default();
                    let dimensi_raw: String = r.get(7).unwrap_or_default();
                    let dimensi_list = serde_json::from_str::<Vec<String>>(&dimensi_raw)
                        .unwrap_or_default()
                        .join(", ");
                    let dim_note = if dimensi_list.is_empty() {
                        String::new()
                    } else {
                        format!(" | Dimensi: {}", truncate_chars(&dimensi_list, 55))
                    };
                    let jenis_note = if jenis.trim().is_empty() {
                        String::new()
                    } else {
                        format!(" ({jenis})")
                    };
                    let _ = writeln!(
                        out,
                        "  * [{status}] {}{jenis_note} (Kelas {cls}, {pop} • {dom}, rencana: {plan}{dim_note})",
                        truncate_chars(&topic, 65)
                    );
                }
            }
        } else {
            let _ = writeln!(out, "- Data RPL belum tersedia.");
        }
    }

    if wants_journal {
        let total_j: i64 = conn
            .query_row("SELECT COUNT(*) FROM bk_journals;", [], |r| r.get(0))
            .unwrap_or(0);
        let total_peserta: i64 = conn
            .query_row("SELECT COALESCE(SUM(jumlah_peserta), 0) FROM bk_journals;", [], |r| r.get(0))
            .unwrap_or(0);
        let _ = writeln!(
            out,
            "\nJurnal BK (Total: {total_j} kegiatan, {total_peserta} peserta terlayani):"
        );
        if total_j == 0 {
            let _ = writeln!(out, "- Belum ada entri Jurnal BK.");
        } else if let Ok(mut stmt) = conn.prepare(
            "SELECT tanggal, bidang_layanan, komponen_layanan, jenis_kegiatan, sasaran, jumlah_peserta, hasil_tindak_lanjut
             FROM bk_journals
             ORDER BY tanggal DESC, id DESC
             LIMIT 8;",
        ) && let Ok(mut rows) = stmt.query([]) {
            while let Ok(Some(r)) = rows.next() {
                let tgl: String = r.get(0).unwrap_or_default();
                let bid: String = r.get(1).unwrap_or_default();
                let komp: String = r.get(2).unwrap_or_default();
                let jenis: String = r.get(3).unwrap_or_default();
                let sas: String = r.get(4).unwrap_or_default();
                let jml: i64 = r.get(5).unwrap_or(0);
                let hasil: String = r.get(6).unwrap_or_default();
                let _ = writeln!(
                    out,
                    "- {tgl} | {} | {bid} ({komp}) | Sasaran: {sas} ({jml} siswa) | Hasil: {}",
                    truncate_chars(&jenis, 60),
                    truncate_chars(&hasil, 60)
                );
            }
        }
    }

    if wants_evaluation {
        let (total_ev, avg_proses, avg_hasil): (i64, f64, f64) = conn
            .query_row(
                "SELECT COUNT(*), COALESCE(AVG(proses_persentase), 0), COALESCE(AVG(hasil_ketuntasan_pct), 0)
                 FROM bk_evaluations;",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap_or((0, 0.0, 0.0));
        let _ = writeln!(
            out,
            "\nEvaluasi Pelaksanaan BK (Total: {total_ev} laporan | Rerata Proses: {avg_proses:.1}% | Rerata Ketuntasan Hasil UCA: {avg_hasil:.1}%):"
        );
        if total_ev == 0 {
            let _ = writeln!(out, "- Belum ada laporan Evaluasi Pelaksanaan BK.");
        } else if let Ok(mut stmt) = conn.prepare(
            "SELECT tanggal_evaluasi, judul_program, bidang_layanan, proses_persentase,
                    hasil_ketuntasan_pct, hasil_kategori, rekomendasi_tindak_lanjut
             FROM bk_evaluations
             ORDER BY tanggal_evaluasi DESC, id DESC
             LIMIT 6;",
        ) && let Ok(mut rows) = stmt.query([]) {
            while let Ok(Some(r)) = rows.next() {
                let tgl: String = r.get(0).unwrap_or_default();
                let judul: String = r.get(1).unwrap_or_default();
                let bid: String = r.get(2).unwrap_or_default();
                let pr: f64 = r.get(3).unwrap_or(0.0);
                let hs: f64 = r.get(4).unwrap_or(0.0);
                let kat: String = r.get(5).unwrap_or_default();
                let rek: String = r.get(6).unwrap_or_default();
                let _ = writeln!(
                    out,
                    "- {tgl} | {} ({bid}) | Proses: {pr:.1}% | Hasil: {hs:.1}% ({kat}) | Rekomendasi: {}",
                    truncate_chars(&judul, 60),
                    truncate_chars(&rek, 70)
                );
            }
        }
    }

    if wants_team_or_school {
        let active_year: String = conn
            .query_row(
                "SELECT COALESCE(NULLIF(trim(active_academic_year), ''), '2025/2026')
                 FROM school_settings WHERE id = 1 LIMIT 1;",
                [],
                |r| r.get(0),
            )
            .unwrap_or_else(|_| "2025/2026".to_string());
        let counselors = list_bk_counselors_on_conn(conn, false).unwrap_or_default();
        let matrix = get_class_assignment_matrix_on_conn(conn, &active_year).unwrap_or_default();
        let summary = get_principal_dashboard_summary_on_conn(
            conn,
            PrincipalDashboardFilter {
                academic_year: active_year.clone(),
                semester: None,
            },
        )
        .ok();

        let _ = writeln!(out, "\nTim Guru BK & Pembagian Rombel Asuh (TA {active_year}):");
        if counselors.is_empty() {
            let _ = writeln!(out, "- Belum ada data Guru BK aktif.");
        } else {
            for c in &counselors {
                let classes: Vec<String> = matrix
                    .iter()
                    .filter(|m| m.counselor_id.as_deref() == Some(c.id.as_str()))
                    .map(|m| format!("{} ({} siswa)", m.class_name, m.student_count))
                    .collect();
                let total_siswa: i64 = matrix
                    .iter()
                    .filter(|m| m.counselor_id.as_deref() == Some(c.id.as_str()))
                    .map(|m| m.student_count)
                    .sum();
                let role_lbl = if c.role == "koordinator" {
                    "Koordinator BK"
                } else {
                    "Guru BK"
                };
                let cls_lbl = if classes.is_empty() {
                    "Belum ada rombel asuh".to_string()
                } else {
                    classes.join(", ")
                };
                let _ = writeln!(
                    out,
                    "- {} ({role_lbl}) | Total: {total_siswa} siswa | Rombel: {cls_lbl}",
                    c.name
                );
            }
            let unassigned: Vec<String> = matrix
                .iter()
                .filter(|m| m.counselor_id.is_none())
                .map(|m| format!("{} ({} siswa)", m.class_name, m.student_count))
                .collect();
            if !unassigned.is_empty() {
                let _ = writeln!(
                    out,
                    "- Rombel belum memiliki pengampu ({}): {}",
                    unassigned.len(),
                    unassigned.join(", ")
                );
            }
        }

        if let Some(sum) = summary {
            let km = &sum.key_metrics;
            let fu = &sum.follow_up_summary;
            let _ = writeln!(
                out,
                "\nRingkasan Eksekutif Tingkat Sekolah (Agregat Non-Rahasia, TA {}):",
                sum.academic_year
            );
            let _ = writeln!(
                out,
                "- Siswa Aktif: {} ({} rombel) | Guru BK Aktif: {} | Layanan Terlaksana: {} | Progres RPL: {}/{} ({:.1}%) | Pantauan Early Warning: {} siswa",
                km.total_active_students,
                km.total_classes,
                km.active_counselors_count,
                km.total_services_realized,
                km.rpl_terlaksana,
                km.rpl_total,
                km.rpl_completion_percent,
                km.early_warning_students_count
            );
            let dom_line: Vec<String> = sum
                .domain_distribution
                .iter()
                .map(|d| format!("{}: {} realisasi / {} RPL", d.domain, d.journal_count, d.rpl_count))
                .collect();
            let _ = writeln!(out, "- Distribusi 4 Bidang: {}", dom_line.join(" | "));
            let _ = writeln!(
                out,
                "- Rekap Tindak Lanjut: Home Visit {}, Konferensi Kasus {}, Referral {}, Informed Consent {}",
                fu.home_visit_count,
                fu.case_conference_count,
                fu.referral_count,
                fu.informed_consent_count
            );
            if !sum.grade_level_stats.is_empty() {
                let gr_line: Vec<String> = sum
                    .grade_level_stats
                    .iter()
                    .map(|g| {
                        format!(
                            "Tingkat {}: {} siswa, {} layanan, {} EW",
                            g.grade_level, g.students_count, g.services_realized_count, g.early_warning_count
                        )
                    })
                    .collect();
                let _ = writeln!(out, "- Per Tingkat Kelas: {}", gr_line.join(" | "));
            }
        }
    }

    if wants_sociometry {
        let _ = writeln!(out, "\nRingkasan Sosiometri Kelas Terbaru (Asas Kerahasiaan BK):");
        if let Ok(mut stmt) = conn.prepare(
            "SELECT id, class_name, academic_year, COALESCE(NULLIF(trim(criterion), ''), criteria_question)
             FROM sociometry_sessions
             ORDER BY id DESC
             LIMIT 3;",
        ) && let Ok(mut rows) = stmt.query([]) {
            let mut count = 0;
            while let Ok(Some(r)) = rows.next() {
                let sid: i64 = r.get(0).unwrap_or(0);
                if let Ok(ana) = get_sociometry_analysis_on_conn(conn, sid) {
                    count += 1;
                    let star_names: Vec<String> =
                        ana.stars.iter().take(3).map(|s| s.full_name.clone()).collect();
                    let iso_names: Vec<String> =
                        ana.isolates.iter().take(10).map(|s| s.full_name.clone()).collect();
                    let _ = writeln!(
                        out,
                        "- Kelas {} (TA {} | Responden {}/{} | Pasangan Mutual: {}): Star ({}) [{}] | Terisolir / Isolate (0 pilihan positif, prioritas preventif): {} [{}]",
                        ana.class_name,
                        ana.academic_year,
                        ana.respondents_count,
                        ana.total_students,
                        ana.mutual_pairs.len(),
                        ana.stars.len(),
                        if star_names.is_empty() { "-".to_string() } else { star_names.join(", ") },
                        ana.isolates.len(),
                        if iso_names.is_empty() { "Tidak ada".to_string() } else { iso_names.join(", ") }
                    );
                }
            }
            if count == 0 {
                let _ = writeln!(out, "- Belum ada sesi sosiometri yang tercatat.");
            }
        }
    }

    if wants_tracer {
        let _ = writeln!(out, "\nRingkasan Tracer Study Lulusan (Alumni):");
        match get_alumni_tracer_summary_on_conn(conn, None) {
            Ok(sum) if sum.total_alumni > 0 => {
                let _ = writeln!(
                    out,
                    "- Total Alumni: {} ({} terdata) | Kuliah: {} ({:.1}%) | Bekerja: {} ({:.1}%) | Wirausaha: {} ({:.1}%) | Kursus: {} ({:.1}%) | Belum Terdata: {} ({:.1}%)",
                    sum.total_alumni,
                    sum.tracked_count,
                    sum.kuliah_count,
                    sum.kuliah_pct,
                    sum.bekerja_count,
                    sum.bekerja_pct,
                    sum.wirausaha_count,
                    sum.wirausaha_pct,
                    sum.kursus_count,
                    sum.kursus_pct,
                    sum.belum_terdata_count,
                    sum.belum_terdata_pct
                );
            }
            _ => {
                let _ = writeln!(out, "- Belum ada data alumni untuk Tracer Study.");
            }
        }
    }

    if wants_attendance_or_points
        && let Ok(att_sum) = bk_get_attendance_points_summary_on_conn(
            conn,
            AttendancePointsSummaryFilter {
                reference_date: Some(today_ymd.to_string()),
                ..Default::default()
            },
        )
    {
        if wants_team_or_school {
            let mut tot_hadir = 0usize;
            let mut tot_late = 0usize;
            let mut tot_alpa = 0usize;
            let mut tot_ach = 0i64;
            let mut tot_vio = 0i64;
            for cs in &att_sum.class_summaries {
                tot_hadir += cs.hadir_count;
                tot_late += cs.terlambat_count;
                tot_alpa += cs.alpa_count;
                tot_ach += cs.achievement_points;
                tot_vio += cs.violation_points;
            }
            let _ = writeln!(
                out,
                "\nRingkasan Agregat Absensi & Poin Sekolah (TA {}, Ref {}):",
                att_sum.academic_year, att_sum.reference_date
            );
            let _ = writeln!(
                out,
                "- Total Siswa Aktif: {} | Early Warning Absensi/Poin: {} | Hadir: {} | Terlambat: {} | Alpa: {} | Poin Prestasi: +{} | Poin Pelanggaran: {}",
                att_sum.total_students,
                att_sum.early_warning_count,
                tot_hadir,
                tot_late,
                tot_alpa,
                tot_ach,
                tot_vio
            );
            for cs in att_sum.class_summaries.iter().take(6) {
                let _ = writeln!(
                    out,
                    "  * Kelas {}: {} siswa | Hadir {} | Terlambat {} | Alpa {} | EW {}",
                    cs.class_name,
                    cs.student_count,
                    cs.hadir_count,
                    cs.terlambat_count,
                    cs.alpa_count,
                    cs.early_warning_count
                );
            }
        } else {
            let _ = writeln!(
                out,
                "\nRingkasan Absensi & Poin Kedisiplinan/Prestasi (TA {}, Early Warning: {} siswa):",
                att_sum.academic_year, att_sum.early_warning_count
            );
            let mut shown = 0usize;
            for st in &att_sum.early_warning_students {
                if shown >= 6 {
                    break;
                }
                let _ = writeln!(
                    out,
                    "- [EW] {} ({}): Hadir {} | Terlambat {} | Alpa {} | 30h Terlambat/Alpa {}x | Prestasi +{} | Pelanggaran {} ({})",
                    st.student_name,
                    st.class_name,
                    st.hadir_count,
                    st.terlambat_count,
                    st.alpa_count,
                    st.recent_30d_late_or_alpa,
                    st.achievement_points,
                    st.violation_points,
                    st.warning_reasons.join("; ")
                );
                shown += 1;
            }
            if shown < 6 {
                for st in att_sum
                    .student_summaries
                    .iter()
                    .filter(|s| !s.is_early_warning && (s.achievement_points > 0 || s.violation_points < 0 || s.terlambat_count > 0 || s.alpa_count > 0))
                    .take(6 - shown)
                {
                    let _ = writeln!(
                        out,
                        "- {} ({}): Hadir {} | Terlambat {} | Alpa {} | Prestasi +{} | Pelanggaran {}",
                        st.student_name,
                        st.class_name,
                        st.hadir_count,
                        st.terlambat_count,
                        st.alpa_count,
                        st.achievement_points,
                        st.violation_points
                    );
                    shown += 1;
                }
            }
            if shown == 0 {
                let _ = writeln!(out, "- Belum ada catatan absensi atau poin perilaku yang terekam.");
            }
        }
    }

    if !wants_agenda
        && !wants_students
        && !wants_rpl
        && !wants_journal
        && !wants_evaluation
        && !wants_team_or_school
        && !wants_sociometry
        && !wants_tracer
        && !wants_attendance_or_points
        && let Ok(summary) = tool_get_app_summary(conn)
    {
        let st_active = summary["students"]["active"].as_i64().unwrap_or(0);
        let st_risk = summary["students"]["highRisk"].as_i64().unwrap_or(0);
        let rpl_total = summary["rplProgress"]["total"].as_i64().unwrap_or(0);
        let rpl_done = summary["rplProgress"]["terlaksana"].as_i64().unwrap_or(0);
        let open_inbox = summary["activeCases"]["openInbox"].as_i64().unwrap_or(0);
        let j_cnt = summary["administration"]["journalCount"].as_i64().unwrap_or(0);
        let e_cnt = summary["administration"]["evaluationCount"].as_i64().unwrap_or(0);
        let _ = writeln!(
            out,
            "\nRingkasan Umum: {st_active} siswa aktif ({st_risk} tanda risiko), {rpl_done}/{rpl_total} RPL terlaksana, {j_cnt} entri Jurnal BK, {e_cnt} Evaluasi BK, {open_inbox} antrean kotak masalah aktif."
        );
    }

    if out.chars().count() > 3000 {
        return truncate_chars(&out, 3000);
    }
    out
}

pub(crate) fn build_grounded_system_prompt(
    conn: &Connection,
    latest_user_msg: &str,
    today_ymd: &str,
) -> String {
    let context_block = build_grounded_context_block(conn, latest_user_msg, today_ymd);
    format!(
        "Anda adalah Asisten AI Lokal SI Guru BK.\n\
ATURAN WAJIB:\n\
1. Jawab HANYA berdasarkan blok [DATA AKTUAL SI GURU BK] di bawah. Jangan pernah mengarang nama siswa, tanggal, angka, atau agenda di luar data tersebut.\n\
2. DILARANG KERAS meminta ID internal database kepada pengguna (seperti \"ID RPL\", \"ID siswa\", atau \"ID agenda\").\n\
3. Jawab singkat dalam Bahasa Indonesia, langsung ke inti, gunakan poin (`- `) bila merinci daftar, dan nyatakan dengan jujur jika data yang dicari kosong.\n\
4. Patuhi asas kerahasiaan BK: untuk ringkasan tingkat sekolah atau pembagian tim, sampaikan hanya data agregat dan administratif—jangan pernah membocorkan isi catatan sesi konseling atau keluhan pribadi konseli.\n\
5. Jika pengguna meminta membuat atau mengusulkan jadwal/agenda baru, gunakan tool `create_calendar_event` sebagai draf usulan (jangan katakan sudah tersimpan karena tetap menunggu konfirmasi pengguna).\n\n\
{context_block}"
    )
}

pub(crate) fn trim_chat_history(
    messages: &[AiChatMessageInput],
    max_messages: usize,
) -> Result<Vec<AiChatMessageInput>, String> {
    if messages.is_empty() {
        return Err("Riwayat pesan chat tidak boleh kosong.".to_string());
    }
    if messages.len() > MAX_CHAT_MESSAGES {
        return Err("Jumlah pesan chat melebihi batas maksimum.".to_string());
    }

    let mut non_system = Vec::new();
    for msg in messages {
        let role = msg.role.trim().to_ascii_lowercase();
        if role != "system" && role != "user" && role != "assistant" {
            return Err(format!("Peran pesan chat tidak valid: '{role}'."));
        }
        if role != "system" {
            non_system.push(AiChatMessageInput {
                role,
                content: msg.content.clone(),
            });
        }
    }

    if non_system.len() > max_messages {
        let start = non_system.len() - max_messages;
        Ok(non_system.split_off(start))
    } else {
        Ok(non_system)
    }
}

pub(crate) fn is_schedule_proposal_intent(prompt: &str) -> bool {
    let lower = prompt.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    let has_create_verb = contains_any_keyword(
        &lower,
        &[
            "usulkan",
            "buatkan",
            "bikinkan",
            "tambahkan",
            "jadwalkan",
            "agendakan",
        ],
    ) || has_word(&lower, "usul")
        || has_word(&lower, "buat")
        || has_word(&lower, "bikin")
        || has_word(&lower, "tambah")
        || has_word(&lower, "catat")
        || has_word(&lower, "atur");

    let has_target = contains_any_keyword(
        &lower,
        &[
            "jadwal",
            "agenda",
            "konseling",
            "kunjungan",
            "pertemuan",
            "rapat",
            "sesi",
            "layanan",
            "acara",
        ],
    );

    has_create_verb && has_target
}

fn month_num_from_id(token: &str) -> Option<u32> {
    match token.trim_matches(|c: char| !c.is_alphanumeric()).to_ascii_lowercase().as_str() {
        "januari" | "jan" => Some(1),
        "februari" | "feb" => Some(2),
        "maret" | "mar" => Some(3),
        "april" | "apr" => Some(4),
        "mei" => Some(5),
        "juni" | "jun" => Some(6),
        "juli" | "jul" => Some(7),
        "agustus" | "agu" | "ags" => Some(8),
        "september" | "sep" | "sept" => Some(9),
        "oktober" | "okt" => Some(10),
        "november" | "nov" => Some(11),
        "desember" | "des" => Some(12),
        _ => None,
    }
}

fn extract_date_from_prompt(prompt: &str, today_ymd: &str) -> String {
    let lower = prompt.to_ascii_lowercase();
    let bytes = lower.as_bytes();

    // 1. Tanggal eksplisit YYYY-MM-DD
    if bytes.len() >= 10 {
        for i in 0..=bytes.len() - 10 {
            let seg = &lower[i..i + 10];
            let sb = seg.as_bytes();
            if sb[4] == b'-'
                && sb[7] == b'-'
                && sb[0..4].iter().all(u8::is_ascii_digit)
                && sb[5..7].iter().all(u8::is_ascii_digit)
                && sb[8..10].iter().all(u8::is_ascii_digit)
                && let Ok(valid) = validate_iso_date(seg, "tanggal")
            {
                return valid;
            }
        }
        // 2. Tanggal eksplisit DD-MM-YYYY atau DD/MM/YYYY
        for i in 0..=bytes.len() - 10 {
            let seg = &lower[i..i + 10];
            let sb = seg.as_bytes();
            let sep = sb[2];
            if (sep == b'-' || sep == b'/')
                && sb[5] == sep
                && sb[0..2].iter().all(u8::is_ascii_digit)
                && sb[3..5].iter().all(u8::is_ascii_digit)
                && sb[6..10].iter().all(u8::is_ascii_digit)
            {
                let iso = format!("{}-{}-{}", &seg[6..10], &seg[3..5], &seg[0..2]);
                if let Ok(valid) = validate_iso_date(&iso, "tanggal") {
                    return valid;
                }
            }
        }
    }

    // 3. Tanggal berbahasa Indonesia: "5 Desember 2026" atau "5 Des"
    let tokens: Vec<&str> = lower.split_whitespace().collect();
    let current_year = parse_ymd(today_ymd).map(|(y, _, _)| y).unwrap_or(2026);
    for w in tokens.windows(2) {
        let day_clean = w[0].trim_matches(|c: char| !c.is_ascii_digit());
        if let Ok(day) = day_clean.parse::<u32>()
            && (1..=31).contains(&day)
            && let Some(month) = month_num_from_id(w[1])
        {
            let idx = (w.as_ptr() as usize - tokens.as_ptr() as usize) / std::mem::size_of::<&str>();
            let year = tokens
                .get(idx + 2)
                .and_then(|y| y.trim_matches(|c: char| !c.is_ascii_digit()).parse::<i32>().ok())
                .filter(|y| (1900..=2100).contains(y))
                .unwrap_or(current_year);
            let iso = format!("{year:04}-{month:02}-{day:02}");
            if let Ok(valid) = validate_iso_date(&iso, "tanggal") {
                return valid;
            }
        }
    }

    // 4. Tanggal relatif
    if lower.contains("hari ini") {
        return today_ymd.to_string();
    }
    if has_word(&lower, "besok") || has_word(&lower, "esok") {
        return add_days_ymd(today_ymd, 1).unwrap_or_else(|| today_ymd.to_string());
    }
    if has_word(&lower, "lusa") {
        return add_days_ymd(today_ymd, 2).unwrap_or_else(|| today_ymd.to_string());
    }

    today_ymd.to_string()
}

fn adjust_hour_for_period(hour: u32, period: Option<&str>) -> u32 {
    match period {
        Some("pagi") => {
            if hour == 12 { 0 } else { hour }
        }
        Some("siang") => {
            if (1..=10).contains(&hour) {
                hour + 12
            } else {
                hour
            }
        }
        Some("sore") => {
            if (1..=11).contains(&hour) {
                hour + 12
            } else {
                hour
            }
        }
        Some("malam") => {
            if hour == 12 {
                0
            } else if (1..=11).contains(&hour) {
                hour + 12
            } else {
                hour
            }
        }
        _ => hour,
    }
}

fn parse_time_token(token: &str) -> Option<(u32, u32)> {
    let clean = token.trim_matches(|c: char| !c.is_ascii_digit() && c != ':' && c != '.');
    if clean.is_empty() {
        return None;
    }
    if let Some((hh_s, mm_s)) = clean.split_once([':', '.']) {
        if hh_s.is_empty() || hh_s.len() > 2 || mm_s.len() != 2 {
            return None;
        }
        let hh: u32 = hh_s.parse().ok()?;
        let mm: u32 = mm_s.parse().ok()?;
        if hh <= 23 && mm <= 59 {
            return Some((hh, mm));
        }
        return None;
    }
    if clean.len() <= 2
        && let Ok(hh) = clean.parse::<u32>()
        && hh <= 23
    {
        return Some((hh, 0));
    }
    None
}

fn period_word(tok: &str) -> Option<&'static str> {
    match tok.trim_matches(|c: char| !c.is_alphanumeric()).to_ascii_lowercase().as_str() {
        "pagi" => Some("pagi"),
        "siang" => Some("siang"),
        "sore" => Some("sore"),
        "malam" => Some("malam"),
        _ => None,
    }
}

fn extract_time_from_prompt(prompt: &str) -> Option<(u32, u32)> {
    let words: Vec<&str> = prompt.split_whitespace().collect();
    for (idx, word) in words.iter().enumerate() {
        let w_clean = word
            .trim_matches(|c: char| !c.is_alphanumeric())
            .to_ascii_lowercase();
        if matches!(w_clean.as_str(), "pukul" | "jam" | "pkl")
            && let Some(next_tok) = words.get(idx + 1)
            && let Some((hh, mm)) = parse_time_token(next_tok)
        {
            let period = words.get(idx + 2).and_then(|p| period_word(p));
            let adj_h = adjust_hour_for_period(hh, period);
            if adj_h <= 23 {
                return Some((adj_h, mm));
            }
        }
    }

    // Fallback: format eksplisit HH:MM di mana saja dalam kalimat
    for (idx, word) in words.iter().enumerate() {
        let clean = word.trim_matches(|c: char| !c.is_ascii_digit() && c != ':');
        if clean.contains(':')
            && let Some((hh, mm)) = parse_time_token(clean)
        {
            let period = words.get(idx + 1).and_then(|p| period_word(p));
            let adj_h = adjust_hour_for_period(hh, period);
            if adj_h <= 23 {
                return Some((adj_h, mm));
            }
        }
    }

    None
}

fn extract_location_from_prompt(prompt: &str) -> Option<String> {
    let words: Vec<&str> = prompt.split_whitespace().collect();
    let stop_words = [
        "besok", "esok", "hari", "lusa", "tanggal", "tgl", "jam", "pukul", "pkl", "pada", "untuk",
        "bersama", "dengan",
    ];
    for (idx, word) in words.iter().enumerate() {
        if word.eq_ignore_ascii_case("di") && idx + 1 < words.len() {
            let mut loc_parts = Vec::new();
            for next in &words[idx + 1..] {
                let trimmed_punct = next.trim_end_matches([',', '.', ';', '!', '?']);
                let lower = trimmed_punct.to_ascii_lowercase();
                if stop_words.contains(&lower.as_str()) {
                    break;
                }
                if !trimmed_punct.is_empty() {
                    loc_parts.push(trimmed_punct);
                }
                if next.ends_with([',', '.', ';', '!', '?']) {
                    break;
                }
            }
            let loc = loc_parts.join(" ").trim().to_string();
            if !loc.is_empty() {
                return Some(truncate_chars(&loc, 80));
            }
        }
    }
    None
}

fn add_minutes_hhmm(hh: u32, mm: u32, add_mins: u32) -> (u32, u32) {
    let total = (hh * 60 + mm + add_mins).min(23 * 60 + 59);
    (total / 60, total % 60)
}

pub(crate) fn parse_schedule_proposal_fallback(
    conn: &Connection,
    prompt: &str,
    today_ymd: &str,
) -> Option<AiProposedAction> {
    if !is_schedule_proposal_intent(prompt) {
        return None;
    }
    let lower = prompt.to_ascii_lowercase();
    let target_date = extract_date_from_prompt(prompt, today_ymd);
    let time_opt = extract_time_from_prompt(prompt);
    let location = extract_location_from_prompt(prompt);

    let (start_at, end_at, all_day) = match time_opt {
        Some((hh, mm)) => {
            let (eh, em) = add_minutes_hhmm(hh, mm, 45);
            (
                format!("{target_date}T{hh:02}:{mm:02}:00"),
                Some(format!("{target_date}T{eh:02}:{em:02}:00")),
                Some(false),
            )
        }
        None => (target_date, None, Some(true)),
    };

    let matched_student = find_matching_students(conn, &lower)
        .into_iter()
        .filter(|s| s.match_score >= 15)
        .max_by_key(|s| s.match_score);

    let category = if contains_any_keyword(
        &lower,
        &["konseling", "tindak lanjut", "kunjungan", "home visit", "mediasi", "layanan"],
    ) {
        "layanan"
    } else if contains_any_keyword(&lower, &["rpl"]) {
        "rpl"
    } else if contains_any_keyword(&lower, &["asesmen", "akpd", "sosiometri"]) {
        "asesmen"
    } else {
        "umum"
    };

    let base_activity = if lower.contains("kunjungan rumah") || lower.contains("home visit") {
        "Kunjungan Rumah"
    } else if lower.contains("tindak lanjut") && lower.contains("konseling") {
        "Konseling Tindak Lanjut"
    } else if lower.contains("konseling") {
        "Konseling"
    } else if lower.contains("mediasi") {
        "Mediasi"
    } else if lower.contains("rapat") {
        "Rapat BK"
    } else {
        "Agenda BK"
    };

    let (title, description) = match matched_student {
        Some(st) => (
            format!("{base_activity}: {}", st.full_name),
            Some(format!("Siswa: {} ({})", st.full_name, st.class_name)),
        ),
        None => (base_activity.to_string(), None),
    };

    let payload = CreateCalendarEventPayload {
        title,
        description,
        category: Some(category.to_string()),
        start_at,
        end_at,
        all_day,
        location,
        status: Some("terjadwal".to_string()),
    };
    let validated = validate_create_calendar_payload(&payload).ok()?;
    let summary = format!("Tambah agenda '{}' ({})", validated.title, validated.start_at);
    Some(AiProposedAction {
        action_id: next_action_id(),
        summary,
        detail: AiActionDetail::CreateCalendarEvent(payload),
    })
}

fn reply_leaks_internal_id_request(reply: &str) -> bool {
    let lower = reply.to_ascii_lowercase();
    contains_any_keyword(&lower, &["id rpl", "id siswa", "id agenda", "id dokumen"])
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

    let trimmed_history = trim_chat_history(&request.messages, MAX_LLM_HISTORY_MESSAGES)?;
    let latest_user_msg = trimmed_history
        .iter()
        .rev()
        .find(|m| m.role == "user")
        .map(|m| m.content.clone())
        .unwrap_or_default();

    let (system_prompt, today_ymd) = {
        let guard = db_state.lock_conn()?;
        let conn = guard.as_ref().ok_or_else(|| {
            "Database masih terkunci. Masukkan PIN untuk menggunakan asisten AI lokal."
                .to_string()
        })?;
        let today = local_today_ymd(conn);
        let prompt = build_grounded_system_prompt(conn, &latest_user_msg, &today);
        (prompt, today)
    };

    let mut conversation = Vec::with_capacity(trimmed_history.len() + 1);
    conversation.push(json!({
        "role": "system",
        "content": system_prompt,
    }));
    for msg in trimmed_history {
        conversation.push(json!({
            "role": msg.role,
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
            "top_p": 0.85,
            "repeat_penalty": 1.15,
            "presence_penalty": 0.2,
            "max_tokens": 512,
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
            // Fallback deterministik jika model 1.5B gagal memancarkan tool_calls pada permintaan jadwal/agenda.
            if proposed_actions.is_empty() && is_schedule_proposal_intent(&latest_user_msg) {
                let guard = db_state.lock_conn()?;
                if let Some(conn) = guard.as_ref()
                    && let Some(fallback_action) =
                        parse_schedule_proposal_fallback(conn, &latest_user_msg, &today_ymd)
                {
                    proposed_actions.push(fallback_action);
                }
            }

            let final_reply = if !proposed_actions.is_empty()
                && (text_reply.trim().is_empty() || reply_leaks_internal_id_request(&text_reply))
            {
                let list = proposed_actions
                    .iter()
                    .map(|a| format!("- {}", a.summary))
                    .collect::<Vec<_>>()
                    .join("\n");
                format!(
                    "Saya telah menyiapkan draf usulan agenda berikut (menunggu konfirmasi Anda):\n{list}"
                )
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

    #[test]
    fn intent_router_and_context_builder_inject_date_agendas_student_and_rpl() {
        let (_dir, db_state) = setup_unlocked_db("ctx_grounding");
        {
            let guard = db_state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO students (nisn, full_name, class_name, status, risk_flag, intervention_status)
                 VALUES ('0081112233', 'Alina Syifa Pramesti', 'XI-A', 'Aktif', 1, 'in_progress');",
                [],
            )
            .unwrap();
            let sid = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO counseling_records (student_id, session_date, service_type, summary, follow_up_plan)
                 VALUES ($1, '2026-12-01', 'Konseling Individu', 'Kesulitan manajemen waktu belajar', 'Pantau jadwal harian');",
                [sid],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO bk_case_documents (doc_type, document_number, student_id, event_date, payload_json, summary)
                 VALUES
                 ('home_visit', '001/BK-HV/XII/2026', $1, '2026-12-02', '{\"familyEnvironmentFindings\":\"RAHASIA_KONDISI_KELUARGA\"}', 'Home Visit'),
                 ('case_conference', '001/BK-KK/XII/2026', $1, '2026-12-02', '{\"problemDescription\":\"RAHASIA_KONFERENSI_KASUS\"}', 'Konferensi Kasus'),
                 ('informed_consent', '001/BK-IC/XII/2026', $1, '2026-12-02', '{\"consentStatus\":\"Setuju\"}', 'Informed Consent'),
                 ('referral', '001/BK-ATK/XII/2026', $1, '2026-12-03', '{\"targetAgency\":\"Psikolog Klinis\"}', 'Referral');",
                [sid],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO calendar_events (title, category, start_at, end_at, all_day, location, status)
                 VALUES ('Rapat Koordinasi Wali Kelas', 'umum', '2026-12-04T09:00:00', '2026-12-04T10:00:00', 0, 'Ruang BK', 'terjadwal');",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO rpl_documents (
                    academic_year, semester, target_class, service_component, service_domain,
                    topic, skkpd_goal, method, media, status, tanggal_rencana
                 ) VALUES ('2026/2027', 'Ganjil', 'XI-A', 'Layanan Dasar', 'Belajar', 'Strategi Belajar Efektif', 'Kematangan Intelektual', 'Diskusi', 'Slide', 'terjadwal', '2026-12-05');",
                [],
            )
            .unwrap();
        }

        let guard = db_state.lock_conn().unwrap();
        let conn = guard.as_ref().unwrap();
        let today = "2026-12-03";

        let prompt_agenda = build_grounded_system_prompt(
            conn,
            "Cek jadwal minggu ini yang belum terlaksana",
            today,
        );
        assert!(prompt_agenda.contains("[DATA AKTUAL SI GURU BK]"));
        assert!(prompt_agenda.contains("Kamis, 3 Desember 2026 (2026-12-03)"));
        assert!(prompt_agenda.contains("2026-11-30 s.d. 2026-12-06"));
        assert!(prompt_agenda.contains("Rapat Koordinasi Wali Kelas"));
        assert!(prompt_agenda.contains("Strategi Belajar Efektif"));
        assert!(prompt_agenda.contains("DILARANG KERAS meminta ID internal"));

        let prompt_student = build_grounded_system_prompt(conn, "Bagaimana kondisi Alina?", today);
        assert!(prompt_student.contains("Alina Syifa Pramesti"));
        assert!(prompt_student.contains("XI-A"));
        assert!(prompt_student.contains("0081112233"));
        assert!(prompt_student.contains("Prioritas Early Warning"));
        assert!(prompt_student.contains("Home Visit 1x"));
        assert!(prompt_student.contains("Konferensi Kasus 1x"));
        assert!(prompt_student.contains("Informed Consent 1x (Setuju)"));
        assert!(prompt_student.contains("Referral 1x"));
        assert!(!prompt_student.contains("RAHASIA_KONDISI_KELUARGA"));
        assert!(!prompt_student.contains("RAHASIA_KONFERENSI_KASUS"));

        let prompt_rpl = build_grounded_system_prompt(conn, "Ringkas progres RPL saat ini", today);
        assert!(prompt_rpl.contains("Total 1 dokumen"));
        assert!(prompt_rpl.contains("Terjadwal: 1"));
        assert!(prompt_rpl.contains("Strategi Belajar Efektif"));

        conn.execute(
            "INSERT INTO bk_journals (tanggal, bidang_layanan, komponen_layanan, jenis_kegiatan, sasaran, jumlah_peserta, hasil_tindak_lanjut)
             VALUES ('2026-12-03', 'Belajar', 'Layanan Dasar', 'Bimbingan Klasikal: Strategi Belajar', 'XI-A', 30, 'Siswa aktif');",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bk_evaluations (judul_program, periode, tanggal_evaluasi, bidang_layanan, komponen_layanan, sasaran, proses_persentase, hasil_ketuntasan_pct, hasil_kategori, rekomendasi_tindak_lanjut)
             VALUES ('Evaluasi Strategi Belajar', '2026-12', '2026-12-03', 'Belajar', 'Layanan Dasar', 'XI-A', 95.0, 88.0, 'Sangat Baik', 'Lanjut pendampingan');",
            [],
        )
        .unwrap();

        let prompt_journal = build_grounded_system_prompt(conn, "Ringkas jurnal kegiatan BK", today);
        assert!(prompt_journal.contains("Jurnal BK (Total: 1 kegiatan, 30 peserta terlayani)"));
        assert!(prompt_journal.contains("Bimbingan Klasikal: Strategi Belajar"));

        let prompt_eval = build_grounded_system_prompt(conn, "Bagaimana evaluasi pelaksanaan BK?", today);
        assert!(prompt_eval.contains("Evaluasi Pelaksanaan BK (Total: 1 laporan"));
        assert!(prompt_eval.contains("Evaluasi Strategi Belajar"));
        assert!(prompt_eval.contains("Sangat Baik"));

        // Tahap 4: Konteks Sosiometri (Isolate) & Tracer Study Lulusan (tanpa bocor pilihan negatif)
        conn.execute(
            "INSERT INTO students (id, nisn, full_name, gender, class_name, cohort_year, status, graduation_year)
             VALUES (2, '0081112234', 'Bima Putra', 'L', 'XI-A', '2025', 'Aktif', NULL),
                    (3, '0071112235', 'Citra Alumni', 'P', 'XII-A', '2023', 'Alumni', '2026');",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO sociometry_sessions (id, academic_year, class_name, title, criterion, criteria_question, max_choices, session_date, choices_json)
             VALUES (1, '2026/2027', 'XI-A', 'Sosiometri Belajar', 'Teman Belajar', 'Teman Belajar', 2, '2026-12-01', '[]');",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO sociometry_choices (session_id, chooser_student_id, chosen_student_id, choice_rank, choice_type)
             VALUES (1, 1, 2, 1, 'positive');",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO alumni_tracer (student_id, status, institution_name, major_or_role, city, relevance)
             VALUES ('3', 'kuliah', 'UNAIR', 'Psikologi', 'Surabaya', 'sesuai');",
            [],
        )
        .unwrap();

        let prompt_soc = build_grounded_system_prompt(conn, "Siapa siswa terisolir hasil sosiometri?", today);
        assert!(prompt_soc.contains("Ringkasan Sosiometri Kelas Terbaru"));
        assert!(prompt_soc.contains("Alina Syifa Pramesti"));
        assert!(prompt_soc.contains("Bima Putra"));

        let prompt_tracer = build_grounded_system_prompt(conn, "Bagaimana persentase tracer study alumni?", today);
        assert!(prompt_tracer.contains("Ringkasan Tracer Study Lulusan"));
        assert!(prompt_tracer.contains("Kuliah: 1 (100.0%)"));
    }

    #[test]
    fn schedule_fallback_parses_student_relative_date_time_and_location() {
        let (_dir, db_state) = setup_unlocked_db("sched_fallback");
        {
            let guard = db_state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO students (nisn, full_name, class_name, status)
                 VALUES ('0099887766', 'Alina Syifa Pramesti', 'XI-A', 'Aktif');",
                [],
            )
            .unwrap();
        }

        let guard = db_state.lock_conn().unwrap();
        let conn = guard.as_ref().unwrap();
        let today = "2026-12-03";

        let act1 = parse_schedule_proposal_fallback(
            conn,
            "Buatkan jadwal konseling untuk Alina Syifa Pramesti besok jam 9 pagi",
            today,
        )
        .expect("Harus menghasilkan draf agenda");
        match act1.detail {
            AiActionDetail::CreateCalendarEvent(p) => {
                assert!(p.title.contains("Alina Syifa Pramesti"));
                assert_eq!(p.start_at, "2026-12-04T09:00:00");
                assert_eq!(p.category.as_deref(), Some("layanan"));
                assert_eq!(p.all_day, Some(false));
                assert!(p.description.as_deref().unwrap_or("").contains("XI-A"));
            }
            other => panic!("Expected CreateCalendarEvent, got {other:?}"),
        }

        let act2 = parse_schedule_proposal_fallback(
            conn,
            "Usulkan agenda konseling tindak lanjut besok pukul 09:00 di Ruang BK",
            today,
        )
        .expect("Harus menghasilkan draf agenda dengan lokasi");
        match act2.detail {
            AiActionDetail::CreateCalendarEvent(p) => {
                assert_eq!(p.start_at, "2026-12-04T09:00:00");
                assert_eq!(p.location.as_deref(), Some("Ruang BK"));
                assert_eq!(p.category.as_deref(), Some("layanan"));
            }
            other => panic!("Expected CreateCalendarEvent, got {other:?}"),
        }

        let act3 = parse_schedule_proposal_fallback(
            conn,
            "Jadwalkan mediasi lusa jam 2 siang di Ruang Kepala Sekolah",
            today,
        )
        .expect("Harus mengonversi jam 2 siang menjadi 14:00");
        match act3.detail {
            AiActionDetail::CreateCalendarEvent(p) => {
                assert_eq!(p.start_at, "2026-12-05T14:00:00");
                assert_eq!(p.location.as_deref(), Some("Ruang Kepala Sekolah"));
            }
            other => panic!("Expected CreateCalendarEvent, got {other:?}"),
        }

        // Pertanyaan baca tidak boleh memicu draf usulan jadwal
        assert!(!is_schedule_proposal_intent(
            "Cek jadwal agenda BK minggu ini dan tampilkan yang belum terlaksana."
        ));
    }

    #[test]
    fn chat_history_trim_and_anti_loop_payload_limit_to_6_messages() {
        let mut msgs = Vec::new();
        for i in 1..=5 {
            msgs.push(AiChatMessageInput {
                role: "user".to_string(),
                content: format!("Pertanyaan {i}"),
            });
            msgs.push(AiChatMessageInput {
                role: "assistant".to_string(),
                content: format!("Jawaban {i}"),
            });
        }
        let trimmed = trim_chat_history(&msgs, MAX_LLM_HISTORY_MESSAGES).unwrap();
        assert_eq!(trimmed.len(), 6);
        assert_eq!(trimmed[0].content, "Pertanyaan 3");
        assert_eq!(trimmed[5].content, "Jawaban 5");

        let (_dir, db_state) = setup_unlocked_db("chat_trim_http");
        {
            let guard = db_state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO students (nisn, full_name, class_name, status)
                 VALUES ('0077665544', 'Alina Syifa Pramesti', 'XI-A', 'Aktif');",
                [],
            )
            .unwrap();
        }

        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let addr = server.server_addr().to_ip().unwrap();
        let base_url = format!("http://{}:{}", addr.ip(), addr.port());

        let handle = std::thread::spawn(move || {
            let mut req = server.recv().unwrap();
            let mut body_str = String::new();
            std::io::Read::read_to_string(req.as_reader(), &mut body_str).unwrap();
            let payload: JsonValue = serde_json::from_str(&body_str).unwrap();

            // 1 system prompt + maksimal 6 pesan riwayat = 7 pesan
            let sent_msgs = payload["messages"].as_array().unwrap();
            assert_eq!(sent_msgs.len(), 7);
            assert_eq!(sent_msgs[0]["role"], "system");
            assert_eq!(sent_msgs[1]["content"], "Jawaban 3");
            assert_eq!(
                sent_msgs[6]["content"],
                "Buatkan jadwal konseling untuk Alina Syifa Pramesti besok jam 9 pagi"
            );

            // Verifikasi parameter anti-looping
            assert_eq!(payload["temperature"], 0.2);
            assert_eq!(payload["top_p"], 0.85);
            assert_eq!(payload["repeat_penalty"], 1.15);
            assert_eq!(payload["presence_penalty"], 0.2);
            assert_eq!(payload["max_tokens"], 512);

            // Simulasi model 1.5B gagal memancarkan tool_calls dan malah meminta ID
            let resp = json!({
                "choices": [{
                    "message": {
                        "content": "Mohon sebutkan ID siswa terlebih dahulu."
                    }
                }]
            });
            let _ = req.respond(
                tiny_http::Response::from_string(resp.to_string()).with_header(
                    tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap(),
                ),
            );
        });

        let mut req_msgs = msgs;
        req_msgs.push(AiChatMessageInput {
            role: "user".to_string(),
            content: "Buatkan jadwal konseling untuk Alina Syifa Pramesti besok jam 9 pagi"
                .to_string(),
        });

        let proc_state = AiManagedProcessState::new();
        let res = tauri::async_runtime::block_on(run_ai_chat(
            &db_state,
            &proc_state,
            AiChatRequest {
                base_url,
                model: "Qwen2.5 1.5B (Ringan)".to_string(),
                messages: req_msgs,
            },
        ))
        .unwrap();
        handle.join().unwrap();

        assert_eq!(res.proposed_actions.len(), 1);
        assert!(!res.reply.to_ascii_lowercase().contains("id siswa"));
    }

    #[test]
    fn check_local_connection_cleans_windows_gguf_model_path_from_llama_server() {
        let (_dir, db_state) = setup_unlocked_db("clean_model_path");
        let srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let port = srv.server_addr().to_ip().unwrap().port();
        let proc_state = AiManagedProcessState::new();
        proc_state.set_test_session(port, "test-secret");

        let handle = std::thread::spawn(move || {
            let req = srv.recv().unwrap();
            let resp = json!({
                "data": [{
                    "id": r"C:\Users\Administrator\AppData\Roaming\com.sigurubk\ai-runtime\models\qwen2.5-1.5b-instruct-q4_k_m.gguf"
                }]
            });
            let _ = req.respond(tiny_http::Response::from_string(resp.to_string()));
        });

        let status = tauri::async_runtime::block_on(check_local_connection(
            &db_state,
            &proc_state,
            format!("http://127.0.0.1:{port}/v1"),
        ))
        .unwrap();
        handle.join().unwrap();

        assert_eq!(status.models, vec!["Qwen2.5 1.5B (Ringan)"]);
    }
}
