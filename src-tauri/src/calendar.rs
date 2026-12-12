use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, ToSocketAddrs as _};
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use reqwest::header::AUTHORIZATION;
use rightkit_db::rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use tauri::async_runtime::Mutex as AsyncMutex;
use url::{Host, Url};
use zeroize::{Zeroize as _, Zeroizing};

use crate::backup::{format_utc_iso, now_unix_secs};
use crate::db::DbState;
use crate::gdrive::{
    GOOGLE_REVOKE_ENDPOINT, GoogleOAuthConfig, StoredTokens, build_http_client, protect_bytes,
    read_google_oauth_config, read_response_text_capped, refresh_access_token,
    run_google_pkce_login, unprotect_bytes,
};
use crate::local_ai::ensure_db_unlocked;

const CALENDAR_OAUTH_SCOPE: &str =
    "https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/userinfo.email";
const GOOGLE_USERINFO_ENDPOINT: &str = "https://www.googleapis.com/oauth2/v2/userinfo";
const GOOGLE_CALENDAR_API_BASE: &str = "https://www.googleapis.com/calendar/v3/calendars";
const MAX_CREDENTIAL_JSON_BYTES: usize = 256 * 1024;
const MAX_ICAL_FEED_BYTES: usize = 5 * 1024 * 1024;
const MAX_GCAL_PAGES: usize = 50;
const DPAPI_VALUE_PREFIX: &str = "dpapi:";

pub struct CalendarState {
    op_lock: AsyncMutex<()>,
}

impl CalendarState {
    pub fn new() -> Self {
        Self {
            op_lock: AsyncMutex::new(()),
        }
    }
}

impl Default for CalendarState {
    fn default() -> Self {
        Self::new()
    }
}

const POP_COMPONENTS: [&str; 4] = [
    "Layanan Dasar",
    "Peminatan & Perencanaan Individual",
    "Layanan Responsif",
    "Dukungan Sistem",
];

const SERVICE_DOMAINS: [&str; 4] = ["Pribadi", "Sosial", "Belajar", "Karier"];

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RplTrackerFilter {
    pub academic_year: Option<String>,
    pub semester: Option<String>,
    pub target_class: Option<String>,
    pub service_domain: Option<String>,
    pub status: Option<String>,
    pub komponen_pop: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackerBucketStat {
    pub key: String,
    pub label: String,
    pub total: usize,
    pub terlaksana: usize,
    pub terjadwal: usize,
    pub draft: usize,
    pub tertunda: usize,
    pub percent: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RplTrackerStats {
    pub total: usize,
    pub terlaksana: usize,
    pub terjadwal: usize,
    pub draft: usize,
    pub tertunda: usize,
    pub completion_percent: f64,
    pub by_component: Vec<TrackerBucketStat>,
    pub by_domain: Vec<TrackerBucketStat>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRplTrackerInput {
    pub id: i64,
    pub status: String,
    pub tanggal_rencana: Option<String>,
    pub waktu_mulai: Option<String>,
    pub waktu_selesai: Option<String>,
    pub tanggal_realisasi: Option<String>,
    pub catatan_evaluasi: Option<String>,
    pub semester: Option<String>,
    pub komponen_pop: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RplTrackerRow {
    pub id: i64,
    pub academic_year: String,
    pub semester: String,
    pub target_class: String,
    pub service_component: String,
    pub komponen_pop: String,
    pub service_domain: String,
    pub topic: String,
    pub status: String,
    pub tanggal_rencana: Option<String>,
    pub waktu_mulai: Option<String>,
    pub waktu_selesai: Option<String>,
    pub tanggal_realisasi: Option<String>,
    pub catatan_evaluasi: Option<String>,
    pub google_event_id: Option<String>,
    pub last_synced_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarScheduleItem {
    pub uid_key: String,
    pub id: Option<i64>,
    pub title: String,
    pub description: String,
    pub category: String,
    pub source_table: String,
    pub source_id: Option<i64>,
    pub start_at: String,
    pub end_at: String,
    pub all_day: bool,
    pub location: String,
    pub status: String,
    pub google_event_id: Option<String>,
    pub sync_status: String,
    pub updated_at: String,
    pub is_external_google: bool,
    pub meta_badge: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertCalendarEventInput {
    pub id: Option<i64>,
    pub title: String,
    pub description: Option<String>,
    pub category: Option<String>,
    pub source_table: Option<String>,
    pub source_id: Option<i64>,
    pub start_at: String,
    pub end_at: Option<String>,
    pub all_day: Option<bool>,
    pub location: Option<String>,
    pub status: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarIntegrationStatus {
    pub mode: String,
    pub credential_source: String,
    pub credential_url: String,
    pub has_credential_json: bool,
    pub client_id: String,
    pub has_client_secret: bool,
    pub project_oauth_available: bool,
    pub calendar_id: String,
    pub ical_url: String,
    pub account_email: String,
    pub connected: bool,
    pub auto_sync_enabled: bool,
    pub last_sync_at: String,
    pub last_sync_error: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCalendarIntegrationInput {
    pub mode: String,
    pub credential_source: Option<String>,
    pub credential_url: Option<String>,
    pub credential_json: Option<String>,
    pub client_id: Option<String>,
    pub client_secret: Option<String>,
    pub clear_client_secret: Option<bool>,
    pub calendar_id: Option<String>,
    pub ical_url: Option<String>,
    pub auto_sync_enabled: Option<bool>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarSyncResult {
    pub pushed_count: usize,
    pub pulled_inserted: usize,
    pub pulled_updated: usize,
    pub error_count: usize,
    pub synced_at: String,
    pub message: String,
    pub status: CalendarIntegrationStatus,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedIcsEvent {
    pub uid: String,
    pub title: String,
    pub description: String,
    pub location: String,
    pub start_at: String,
    pub end_at: String,
    pub all_day: bool,
    pub status: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedGoogleCredential {
    pub client_id: String,
    pub client_secret: Option<String>,
}

fn opt_trimmed(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

pub fn normalize_rpl_status(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "draft" | "direncanakan" => Ok("draft"),
        "terjadwal" => Ok("terjadwal"),
        "terlaksana" => Ok("terlaksana"),
        "tertunda" | "perlu perbaikan" => Ok("tertunda"),
        other => Err(format!("Status RPL tidak dikenal: {other}")),
    }
}

fn legacy_eval_status_label(status: &str) -> &'static str {
    match status {
        "terlaksana" => "Terlaksana",
        "tertunda" => "Perlu Perbaikan",
        _ => "Direncanakan",
    }
}

pub fn normalize_pop_component(raw: &str) -> &'static str {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.contains("perencanaan") || lower.contains("peminatan") {
        "Peminatan & Perencanaan Individual"
    } else if lower.contains("responsif") {
        "Layanan Responsif"
    } else if lower.contains("dukungan") {
        "Dukungan Sistem"
    } else {
        "Layanan Dasar"
    }
}

fn legacy_service_component_for_pop(pop: &str) -> &'static str {
    match normalize_pop_component(pop) {
        "Peminatan & Perencanaan Individual" => "Perencanaan Individual",
        "Layanan Responsif" => "Layanan Responsif",
        "Dukungan Sistem" => "Dukungan Sistem",
        _ => "Layanan Dasar",
    }
}

fn normalize_calendar_category(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "rpl" => "rpl",
        "layanan" => "layanan",
        "asesmen" => "asesmen",
        _ => "umum",
    }
}

fn round_one_decimal(num: usize, den: usize) -> f64 {
    if den == 0 {
        return 0.0;
    }
    ((num as f64 / den as f64) * 1000.0).round() / 10.0
}

fn is_all_filter(val: &Option<String>) -> bool {
    match val {
        None => true,
        Some(s) => {
            let t = s.trim();
            t.is_empty() || t.eq_ignore_ascii_case("ALL")
        }
    }
}

pub fn get_rpl_tracker_stats_on_conn(
    conn: &Connection,
    filter: &RplTrackerFilter,
) -> Result<RplTrackerStats, String> {
    let mut stmt = conn
        .prepare(
            "SELECT academic_year, semester, target_class, service_component, komponen_pop, service_domain, status
             FROM rpl_documents;",
        )
        .map_err(|err| format!("Gagal membaca data Program & RPL: {err}"))?;
    let mut rows = stmt
        .query([])
        .map_err(|err| format!("Gagal mengambil statistik Program & RPL: {err}"))?;

    struct RawRplStatRow {
        pop: String,
        domain: String,
        status: String,
    }
    let mut matched = Vec::new();
    while let Some(row) = rows
        .next()
        .map_err(|err| format!("Gagal memindai statistik RPL: {err}"))?
    {
        let year: String = row.get(0).unwrap_or_default();
        let semester: String = row.get(1).unwrap_or_default();
        let target_class: String = row.get(2).unwrap_or_default();
        let svc_comp: String = row.get(3).unwrap_or_default();
        let pop_raw: String = row.get(4).unwrap_or_default();
        let domain: String = row.get(5).unwrap_or_default();
        let status_raw: String = row.get(6).unwrap_or_else(|_| "draft".to_string());

        let pop = normalize_pop_component(if pop_raw.trim().is_empty() {
            &svc_comp
        } else {
            &pop_raw
        })
        .to_string();
        let status = normalize_rpl_status(&status_raw)
            .unwrap_or("draft")
            .to_string();

        if !is_all_filter(&filter.academic_year)
            && !year.eq_ignore_ascii_case(filter.academic_year.as_deref().unwrap_or(""))
        {
            continue;
        }
        if !is_all_filter(&filter.semester)
            && !semester.eq_ignore_ascii_case(filter.semester.as_deref().unwrap_or(""))
        {
            continue;
        }
        if !is_all_filter(&filter.target_class)
            && target_class.trim() != filter.target_class.as_deref().unwrap_or("").trim()
        {
            continue;
        }
        if !is_all_filter(&filter.service_domain)
            && !domain.eq_ignore_ascii_case(filter.service_domain.as_deref().unwrap_or(""))
        {
            continue;
        }
        if !is_all_filter(&filter.komponen_pop)
            && pop != normalize_pop_component(filter.komponen_pop.as_deref().unwrap_or(""))
        {
            continue;
        }
        if !is_all_filter(&filter.status) {
            let wanted = normalize_rpl_status(filter.status.as_deref().unwrap_or("draft"))
                .unwrap_or("draft");
            if status != wanted {
                continue;
            }
        }
        matched.push(RawRplStatRow {
            pop,
            domain,
            status,
        });
    }

    let total = matched.len();
    let terlaksana = matched.iter().filter(|r| r.status == "terlaksana").count();
    let terjadwal = matched.iter().filter(|r| r.status == "terjadwal").count();
    let draft = matched.iter().filter(|r| r.status == "draft").count();
    let tertunda = matched.iter().filter(|r| r.status == "tertunda").count();

    let by_component = POP_COMPONENTS
        .iter()
        .map(|comp| {
            let subset: Vec<&RawRplStatRow> = matched.iter().filter(|r| r.pop == *comp).collect();
            let sub_total = subset.len();
            let sub_done = subset.iter().filter(|r| r.status == "terlaksana").count();
            TrackerBucketStat {
                key: (*comp).to_string(),
                label: (*comp).to_string(),
                total: sub_total,
                terlaksana: sub_done,
                terjadwal: subset.iter().filter(|r| r.status == "terjadwal").count(),
                draft: subset.iter().filter(|r| r.status == "draft").count(),
                tertunda: subset.iter().filter(|r| r.status == "tertunda").count(),
                percent: round_one_decimal(sub_done, sub_total),
            }
        })
        .collect();

    let by_domain = SERVICE_DOMAINS
        .iter()
        .map(|dom| {
            let subset: Vec<&RawRplStatRow> = matched
                .iter()
                .filter(|r| r.domain.eq_ignore_ascii_case(dom))
                .collect();
            let sub_total = subset.len();
            let sub_done = subset.iter().filter(|r| r.status == "terlaksana").count();
            TrackerBucketStat {
                key: (*dom).to_string(),
                label: (*dom).to_string(),
                total: sub_total,
                terlaksana: sub_done,
                terjadwal: subset.iter().filter(|r| r.status == "terjadwal").count(),
                draft: subset.iter().filter(|r| r.status == "draft").count(),
                tertunda: subset.iter().filter(|r| r.status == "tertunda").count(),
                percent: round_one_decimal(sub_done, sub_total),
            }
        })
        .collect();

    Ok(RplTrackerStats {
        total,
        terlaksana,
        terjadwal,
        draft,
        tertunda,
        completion_percent: round_one_decimal(terlaksana, total),
        by_component,
        by_domain,
    })
}

pub fn update_rpl_tracker_on_conn(
    conn: &Connection,
    input: UpdateRplTrackerInput,
) -> Result<RplTrackerRow, String> {
    let status = normalize_rpl_status(&input.status)?;
    let existing: (String, String, String, String, Option<String>) = conn
        .query_row(
            "SELECT semester, service_component, komponen_pop, evaluation_json, tanggal_realisasi
             FROM rpl_documents WHERE id = $1;",
            [input.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .map_err(|_| format!("Dokumen RPL #{} tidak ditemukan.", input.id))?;

    let next_semester = opt_trimmed(input.semester).unwrap_or(existing.0);
    let next_pop = input
        .komponen_pop
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(normalize_pop_component)
        .unwrap_or_else(|| {
            normalize_pop_component(if existing.2.trim().is_empty() {
                &existing.1
            } else {
                &existing.2
            })
        })
        .to_string();
    let next_svc_comp = legacy_service_component_for_pop(&next_pop);

    let plan_date = opt_trimmed(input.tanggal_rencana);
    let start_time = opt_trimmed(input.waktu_mulai);
    let end_time = opt_trimmed(input.waktu_selesai);
    let mut realized_date = opt_trimmed(input.tanggal_realisasi).or(existing.4);
    if status == "terlaksana" && realized_date.is_none() {
        let iso = format_utc_iso(now_unix_secs());
        realized_date = Some(iso[..10].to_string());
    }
    let notes = opt_trimmed(input.catatan_evaluasi);

    let mut eval_val = serde_json::from_str::<JsonValue>(&existing.3)
        .unwrap_or_else(|_| serde_json::json!({ "proses": "", "hasil": "" }));
    if let Some(obj) = eval_val.as_object_mut() {
        obj.insert(
            "status".to_string(),
            JsonValue::String(legacy_eval_status_label(status).to_string()),
        );
        if let Some(ref note_text) = notes {
            obj.insert(
                "revisionNote".to_string(),
                JsonValue::String(note_text.clone()),
            );
        }
    }
    let next_eval_json = serde_json::to_string(&eval_val).unwrap_or(existing.3);

    let should_clear_remote =
        plan_date.as_deref().is_none_or(|d| d.is_empty()) || status == "draft";
    let clear_google_event_immediately = should_clear_remote && !integration_oauth_active(conn);

    let status_pelaksanaan = if status == "terlaksana" {
        "Terlaksana"
    } else {
        "Rencana"
    };

    // Kosongkan last_synced_at agar perubahan jadwal/pembatalan lokal ikut terdorong saat sinkronisasi Google Calendar berikutnya.
    // Jika integrasi Google Calendar sedang tidak aktif, langsung bersihkan google_event_id lokal.
    conn.execute(
        "UPDATE rpl_documents
         SET semester = $1,
             service_component = $2,
             komponen_pop = $3,
             status = $4,
             status_pelaksanaan = $5,
             tanggal_rencana = $6,
             waktu_mulai = $7,
             waktu_selesai = $8,
             tanggal_realisasi = $9,
             tanggal_pelaksanaan = COALESCE($9, tanggal_pelaksanaan),
             catatan_evaluasi = COALESCE($10, catatan_evaluasi),
             evaluation_json = $11,
             google_event_id = CASE WHEN $12 <> 0 THEN NULL ELSE google_event_id END,
             last_synced_at = ''
         WHERE id = $13;",
        params![
            next_semester,
            next_svc_comp,
            next_pop,
            status,
            status_pelaksanaan,
            plan_date,
            start_time,
            end_time,
            realized_date,
            notes,
            next_eval_json,
            i64::from(clear_google_event_immediately),
            input.id
        ],
    )
    .map_err(|err| format!("Gagal memperbarui progres RPL: {err}"))?;

    if status == "terlaksana" {
        crate::bk_admin::sync_rpl_to_journal_if_realized_on_conn(conn, input.id)?;
    }

    conn.query_row(
        "SELECT id, academic_year, semester, target_class, service_component, komponen_pop,
                service_domain, topic, status, tanggal_rencana, waktu_mulai, waktu_selesai,
                tanggal_realisasi, catatan_evaluasi, google_event_id, last_synced_at
         FROM rpl_documents WHERE id = $1;",
        [input.id],
        |r| {
            Ok(RplTrackerRow {
                id: r.get(0)?,
                academic_year: r.get(1)?,
                semester: r.get(2)?,
                target_class: r.get(3)?,
                service_component: r.get(4)?,
                komponen_pop: r.get(5)?,
                service_domain: r.get(6)?,
                topic: r.get(7)?,
                status: r.get(8)?,
                tanggal_rencana: r.get(9)?,
                waktu_mulai: r.get(10)?,
                waktu_selesai: r.get(11)?,
                tanggal_realisasi: r.get(12)?,
                catatan_evaluasi: r.get(13)?,
                google_event_id: r.get(14)?,
                last_synced_at: r.get(15)?,
            })
        },
    )
    .map_err(|err| format!("Gagal membaca ulang data RPL: {err}"))
}

fn normalize_hhmm(raw: Option<&str>) -> Option<String> {
    let clean = raw?.trim();
    if clean.len() < 4 {
        return None;
    }
    let candidate = clean.replace('.', ":");
    let parts: Vec<&str> = candidate.split(':').collect();
    if parts.len() < 2 {
        return None;
    }
    let hh = parts[0].trim().parse::<u32>().ok()?;
    let mm = parts[1].trim().chars().take(2).collect::<String>().parse::<u32>().ok()?;
    if hh > 23 || mm > 59 {
        return None;
    }
    Some(format!("{hh:02}:{mm:02}"))
}

fn build_rpl_time_bounds(
    date_raw: &str,
    start_time: Option<&str>,
    end_time: Option<&str>,
) -> (String, String, bool) {
    let date_part = date_raw.trim().chars().take(10).collect::<String>();
    if let Some(st) = normalize_hhmm(start_time) {
        let start_at = format!("{date_part}T{st}:00");
        let end_hhmm = normalize_hhmm(end_time).unwrap_or_else(|| {
            let hh = st[0..2].parse::<u32>().unwrap_or(8);
            let mm = st[3..5].parse::<u32>().unwrap_or(0);
            let total = (hh * 60 + mm + 45).min(23 * 60 + 59);
            format!("{:02}:{:02}", total / 60, total % 60)
        });
        let end_at = format!("{date_part}T{end_hhmm}:00");
        (start_at, end_at, false)
    } else if date_raw.trim().len() > 10 && date_raw.contains('T') {
        let end_val = if let Some(et) = normalize_hhmm(end_time) {
            format!("{date_part}T{et}:00")
        } else {
            date_raw.trim().to_string()
        };
        (date_raw.trim().to_string(), end_val, false)
    } else {
        (date_part.clone(), date_part, true)
    }
}

fn integration_oauth_active(conn: &Connection) -> bool {
    conn.query_row(
        "SELECT mode = 'oauth_credential' AND connected = 1 FROM calendar_integrations WHERE id = 1;",
        [],
        |r| r.get::<_, bool>(0),
    )
    .unwrap_or(false)
}

pub fn list_unified_calendar_events_on_conn(
    conn: &Connection,
    start_date: Option<&str>,
    end_date: Option<&str>,
) -> Result<Vec<CalendarScheduleItem>, String> {
    let oauth_active = integration_oauth_active(conn);
    let today = format_utc_iso(now_unix_secs())[..10].to_string();
    let mut items: Vec<CalendarScheduleItem> = Vec::new();

    // 1. Agenda Umum BK, Asesmen Terjadwal, dan agenda impor Google Calendar / .ics
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, title, description, category, source_table, source_id, start_at, end_at,
                        all_day, location, status, google_event_id, sync_status, updated_at
                 FROM calendar_events
                 WHERE status <> 'deleted';",
            )
            .map_err(|err| format!("Gagal membaca tabel calendar_events: {err}"))?;
        let mut rows = stmt
            .query([])
            .map_err(|err| format!("Gagal mengambil agenda kalender: {err}"))?;
        while let Some(r) = rows
            .next()
            .map_err(|err| format!("Gagal memindai agenda kalender: {err}"))?
        {
            let id: i64 = r.get(0).map_err(|e| e.to_string())?;
            let source_table: String = r.get(4).unwrap_or_default();
            let start_at: String = r.get(6).unwrap_or_default();
            let end_at_raw: String = r.get(7).unwrap_or_default();
            let all_day = r.get::<_, i64>(8).unwrap_or(0) != 0;
            let is_external_google =
                source_table == "google_calendar" || source_table == "google_ical";
            let category = normalize_calendar_category(&r.get::<_, String>(3).unwrap_or_default());
            items.push(CalendarScheduleItem {
                uid_key: format!("event:{id}"),
                id: Some(id),
                title: r.get(1).unwrap_or_default(),
                description: r.get(2).unwrap_or_default(),
                category: category.to_string(),
                source_table: if source_table.trim().is_empty() {
                    "calendar_events".to_string()
                } else {
                    source_table
                },
                source_id: r.get(5).ok().flatten(),
                end_at: if end_at_raw.trim().is_empty() {
                    start_at.clone()
                } else {
                    end_at_raw
                },
                start_at,
                all_day,
                location: r.get(9).unwrap_or_default(),
                status: r.get(10).unwrap_or_else(|_| "terjadwal".to_string()),
                google_event_id: r.get(11).ok().flatten(),
                sync_status: r.get(12).unwrap_or_else(|_| "local_only".to_string()),
                updated_at: r.get(13).unwrap_or_default(),
                is_external_google,
                meta_badge: if is_external_google {
                    "Google".to_string()
                } else if category == "asesmen" {
                    "Asesmen".to_string()
                } else {
                    "Agenda BK".to_string()
                },
            });
        }
    }

    // 2. Program & RPL yang memiliki tanggal rencana (otomatis sinkron ke kalender)
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, target_class, komponen_pop, service_domain, topic, purpose,
                        status, tanggal_rencana, waktu_mulai, waktu_selesai, google_event_id,
                        last_synced_at, created_at
                 FROM rpl_documents
                 WHERE trim(coalesce(tanggal_rencana, '')) <> '';",
            )
            .map_err(|err| format!("Gagal membaca jadwal RPL: {err}"))?;
        let mut rows = stmt
            .query([])
            .map_err(|err| format!("Gagal mengambil jadwal RPL: {err}"))?;
        while let Some(r) = rows
            .next()
            .map_err(|err| format!("Gagal memindai jadwal RPL: {err}"))?
        {
            let rpl_id: i64 = r.get(0).map_err(|e| e.to_string())?;
            let target_class: String = r.get(1).unwrap_or_default();
            let komponen_pop: String = r.get(2).unwrap_or_default();
            let domain: String = r.get(3).unwrap_or_default();
            let topic: String = r.get(4).unwrap_or_default();
            let purpose: String = r.get(5).unwrap_or_default();
            let status: String = r.get(6).unwrap_or_else(|_| "terjadwal".to_string());
            let plan_date: String = r.get(7).unwrap_or_default();
            let start_time: Option<String> = r.get(8).ok().flatten();
            let end_time: Option<String> = r.get(9).ok().flatten();
            let google_event_id: Option<String> = r
                .get::<_, Option<String>>(10)
                .ok()
                .flatten()
                .filter(|s| !s.trim().is_empty());
            let last_synced: String = r.get::<_, Option<String>>(11).ok().flatten().unwrap_or_default();
            let created_at: String = r.get(12).unwrap_or_default();

            let (start_at, end_at, all_day) =
                build_rpl_time_bounds(&plan_date, start_time.as_deref(), end_time.as_deref());
            let sync_status = if !last_synced.trim().is_empty() && google_event_id.is_some() {
                "synced"
            } else if oauth_active {
                "pending_push"
            } else {
                "local_only"
            };

            items.push(CalendarScheduleItem {
                uid_key: format!("rpl:{rpl_id}"),
                id: None,
                title: format!("[RPL {target_class}] {topic}"),
                description: format!("{komponen_pop} • Bidang {domain}\n{purpose}").trim().to_string(),
                category: "rpl".to_string(),
                source_table: "rpl_documents".to_string(),
                source_id: Some(rpl_id),
                start_at,
                end_at,
                all_day,
                location: format!("Kelas {target_class}"),
                status,
                google_event_id,
                sync_status: sync_status.to_string(),
                updated_at: if !last_synced.trim().is_empty() {
                    last_synced
                } else {
                    created_at
                },
                is_external_google: false,
                meta_badge: format!("RPL • {target_class}"),
            });
        }
    }

    // 3. Layanan & Kasus: Konseling terjadwal / tindak lanjut, Home Visit, & Antrean Kotak Masalah terjadwal
    {
        let mut stmt = conn
            .prepare(
                "SELECT c.id, c.session_date, c.session_number, c.service_type, c.summary,
                        c.follow_up_plan, c.next_session_date, s.full_name, s.class_name
                 FROM counseling_records c
                 LEFT JOIN students s ON s.id = c.student_id;",
            )
            .map_err(|err| format!("Gagal membaca jadwal konseling: {err}"))?;
        let mut rows = stmt
            .query([])
            .map_err(|err| format!("Gagal mengambil jadwal konseling: {err}"))?;
        while let Some(r) = rows
            .next()
            .map_err(|err| format!("Gagal memindai jadwal konseling: {err}"))?
        {
            let cid: i64 = r.get(0).map_err(|e| e.to_string())?;
            let session_date: String = r.get(1).unwrap_or_default();
            let session_num: i64 = r.get(2).unwrap_or(1);
            let service_type: String = r.get(3).unwrap_or_default();
            let summary: String = r.get(4).unwrap_or_default();
            let follow_up: String = r.get(5).unwrap_or_default();
            let next_date: String = r.get(6).unwrap_or_default();
            let student_name: String = r.get::<_, Option<String>>(7).ok().flatten().unwrap_or_else(|| "Siswa".to_string());
            let class_name: String = r.get::<_, Option<String>>(8).ok().flatten().unwrap_or_default();

            if !next_date.trim().is_empty() {
                let d = next_date.trim().chars().take(10).collect::<String>();
                items.push(CalendarScheduleItem {
                    uid_key: format!("counseling_next:{cid}"),
                    id: None,
                    title: format!("Tindak Lanjut {service_type}: {student_name}"),
                    description: if !follow_up.trim().is_empty() {
                        follow_up.clone()
                    } else {
                        summary.clone()
                    },
                    category: "layanan".to_string(),
                    source_table: "counseling_records".to_string(),
                    source_id: Some(cid),
                    start_at: format!("{d}T09:00:00"),
                    end_at: format!("{d}T09:45:00"),
                    all_day: false,
                    location: "Ruang Konseling BK".to_string(),
                    status: if d.as_str() < today.as_str() {
                        "terlaksana".to_string()
                    } else {
                        "terjadwal".to_string()
                    },
                    google_event_id: None,
                    sync_status: "local_only".to_string(),
                    updated_at: d,
                    is_external_google: false,
                    meta_badge: if class_name.is_empty() {
                        "Konseling".to_string()
                    } else {
                        class_name.clone()
                    },
                });
            }

            if !session_date.trim().is_empty() {
                let d = session_date.trim().chars().take(10).collect::<String>();
                items.push(CalendarScheduleItem {
                    uid_key: format!("counseling_session:{cid}"),
                    id: None,
                    title: format!("Konseling {service_type} #{session_num}: {student_name}"),
                    description: summary,
                    category: "layanan".to_string(),
                    source_table: "counseling_records".to_string(),
                    source_id: Some(cid),
                    start_at: d.clone(),
                    end_at: d.clone(),
                    all_day: true,
                    location: "Ruang BK".to_string(),
                    status: if d.as_str() <= today.as_str() {
                        "terlaksana".to_string()
                    } else {
                        "terjadwal".to_string()
                    },
                    google_event_id: None,
                    sync_status: "local_only".to_string(),
                    updated_at: d,
                    is_external_google: false,
                    meta_badge: if class_name.is_empty() {
                        service_type
                    } else {
                        class_name
                    },
                });
            }
        }
    }

    {
        let mut stmt = conn
            .prepare(
                "SELECT h.id, h.visit_date, h.attendees, h.findings, h.agreement, s.full_name, s.class_name
                 FROM home_visits h
                 LEFT JOIN students s ON s.id = h.student_id
                 WHERE trim(coalesce(h.visit_date, '')) <> '';",
            )
            .map_err(|err| format!("Gagal membaca jadwal Home Visit: {err}"))?;
        let mut rows = stmt
            .query([])
            .map_err(|err| format!("Gagal mengambil jadwal Home Visit: {err}"))?;
        while let Some(r) = rows
            .next()
            .map_err(|err| format!("Gagal memindai jadwal Home Visit: {err}"))?
        {
            let hid: i64 = r.get(0).map_err(|e| e.to_string())?;
            let d = r.get::<_, String>(1).unwrap_or_default().trim().chars().take(10).collect::<String>();
            let attendees: String = r.get(2).unwrap_or_default();
            let findings: String = r.get(3).unwrap_or_default();
            let agreement: String = r.get(4).unwrap_or_default();
            let student_name: String = r.get::<_, Option<String>>(5).ok().flatten().unwrap_or_else(|| "Siswa".to_string());
            let class_name: String = r.get::<_, Option<String>>(6).ok().flatten().unwrap_or_default();
            items.push(CalendarScheduleItem {
                uid_key: format!("home_visit:{hid}"),
                id: None,
                title: format!("Kunjungan Rumah: {student_name}"),
                description: format!("Peserta: {attendees}\n{findings}\n{agreement}").trim().to_string(),
                category: "layanan".to_string(),
                source_table: "home_visits".to_string(),
                source_id: Some(hid),
                start_at: d.clone(),
                end_at: d.clone(),
                all_day: true,
                location: "Rumah Peserta Didik".to_string(),
                status: if d.as_str() <= today.as_str() {
                    "terlaksana".to_string()
                } else {
                    "terjadwal".to_string()
                },
                google_event_id: None,
                sync_status: "local_only".to_string(),
                updated_at: d,
                is_external_google: false,
                meta_badge: if class_name.is_empty() {
                    "Home Visit".to_string()
                } else {
                    format!("Home Visit • {class_name}")
                },
            });
        }
    }

    {
        let mut stmt = conn
            .prepare(
                "SELECT id, student_name, class_name, category, message, preferred_time, reported_at, created_at
                 FROM student_inbox
                 WHERE status = 'Dijadwalkan';",
            )
            .map_err(|err| format!("Gagal membaca jadwal Kotak Masalah: {err}"))?;
        let mut rows = stmt
            .query([])
            .map_err(|err| format!("Gagal mengambil jadwal Kotak Masalah: {err}"))?;
        while let Some(r) = rows
            .next()
            .map_err(|err| format!("Gagal memindai jadwal Kotak Masalah: {err}"))?
        {
            let ib_id: i64 = r.get(0).map_err(|e| e.to_string())?;
            let s_name: String = r.get(1).unwrap_or_default();
            let c_name: String = r.get(2).unwrap_or_default();
            let cat: String = r.get(3).unwrap_or_default();
            let msg: String = r.get(4).unwrap_or_default();
            let pref: String = r.get(5).unwrap_or_default();
            let rep: String = r.get(6).unwrap_or_default();
            let created: String = r.get(7).unwrap_or_default();
            let date_candidate = [pref.as_str(), rep.as_str(), created.as_str()]
                .into_iter()
                .find_map(extract_iso_date_prefix);
            let Some(d) = date_candidate else {
                continue;
            };
            items.push(CalendarScheduleItem {
                uid_key: format!("inbox:{ib_id}"),
                id: None,
                title: format!("Konseling Kotak Masalah: {s_name} ({c_name})"),
                description: format!("Topik {cat} • Waktu diminta: {pref}\n{msg}").trim().to_string(),
                category: "layanan".to_string(),
                source_table: "student_inbox".to_string(),
                source_id: Some(ib_id),
                start_at: d.clone(),
                end_at: d.clone(),
                all_day: true,
                location: "Ruang BK".to_string(),
                status: "terjadwal".to_string(),
                google_event_id: None,
                sync_status: "local_only".to_string(),
                updated_at: d,
                is_external_google: false,
                meta_badge: "Kotak Masalah".to_string(),
            });
        }
    }

    if start_date.is_some() || end_date.is_some() {
        let start_bound = start_date.map(|s| s.trim().chars().take(10).collect::<String>());
        let end_bound = end_date.map(|s| s.trim().chars().take(10).collect::<String>());
        items.retain(|it| {
            let item_day = it.start_at.chars().take(10).collect::<String>();
            if let Some(ref sb) = start_bound
                && !sb.is_empty()
                && item_day.as_str() < sb.as_str()
            {
                return false;
            }
            if let Some(ref eb) = end_bound
                && !eb.is_empty()
                && item_day.as_str() > eb.as_str()
            {
                return false;
            }
            true
        });
    }

    items.sort_by(|a, b| a.start_at.cmp(&b.start_at).then_with(|| a.title.cmp(&b.title)));
    Ok(items)
}

pub fn upsert_calendar_event_on_conn(
    conn: &Connection,
    input: UpsertCalendarEventInput,
) -> Result<CalendarScheduleItem, String> {
    let title = input.title.trim().to_string();
    if title.is_empty() {
        return Err("Judul agenda kalender wajib diisi.".to_string());
    }
    let start_at = input.start_at.trim().to_string();
    if start_at.is_empty() {
        return Err("Waktu mulai agenda wajib diisi.".to_string());
    }
    let end_at = opt_trimmed(input.end_at).unwrap_or_else(|| start_at.clone());
    let category = normalize_calendar_category(input.category.as_deref().unwrap_or("umum"));
    let description = input.description.unwrap_or_default().trim().to_string();
    let location = input.location.unwrap_or_default().trim().to_string();
    let all_day = i64::from(input.all_day.unwrap_or(start_at.len() <= 10));
    let source_table = opt_trimmed(input.source_table).unwrap_or_else(|| "calendar_events".to_string());
    let status = opt_trimmed(input.status).unwrap_or_else(|| "terjadwal".to_string());
    let sync_status = if integration_oauth_active(conn) {
        "pending_push"
    } else {
        "local_only"
    };

    let target_id = if let Some(id) = input.id {
        conn.execute(
            "UPDATE calendar_events
             SET title = $1, description = $2, category = $3, start_at = $4, end_at = $5,
                 all_day = $6, location = $7, status = $8, sync_status = $9,
                 updated_at = datetime('now')
             WHERE id = $10;",
            params![
                title,
                description,
                category,
                start_at,
                end_at,
                all_day,
                location,
                status,
                sync_status,
                id
            ],
        )
        .map_err(|err| format!("Gagal memperbarui agenda kalender: {err}"))?;
        id
    } else {
        conn.execute(
            "INSERT INTO calendar_events (
                title, description, category, source_table, source_id,
                start_at, end_at, all_day, location, status, sync_status, updated_at
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,datetime('now'));",
            params![
                title,
                description,
                category,
                source_table,
                input.source_id,
                start_at,
                end_at,
                all_day,
                location,
                status,
                sync_status
            ],
        )
        .map_err(|err| format!("Gagal menambahkan agenda kalender: {err}"))?;
        conn.last_insert_rowid()
    };

    list_unified_calendar_events_on_conn(conn, None, None)?
        .into_iter()
        .find(|it| it.id == Some(target_id))
        .ok_or_else(|| "Agenda berhasil disimpan tetapi gagal dimuat ulang.".to_string())
}

fn extract_iso_date_prefix(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.len() >= 10 {
        let bytes = trimmed.as_bytes();
        for idx in 0..=bytes.len().saturating_sub(10) {
            let sub = &bytes[idx..idx + 10];
            if sub[0..4].iter().all(u8::is_ascii_digit)
                && sub[4] == b'-'
                && sub[5..7].iter().all(u8::is_ascii_digit)
                && sub[7] == b'-'
                && sub[8..10].iter().all(u8::is_ascii_digit)
            {
                return Some(String::from_utf8_lossy(sub).into_owned());
            }
        }
    }
    None
}

pub fn delete_calendar_event_on_conn(conn: &Connection, id: i64) -> Result<(), String> {
    let existing: Option<Option<String>> = conn
        .query_row(
            "SELECT google_event_id FROM calendar_events WHERE id = $1;",
            [id],
            |r| r.get::<_, Option<String>>(0),
        )
        .ok();
    if let Some(Some(gid)) = existing
        && !gid.trim().is_empty()
        && integration_oauth_active(conn)
    {
        conn.execute(
            "UPDATE calendar_events SET status = 'deleted', sync_status = 'pending_delete', updated_at = datetime('now') WHERE id = $1;",
            [id],
        )
        .map_err(|err| format!("Gagal menandai penghapusan agenda kalender: {err}"))?;
        return Ok(());
    }
    conn.execute("DELETE FROM calendar_events WHERE id = $1;", [id])
        .map_err(|err| format!("Gagal menghapus agenda kalender: {err}"))?;
    Ok(())
}

pub fn export_calendar_ics_on_conn(
    conn: &Connection,
    start_date: Option<&str>,
    end_date: Option<&str>,
    uid_key: Option<&str>,
) -> Result<String, String> {
    let school_name: String = conn
        .query_row(
            "SELECT school_name FROM school_settings WHERE id = 1 LIMIT 1;",
            [],
            |r| r.get(0),
        )
        .unwrap_or_else(|_| "SI Guru BK".to_string());
    let mut items = list_unified_calendar_events_on_conn(conn, start_date, end_date)?;
    if let Some(target_uid) = uid_key.map(str::trim).filter(|s| !s.is_empty()) {
        items.retain(|it| it.uid_key == target_uid);
        if items.is_empty() {
            return Err("Agenda yang dipilih tidak ditemukan untuk diekspor ke berkas .ics.".to_string());
        }
    }
    Ok(build_ics_document(&school_name, &items))
}

// ==================== ICS GENERATOR & PARSER (RFC 5545) ====================

fn escape_ics_text(raw: &str) -> String {
    raw.replace('\\', "\\\\")
        .replace('\r', "")
        .replace('\n', "\\n")
        .replace(';', "\\;")
        .replace(',', "\\,")
}

fn unescape_ics_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            match chars.next() {
                Some('n') | Some('N') => out.push('\n'),
                Some('\\') => out.push('\\'),
                Some(';') => out.push(';'),
                Some(',') => out.push(','),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn fold_ics_line(line: &str) -> String {
    if line.len() <= 75 {
        return line.to_string();
    }
    let mut out = String::with_capacity(line.len() + 16);
    let mut cur_bytes = 0usize;
    let mut limit = 75usize;
    for ch in line.chars() {
        let len = ch.len_utf8();
        if cur_bytes + len > limit {
            out.push_str("\r\n ");
            cur_bytes = 0;
            limit = 74;
        }
        out.push(ch);
        cur_bytes += len;
    }
    out
}

fn ymd_to_days(y: i64, m: u32, d: u32) -> i64 {
    let y = y - i64::from(m <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m_adj = i64::from(m) + if m > 2 { -3 } else { 9 };
    let doy = (153 * m_adj + 2) / 5 + i64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn days_to_ymd(days: i64) -> (i64, u32, u32) {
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

pub(crate) fn shift_ymd_days(ymd: &str, delta_days: i64) -> Option<String> {
    let clean = ymd.trim().chars().take(10).collect::<String>();
    let parts: Vec<&str> = clean.split('-').collect();
    if parts.len() != 3 {
        return None;
    }
    let y = parts[0].parse::<i64>().ok()?;
    let m = parts[1].parse::<u32>().ok()?;
    let d = parts[2].parse::<u32>().ok()?;
    let (ny, nm, nd) = days_to_ymd(ymd_to_days(y, m, d) + delta_days);
    Some(format!("{ny:04}-{nm:02}-{nd:02}"))
}

fn format_ics_datetime(raw: &str, all_day: bool, add_one_day_for_all_day: bool) -> (String, bool) {
    let clean = raw.trim();
    if all_day || clean.len() <= 10 {
        let base_date = clean.chars().take(10).collect::<String>();
        let effective = if add_one_day_for_all_day {
            shift_ymd_days(&base_date, 1).unwrap_or(base_date)
        } else {
            base_date
        };
        return (effective.replace('-', ""), true);
    }
    let digits: String = clean.chars().filter(char::is_ascii_digit).collect();
    if digits.len() >= 14 {
        return (format!("{}T{}", &digits[0..8], &digits[8..14]), false);
    }
    if digits.len() >= 12 {
        return (format!("{}T{}00", &digits[0..8], &digits[8..12]), false);
    }
    (clean.chars().take(10).collect::<String>().replace('-', ""), true)
}

pub fn build_ics_document(school_name: &str, items: &[CalendarScheduleItem]) -> String {
    let now_stamp = format_utc_iso(now_unix_secs())
        .replace(['-', ':'], "");
    let mut lines = vec![
        "BEGIN:VCALENDAR".to_string(),
        "VERSION:2.0".to_string(),
        "PRODID:-//SI Guru BK//Kalender BK//ID".to_string(),
        "CALSCALE:GREGORIAN".to_string(),
        format!(
            "X-WR-CALNAME:{}",
            escape_ics_text(&format!("SI Guru BK - {}", school_name.trim()))
        ),
    ];

    for it in items {
        lines.push("BEGIN:VEVENT".to_string());
        lines.push(format!("UID:{}@sigurubk.local", it.uid_key.replace(':', "-")));
        lines.push(format!("DTSTAMP:{now_stamp}"));

        let (dt_start, start_is_date) = format_ics_datetime(&it.start_at, it.all_day, false);
        if start_is_date {
            lines.push(format!("DTSTART;VALUE=DATE:{dt_start}"));
            let end_base = if it.end_at.trim().is_empty() {
                &it.start_at
            } else {
                &it.end_at
            };
            let (dt_end, _) = format_ics_datetime(end_base, true, true);
            lines.push(format!("DTEND;VALUE=DATE:{dt_end}"));
        } else {
            lines.push(format!("DTSTART:{dt_start}"));
            let end_base = if it.end_at.trim().is_empty() {
                &it.start_at
            } else {
                &it.end_at
            };
            let (dt_end, end_is_date) = format_ics_datetime(end_base, false, false);
            if end_is_date {
                lines.push(format!("DTEND;VALUE=DATE:{dt_end}"));
            } else {
                lines.push(format!("DTEND:{dt_end}"));
            }
        }

        lines.push(format!("SUMMARY:{}", escape_ics_text(&it.title)));
        if !it.description.trim().is_empty() {
            lines.push(format!("DESCRIPTION:{}", escape_ics_text(&it.description)));
        }
        if !it.location.trim().is_empty() {
            lines.push(format!("LOCATION:{}", escape_ics_text(&it.location)));
        }
        if it.status.eq_ignore_ascii_case("tertunda") {
            lines.push("STATUS:TENTATIVE".to_string());
        } else {
            lines.push("STATUS:CONFIRMED".to_string());
        }
        lines.push("END:VEVENT".to_string());
    }

    lines.push("END:VCALENDAR".to_string());
    let mut result = lines
        .into_iter()
        .map(|l| fold_ics_line(&l))
        .collect::<Vec<_>>()
        .join("\r\n");
    result.push_str("\r\n");
    result
}

fn unfold_ics_lines(raw: &str) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for line in raw.replace("\r\n", "\n").lines() {
        if (line.starts_with(' ') || line.starts_with('\t')) && !lines.is_empty() {
            if let Some(last) = lines.last_mut() {
                last.push_str(&line[1..]);
            }
        } else {
            lines.push(line.to_string());
        }
    }
    lines
}

fn parse_ics_dt_value(prop_meta: &str, raw_val: &str, tz_offset_minutes: i32) -> Option<(String, bool)> {
    let val = raw_val.trim();
    let is_date = prop_meta.to_ascii_uppercase().contains("VALUE=DATE")
        && !prop_meta.to_ascii_uppercase().contains("VALUE=DATE-TIME")
        || (val.len() == 8 && val.chars().all(|c| c.is_ascii_digit()));
    if is_date {
        if val.len() < 8 {
            return None;
        }
        let y = &val[0..4];
        let m = &val[4..6];
        let d = &val[6..8];
        return Some((format!("{y}-{m}-{d}"), true));
    }
    let clean = val.trim_end_matches('Z');
    let digits: String = clean.chars().filter(char::is_ascii_digit).collect();
    if digits.len() < 12 {
        return None;
    }
    let y = digits[0..4].parse::<i64>().ok()?;
    let mo = digits[4..6].parse::<u32>().ok()?;
    let d = digits[6..8].parse::<u32>().ok()?;
    let hh = digits[8..10].parse::<i64>().ok()?;
    let mm = digits[10..12].parse::<i64>().ok()?;
    let ss = if digits.len() >= 14 {
        digits[12..14].parse::<i64>().unwrap_or(0)
    } else {
        0
    };

    if val.ends_with('Z') {
        let total_secs = ymd_to_days(y, mo, d) * 86_400
            + hh * 3_600
            + mm * 60
            + ss
            + i64::from(tz_offset_minutes) * 60;
        let local_days = total_secs.div_euclid(86_400);
        let rem = total_secs.rem_euclid(86_400);
        let (ly, lm, ld) = days_to_ymd(local_days);
        let lh = rem / 3_600;
        let lmin = (rem % 3_600) / 60;
        let ls = rem % 60;
        Some((format!("{ly:04}-{lm:02}-{ld:02}T{lh:02}:{lmin:02}:{ls:02}"), false))
    } else {
        Some((format!("{y:04}-{mo:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}"), false))
    }
}

pub fn parse_ics_events(ics_text: &str, tz_offset_minutes: i32) -> Result<Vec<ParsedIcsEvent>, String> {
    if !ics_text.contains("BEGIN:VCALENDAR") && !ics_text.contains("BEGIN:VEVENT") {
        return Err("Format umpan kalender (.ics) tidak valid.".to_string());
    }
    let mut events = Vec::new();
    let mut in_event = false;
    let mut uid = String::new();
    let mut title = String::new();
    let mut description = String::new();
    let mut location = String::new();
    let mut start_at = String::new();
    let mut end_at = String::new();
    let mut all_day = false;
    let mut status = String::from("terjadwal");
    let mut fallback_idx = 0usize;

    for line in unfold_ics_lines(ics_text) {
        let trimmed = line.trim();
        if trimmed.eq_ignore_ascii_case("BEGIN:VEVENT") {
            in_event = true;
            uid.clear();
            title.clear();
            description.clear();
            location.clear();
            start_at.clear();
            end_at.clear();
            all_day = false;
            status = "terjadwal".to_string();
            fallback_idx += 1;
            continue;
        }
        if trimmed.eq_ignore_ascii_case("END:VEVENT") {
            if in_event && !start_at.is_empty() {
                if all_day
                    && !end_at.is_empty()
                    && end_at > start_at
                    && let Some(inclusive_end) = shift_ymd_days(&end_at, -1)
                    && inclusive_end >= start_at
                {
                    end_at = inclusive_end;
                }
                if end_at.is_empty() {
                    end_at = start_at.clone();
                }
                if uid.trim().is_empty() {
                    uid = format!("ics-{}-{}", start_at, fallback_idx);
                }
                if title.trim().is_empty() {
                    title = "(Agenda Google Calendar)".to_string();
                }
                events.push(ParsedIcsEvent {
                    uid: uid.clone(),
                    title: title.clone(),
                    description: description.clone(),
                    location: location.clone(),
                    start_at: start_at.clone(),
                    end_at: end_at.clone(),
                    all_day,
                    status: status.clone(),
                });
            }
            in_event = false;
            continue;
        }
        if !in_event {
            continue;
        }
        let Some((key_meta, raw_val)) = line.split_once(':') else {
            continue;
        };
        let prop_name = key_meta.split(';').next().unwrap_or("").trim().to_ascii_uppercase();
        match prop_name.as_str() {
            "UID" => uid = unescape_ics_text(raw_val.trim()),
            "SUMMARY" => title = unescape_ics_text(raw_val.trim()),
            "DESCRIPTION" => description = unescape_ics_text(raw_val.trim()),
            "LOCATION" => location = unescape_ics_text(raw_val.trim()),
            "DTSTART" => {
                if let Some((dt, is_ad)) = parse_ics_dt_value(key_meta, raw_val, tz_offset_minutes) {
                    start_at = dt;
                    all_day = is_ad;
                }
            }
            "DTEND" => {
                if let Some((dt, _)) = parse_ics_dt_value(key_meta, raw_val, tz_offset_minutes) {
                    end_at = dt;
                }
            }
            "STATUS" => {
                let s = raw_val.trim().to_ascii_uppercase();
                status = if s == "CANCELLED" {
                    "tertunda".to_string()
                } else {
                    "terjadwal".to_string()
                };
            }
            _ => {}
        }
    }

    Ok(events)
}

// ==================== GOOGLE CREDENTIAL & INTEGRATIONS ====================

pub fn parse_google_credential_json(raw_json: &str) -> Result<ParsedGoogleCredential, String> {
    let val: JsonValue = serde_json::from_str(raw_json.trim())
        .map_err(|_| "Isi JSON credential Google tidak valid.".to_string())?;
    let node = val
        .get("installed")
        .or_else(|| val.get("web"))
        .unwrap_or(&val);
    let client_id = node
        .get("client_id")
        .or_else(|| node.get("clientId"))
        .and_then(JsonValue::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Field client_id tidak ditemukan di dalam JSON credential Google.".to_string())?
        .to_string();
    let client_secret = node
        .get("client_secret")
        .or_else(|| node.get("clientSecret"))
        .and_then(JsonValue::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    Ok(ParsedGoogleCredential {
        client_id,
        client_secret,
    })
}

pub(crate) fn is_forbidden_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let oct = v4.octets();
            let cgnat = oct[0] == 100 && (oct[1] & 0b1100_0000) == 64;
            let this_net = oct[0] == 0;
            let doc_or_bench = (oct[0] == 192 && oct[1] == 0 && (oct[2] == 0 || oct[2] == 2))
                || (oct[0] == 198 && (oct[1] == 18 || oct[1] == 19))
                || (oct[0] == 198 && oct[1] == 51 && oct[2] == 100)
                || (oct[0] == 203 && oct[1] == 0 && oct[2] == 113);
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || oct[0] >= 240
                || this_net
                || cgnat
                || doc_or_bench
        }
        IpAddr::V6(v6) => {
            if v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() {
                return true;
            }
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_forbidden_ip(IpAddr::V4(mapped));
            }
            let seg = v6.segments();
            if seg[0] == 0
                && seg[1] == 0
                && seg[2] == 0
                && seg[3] == 0
                && seg[4] == 0
                && seg[5] == 0
            {
                let compat = std::net::Ipv4Addr::from(((seg[6] as u32) << 16) | (seg[7] as u32));
                return is_forbidden_ip(IpAddr::V4(compat));
            }
            let unique_local = (seg[0] & 0xfe00) == 0xfc00;
            let link_local = (seg[0] & 0xffc0) == 0xfe80;
            let site_local = (seg[0] & 0xffc0) == 0xfec0;
            unique_local || link_local || site_local
        }
    }
}

pub(crate) fn is_forbidden_hostname(domain: &str) -> bool {
    let lower = domain.trim_end_matches('.').to_ascii_lowercase();
    lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.ends_with(".local")
        || lower.ends_with(".internal")
        || lower.ends_with(".home.arpa")
        || lower.ends_with(".lan")
        || !lower.contains('.')
}

fn validate_remote_https_url(raw_url: &str, allow_http_for_ics: bool) -> Result<Url, String> {
    let parsed = Url::parse(raw_url.trim())
        .map_err(|_| "Format tautan URL tidak valid.".to_string())?;
    let scheme_ok = parsed.scheme() == "https" || (allow_http_for_ics && parsed.scheme() == "http");
    if !scheme_ok {
        return Err(if allow_http_for_ics {
            "Tautan kalender harus memakai protokol http:// atau https://.".to_string()
        } else {
            "Tautan credential JSON harus memakai protokol https:// yang aman.".to_string()
        });
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Tautan tidak boleh menyertakan kredensial username/password.".to_string());
    }
    let Some(host) = parsed.host() else {
        return Err("Tautan URL tidak memiliki nama host yang valid.".to_string());
    };
    match host {
        Host::Ipv4(v4) => {
            if is_forbidden_ip(IpAddr::V4(v4)) {
                return Err(
                    "Tautan ke alamat IP lokal, loopback, atau jaringan privat tidak diizinkan."
                        .to_string(),
                );
            }
        }
        Host::Ipv6(v6) => {
            if is_forbidden_ip(IpAddr::V6(v6)) {
                return Err(
                    "Tautan ke alamat IPv6 lokal, loopback, atau jaringan privat tidak diizinkan."
                        .to_string(),
                );
            }
        }
        Host::Domain(domain) => {
            if is_forbidden_hostname(domain) {
                return Err(
                    "Nama host lokal/internal (localhost, .local, .internal) tidak diizinkan."
                        .to_string(),
                );
            }
            let port = parsed
                .port_or_known_default()
                .unwrap_or(if parsed.scheme() == "https" { 443 } else { 80 });
            if let Ok(addrs) = (domain, port).to_socket_addrs() {
                for addr in addrs {
                    if is_forbidden_ip(addr.ip()) {
                        return Err(
                            "Host tujuan mengarah ke alamat IP lokal, loopback, atau jaringan privat yang tidak diizinkan."
                                .to_string(),
                        );
                    }
                }
            }
        }
    }
    Ok(parsed)
}

fn build_safe_remote_http_client(
    timeout_secs: u64,
    allow_http_for_ics: bool,
) -> Result<reqwest::Client, String> {
    let policy = reqwest::redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("Terlalu banyak pengalihan (redirect) tautan eksternal.");
        }
        if let Err(msg) = validate_remote_https_url(attempt.url().as_str(), allow_http_for_ics) {
            return attempt.error(msg);
        }
        attempt.follow()
    });
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .connect_timeout(Duration::from_secs(10))
        .redirect(policy)
        .build()
        .map_err(|_| "Gagal menginisialisasi klien HTTPS yang aman.".to_string())
}

pub async fn fetch_credential_json_from_url_when_unlocked(
    db_state: &DbState,
    url: &str,
) -> Result<String, String> {
    ensure_db_unlocked(db_state)?;
    if db_state.is_demo_mode() {
        return Err("Integrasi Google Calendar dinonaktifkan saat Mode Demo aktif.".to_string());
    }
    let (raw, _parsed) = fetch_credential_json_from_url(url).await?;
    Ok(raw)
}

pub async fn fetch_credential_json_from_url(
    url: &str,
) -> Result<(String, ParsedGoogleCredential), String> {
    let parsed_url = validate_remote_https_url(url, false)?;
    let client = build_safe_remote_http_client(15, false)?;
    let resp = client
        .get(parsed_url)
        .send()
        .await
        .map_err(|_| "Gagal mengunduh file JSON credential dari tautan tersebut.".to_string())?;
    if !resp.status().is_success() {
        return Err(format!(
            "Tautan credential mengembalikan status HTTP {}.",
            resp.status().as_u16()
        ));
    }
    let body = read_response_text_capped(
        resp,
        MAX_CREDENTIAL_JSON_BYTES,
        "Gagal membaca isi file credential JSON.",
        "Ukuran file credential JSON melebihi batas maksimal 256 KB.",
    )
    .await?;
    let cred = parse_google_credential_json(&body)?;
    Ok((body, cred))
}

#[derive(Clone)]
struct StoredCalendarIntegrationRow {
    mode: String,
    credential_source: String,
    credential_url: String,
    credential_json: String,
    client_id: String,
    client_secret: String,
    calendar_id: String,
    ical_url: String,
    oauth_tokens_enc: String,
    account_email: String,
    connected: bool,
    auto_sync_enabled: bool,
    last_sync_at: String,
    last_sync_error: String,
}

impl Drop for StoredCalendarIntegrationRow {
    fn drop(&mut self) {
        self.credential_json.zeroize();
        self.client_secret.zeroize();
        self.oauth_tokens_enc.zeroize();
    }
}

fn protect_calendar_secret(raw: &str) -> Result<String, String> {
    let clean = raw.trim();
    if clean.is_empty() {
        return Ok(String::new());
    }
    if clean.starts_with(DPAPI_VALUE_PREFIX) {
        return Ok(clean.to_string());
    }
    let cipher = protect_bytes(clean.as_bytes())?;
    Ok(format!("{DPAPI_VALUE_PREFIX}{}", STANDARD.encode(cipher)))
}

fn unprotect_calendar_secret(stored: &str) -> Result<(String, bool), String> {
    let clean = stored.trim();
    if clean.is_empty() {
        return Ok((String::new(), false));
    }
    if let Some(b64) = clean.strip_prefix(DPAPI_VALUE_PREFIX) {
        let cipher = STANDARD
            .decode(b64)
            .map_err(|_| "Format kredensial Google Calendar terenkripsi tidak valid.".to_string())?;
        let plain = unprotect_bytes(&cipher)?;
        let text = String::from_utf8(plain.to_vec())
            .map_err(|_| "Isi kredensial Google Calendar terenkripsi tidak valid.".to_string())?;
        Ok((text, false))
    } else {
        Ok((clean.to_string(), true))
    }
}

fn read_integration_row(conn: &Connection) -> Result<StoredCalendarIntegrationRow, String> {
    let _ = conn.execute("INSERT OR IGNORE INTO calendar_integrations (id) VALUES (1);", []);
    let mut row = conn
        .query_row(
            "SELECT mode, credential_source, credential_url, credential_json, client_id, client_secret,
                    calendar_id, ical_url, oauth_tokens_enc, account_email, connected,
                    auto_sync_enabled, last_sync_at, last_sync_error
             FROM calendar_integrations WHERE id = 1;",
            [],
            |r| {
                Ok(StoredCalendarIntegrationRow {
                    mode: r.get(0)?,
                    credential_source: r.get(1)?,
                    credential_url: r.get(2)?,
                    credential_json: r.get(3)?,
                    client_id: r.get(4)?,
                    client_secret: r.get(5)?,
                    calendar_id: r.get(6)?,
                    ical_url: r.get(7)?,
                    oauth_tokens_enc: r.get(8)?,
                    account_email: r.get(9)?,
                    connected: r.get::<_, i64>(10)? != 0,
                    auto_sync_enabled: r.get::<_, i64>(11)? != 0,
                    last_sync_at: r.get(12)?,
                    last_sync_error: r.get(13)?,
                })
            },
        )
        .map_err(|err| format!("Gagal membaca pengaturan integrasi kalender: {err}"))?;

    let (plain_json, json_legacy) = unprotect_calendar_secret(&row.credential_json)?;
    let (plain_secret, secret_legacy) = unprotect_calendar_secret(&row.client_secret)?;
    row.credential_json = plain_json;
    row.client_secret = plain_secret;

    // Migrasi transparan baris lama yang masih plaintext ke DPAPI tanpa memutus sesi aktif.
    if (json_legacy || secret_legacy)
        && let Ok(enc_json) = protect_calendar_secret(&row.credential_json)
        && let Ok(enc_secret) = protect_calendar_secret(&row.client_secret)
    {
        let _ = conn.execute(
            "UPDATE calendar_integrations
             SET credential_json = $1, client_secret = $2
             WHERE id = 1;",
            params![enc_json, enc_secret],
        );
    }

    Ok(row)
}

fn to_public_status(row: &StoredCalendarIntegrationRow, app_dir: &Path) -> CalendarIntegrationStatus {
    CalendarIntegrationStatus {
        mode: row.mode.clone(),
        credential_source: row.credential_source.clone(),
        credential_url: row.credential_url.clone(),
        has_credential_json: !row.credential_json.trim().is_empty(),
        client_id: row.client_id.clone(),
        has_client_secret: !row.client_secret.trim().is_empty(),
        project_oauth_available: read_google_oauth_config(app_dir).is_some(),
        calendar_id: if row.calendar_id.trim().is_empty() {
            "primary".to_string()
        } else {
            row.calendar_id.clone()
        },
        ical_url: row.ical_url.clone(),
        account_email: row.account_email.clone(),
        connected: row.connected && !row.oauth_tokens_enc.trim().is_empty(),
        auto_sync_enabled: row.auto_sync_enabled,
        last_sync_at: row.last_sync_at.clone(),
        last_sync_error: row.last_sync_error.clone(),
    }
}

pub fn get_calendar_integration_status_on_conn(
    conn: &Connection,
    app_dir: &Path,
) -> Result<CalendarIntegrationStatus, String> {
    let row = read_integration_row(conn)?;
    Ok(to_public_status(&row, app_dir))
}

pub async fn save_calendar_integration(
    db_state: &DbState,
    app_dir: &Path,
    input: SaveCalendarIntegrationInput,
) -> Result<CalendarIntegrationStatus, String> {
    ensure_db_unlocked(db_state)?;
    if db_state.is_demo_mode() {
        return Err("Integrasi Google Calendar & iCal dinonaktifkan saat Mode Demo aktif.".to_string());
    }
    let mode = match input.mode.trim() {
        "oauth_credential" => "oauth_credential",
        "ical_link" => "ical_link",
        _ => "none",
    };
    let cred_source = match input.credential_source.as_deref().unwrap_or("env").trim() {
        "url" => "url",
        "json" => "json",
        "manual" => "manual",
        _ => "env",
    };

    let mut cred_url = input.credential_url.unwrap_or_default().trim().to_string();
    let mut cred_json = input.credential_json.unwrap_or_default().trim().to_string();
    let mut client_id = input.client_id.unwrap_or_default().trim().to_string();
    let mut explicit_secret = opt_trimmed(input.client_secret);

    if cred_source == "url" && !cred_url.is_empty() {
        let (fetched_json, parsed) = fetch_credential_json_from_url(&cred_url).await?;
        cred_json = fetched_json;
        client_id = parsed.client_id;
        if let Some(sec) = parsed.client_secret {
            explicit_secret = Some(sec);
        }
    } else if cred_source == "json" && !cred_json.is_empty() {
        let parsed = parse_google_credential_json(&cred_json)?;
        client_id = parsed.client_id;
        if let Some(sec) = parsed.client_secret {
            explicit_secret = Some(sec);
        }
    } else if !cred_url.is_empty() {
        validate_remote_https_url(&cred_url, false)?;
    } else {
        cred_url.clear();
    }

    let ical_url = input.ical_url.unwrap_or_default().trim().to_string();
    if !ical_url.is_empty() {
        validate_remote_https_url(&ical_url, true)?;
    }

    let calendar_id = opt_trimmed(input.calendar_id).unwrap_or_else(|| "primary".to_string());

    let guard = db_state.lock_conn()?;
    let conn = guard
        .as_ref()
        .ok_or_else(|| "Database masih terkunci.".to_string())?;
    let prev = read_integration_row(conn)?;
    let final_secret = Zeroizing::new(if input.clear_client_secret == Some(true) {
        String::new()
    } else {
        explicit_secret.unwrap_or_else(|| prev.client_secret.clone())
    });
    let final_json = Zeroizing::new(if cred_json.is_empty() && cred_source == "json" {
        prev.credential_json.clone()
    } else {
        cred_json
    });
    let final_client_id = if client_id.is_empty() && cred_source != "env" {
        prev.client_id.clone()
    } else {
        client_id
    };
    let auto_sync = i64::from(input.auto_sync_enabled.unwrap_or(prev.auto_sync_enabled));
    let enc_json = protect_calendar_secret(&final_json)?;
    let enc_secret = protect_calendar_secret(&final_secret)?;

    conn.execute(
        "UPDATE calendar_integrations
         SET mode = $1,
             credential_source = $2,
             credential_url = $3,
             credential_json = $4,
             client_id = $5,
             client_secret = $6,
             calendar_id = $7,
             ical_url = $8,
             auto_sync_enabled = $9,
             last_sync_error = '',
             updated_at = datetime('now')
         WHERE id = 1;",
        params![
            mode,
            cred_source,
            cred_url,
            enc_json,
            final_client_id,
            enc_secret,
            calendar_id,
            ical_url,
            auto_sync
        ],
    )
    .map_err(|err| format!("Gagal menyimpan pengaturan Google Calendar: {err}"))?;

    get_calendar_integration_status_on_conn(conn, app_dir)
}

fn encode_protected_tokens(tokens: &StoredTokens) -> Result<String, String> {
    let raw = Zeroizing::new(
        serde_json::to_vec(tokens)
            .map_err(|_| "Gagal menyandikan token Google Calendar.".to_string())?,
    );
    let cipher = protect_bytes(&raw)?;
    Ok(STANDARD.encode(cipher))
}

fn decode_protected_tokens(encoded: &str) -> Result<Option<StoredTokens>, String> {
    let clean = encoded.trim();
    if clean.is_empty() {
        return Ok(None);
    }
    let cipher = STANDARD
        .decode(clean)
        .map_err(|_| "Format token Google Calendar tersimpan tidak valid.".to_string())?;
    let plain = unprotect_bytes(&cipher)?;
    let parsed = serde_json::from_slice::<StoredTokens>(&plain)
        .map_err(|_| "Token Google Calendar tersimpan rusak.".to_string())?;
    if parsed.refresh_token.trim().is_empty() {
        return Ok(None);
    }
    Ok(Some(parsed))
}

async fn resolve_calendar_oauth_config(
    row: &StoredCalendarIntegrationRow,
    app_dir: &Path,
) -> Result<GoogleOAuthConfig, String> {
    if row.credential_source == "url" && !row.credential_url.trim().is_empty() && row.client_id.trim().is_empty() {
        let (_raw, parsed) = fetch_credential_json_from_url(&row.credential_url).await?;
        return Ok(GoogleOAuthConfig {
            client_id: parsed.client_id,
            client_secret: parsed.client_secret.map(Zeroizing::new),
        });
    }
    if row.credential_source == "json" && !row.credential_json.trim().is_empty() {
        let parsed = parse_google_credential_json(&row.credential_json)?;
        return Ok(GoogleOAuthConfig {
            client_id: parsed.client_id,
            client_secret: parsed.client_secret.map(Zeroizing::new),
        });
    }
    if !row.client_id.trim().is_empty() && row.credential_source != "env" {
        return Ok(GoogleOAuthConfig {
            client_id: row.client_id.trim().to_string(),
            client_secret: (!row.client_secret.trim().is_empty())
                .then(|| Zeroizing::new(row.client_secret.clone())),
        });
    }
    read_google_oauth_config(app_dir).ok_or_else(|| {
        "Kredensial OAuth Google Calendar belum dikonfigurasi. Isi Client ID/Secret, paste/unggah JSON credential, atau gunakan tautan credential Google Cloud."
            .to_string()
    })
}

#[derive(Deserialize)]
struct GoogleUserInfoResp {
    email: Option<String>,
}

async fn fetch_google_email(client: &reqwest::Client, access_token: &str) -> String {
    let Ok(resp) = client
        .get(GOOGLE_USERINFO_ENDPOINT)
        .header(AUTHORIZATION, format!("Bearer {access_token}"))
        .send()
        .await
    else {
        return String::new();
    };
    if !resp.status().is_success() {
        return String::new();
    }
    resp.json::<GoogleUserInfoResp>()
        .await
        .ok()
        .and_then(|u| u.email)
        .unwrap_or_default()
}

pub async fn connect_google_calendar<F>(
    cal_state: &CalendarState,
    db_state: &DbState,
    app_dir: &Path,
    stop_flag: Arc<AtomicBool>,
    open_browser: F,
) -> Result<CalendarIntegrationStatus, String>
where
    F: FnOnce(&str) -> Result<(), String>,
{
    if db_state.is_demo_mode() {
        return Err("Koneksi Google Calendar dinonaktifkan saat Mode Demo aktif.".to_string());
    }
    let _op_guard = cal_state.op_lock.try_lock().map_err(|_| {
        "Proses otorisasi Google Calendar sedang berjalan. Selesaikan atau batalkan proses sebelumnya."
            .to_string()
    })?;
    let row = {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        read_integration_row(conn)?
    };
    let cfg = resolve_calendar_oauth_config(&row, app_dir).await?;
    let (client, tokens) = run_google_pkce_login(
        &cfg,
        CALENDAR_OAUTH_SCOPE,
        stop_flag,
        "Akun Google Calendar berhasil ditautkan ke SI Guru BK. Silakan kembali ke aplikasi.",
        open_browser,
    )
    .await?;

    let email = fetch_google_email(&client, &tokens.access_token).await;
    let enc = encode_protected_tokens(&tokens)?;

    let guard = db_state.lock_conn()?;
    let conn = guard
        .as_ref()
        .ok_or_else(|| "Database masih terkunci.".to_string())?;
    conn.execute(
        "UPDATE calendar_integrations
         SET mode = 'oauth_credential',
             oauth_tokens_enc = $1,
             account_email = $2,
             connected = 1,
             last_sync_error = '',
             updated_at = datetime('now')
         WHERE id = 1;",
        params![enc, email],
    )
    .map_err(|err| format!("Gagal menyimpan sesi Google Calendar: {err}"))?;
    get_calendar_integration_status_on_conn(conn, app_dir)
}

pub async fn disconnect_google_calendar(
    db_state: &DbState,
    app_dir: &Path,
) -> Result<CalendarIntegrationStatus, String> {
    if db_state.is_demo_mode() {
        return Err("Integrasi Google Calendar dinonaktifkan saat Mode Demo aktif.".to_string());
    }
    let existing_token = {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        let row = read_integration_row(conn)?;
        decode_protected_tokens(&row.oauth_tokens_enc).ok().flatten()
    };

    if let Some(tok) = existing_token
        && let Ok(client) = build_http_client(10)
    {
        let _ = client
            .post(GOOGLE_REVOKE_ENDPOINT)
            .form(&[("token", tok.refresh_token.as_str())])
            .send()
            .await;
    }

    let guard = db_state.lock_conn()?;
    let conn = guard
        .as_ref()
        .ok_or_else(|| "Database masih terkunci.".to_string())?;
    conn.execute(
        "UPDATE calendar_integrations
         SET oauth_tokens_enc = '',
             account_email = '',
             connected = 0,
             auto_sync_enabled = 0,
             last_sync_error = '',
             updated_at = datetime('now')
         WHERE id = 1;",
        [],
    )
    .map_err(|err| format!("Gagal memutuskan sambungan Google Calendar: {err}"))?;
    get_calendar_integration_status_on_conn(conn, app_dir)
}

fn upsert_external_events_on_conn(
    conn: &Connection,
    source_table: &str,
    uid_prefix: &str,
    parsed_events: &[ParsedIcsEvent],
    prune_absent: bool,
) -> Result<(usize, usize), String> {
    let existing_rows = {
        let mut stmt = conn
            .prepare(
                "SELECT id, external_uid FROM calendar_events WHERE source_table = $1;",
            )
            .map_err(|err| format!("Gagal memeriksa agenda eksternal lama: {err}"))?;
        let mut rows = stmt
            .query([source_table])
            .map_err(|err| format!("Gagal membaca agenda eksternal lama: {err}"))?;
        let mut map = HashMap::new();
        while let Some(r) = rows
            .next()
            .map_err(|err| format!("Gagal memindai agenda eksternal lama: {err}"))?
        {
            let id: i64 = r.get(0).map_err(|e| e.to_string())?;
            let uid: String = r.get(1).unwrap_or_default();
            if !uid.trim().is_empty() {
                map.insert(uid, id);
            }
        }
        map
    };

    let mut seen_uids = HashSet::new();
    let mut inserted = 0usize;
    let mut updated = 0usize;
    for ev in parsed_events {
        let ext_uid = format!("{uid_prefix}{}", ev.uid);
        seen_uids.insert(ext_uid.clone());
        if let Some(&existing_id) = existing_rows.get(&ext_uid) {
            conn.execute(
                "UPDATE calendar_events
                 SET title = $1, description = $2, start_at = $3, end_at = $4,
                     all_day = $5, location = $6, status = $7, sync_status = 'synced',
                     updated_at = datetime('now')
                 WHERE id = $8;",
                params![
                    ev.title,
                    ev.description,
                    ev.start_at,
                    ev.end_at,
                    i64::from(ev.all_day),
                    ev.location,
                    ev.status,
                    existing_id
                ],
            )
            .map_err(|err| format!("Gagal memperbarui agenda eksternal: {err}"))?;
            updated += 1;
        } else {
            conn.execute(
                "INSERT INTO calendar_events (
                    title, description, category, source_table, source_id,
                    start_at, end_at, all_day, location, status, google_event_id,
                    external_uid, sync_status, updated_at
                 ) VALUES ($1,$2,'umum',$3,NULL,$4,$5,$6,$7,$8,$9,$10,'synced',datetime('now'));",
                params![
                    ev.title,
                    ev.description,
                    source_table,
                    ev.start_at,
                    ev.end_at,
                    i64::from(ev.all_day),
                    ev.location,
                    ev.status,
                    if source_table == "google_calendar" {
                        Some(ev.uid.clone())
                    } else {
                        None::<String>
                    },
                    ext_uid
                ],
            )
            .map_err(|err| format!("Gagal menyimpan agenda eksternal baru: {err}"))?;
            inserted += 1;
        }
    }

    if prune_absent {
        for (old_uid, old_id) in existing_rows {
            if !seen_uids.contains(&old_uid) {
                let _ = conn.execute("DELETE FROM calendar_events WHERE id = $1;", [old_id]);
            }
        }
    }

    Ok((inserted, updated))
}

pub async fn sync_ical_feed(
    db_state: &DbState,
    app_dir: &Path,
    override_url: Option<String>,
    tz_offset_minutes: Option<i32>,
) -> Result<CalendarSyncResult, String> {
    if db_state.is_demo_mode() {
        return Err("Sinkronisasi iCal dinonaktifkan saat Mode Demo aktif.".to_string());
    }
    let url_str = {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        let row = read_integration_row(conn)?;
        opt_trimmed(override_url).unwrap_or_else(|| row.ical_url.clone())
    };
    let parsed_url = validate_remote_https_url(&url_str, true)?;
    let client = build_safe_remote_http_client(20, true)?;

    let body_res = async {
        let resp = client
            .get(parsed_url)
            .send()
            .await
            .map_err(|_| "Gagal menghubungi tautan iCal Google Calendar. Periksa koneksi internet.".to_string())?;
        if !resp.status().is_success() {
            return Err(format!(
                "Google Calendar menolak permintaan tautan iCal (HTTP {}).",
                resp.status().as_u16()
            ));
        }
        read_response_text_capped(
            resp,
            MAX_ICAL_FEED_BYTES,
            "Gagal membaca isi umpan kalender .ics.",
            "Ukuran umpan kalender .ics melebihi batas maksimal 5 MB.",
        )
        .await
    }
    .await;

    let tz = tz_offset_minutes.unwrap_or(420);
    let synced_at = format_utc_iso(now_unix_secs());

    match body_res.and_then(|txt| parse_ics_events(&txt, tz)) {
        Ok(events) => {
            let guard = db_state.lock_conn()?;
            let conn = guard
                .as_ref()
                .ok_or_else(|| "Database masih terkunci.".to_string())?;
            let (inserted, updated) =
                upsert_external_events_on_conn(conn, "google_ical", "ical:", &events, true)?;
            conn.execute(
                "UPDATE calendar_integrations
                 SET mode = CASE WHEN mode = 'none' THEN 'ical_link' ELSE mode END,
                     ical_url = $1,
                     last_sync_at = $2,
                     last_sync_error = '',
                     updated_at = datetime('now')
                 WHERE id = 1;",
                params![url_str, synced_at],
            )
            .map_err(|err| format!("Gagal mencatat waktu sinkronisasi iCal: {err}"))?;
            let status = get_calendar_integration_status_on_conn(conn, app_dir)?;
            Ok(CalendarSyncResult {
                pushed_count: 0,
                pulled_inserted: inserted,
                pulled_updated: updated,
                error_count: 0,
                synced_at,
                message: format!(
                    "Sinkronisasi link iCal berhasil ({inserted} agenda baru, {updated} diperbarui)."
                ),
                status,
            })
        }
        Err(err_msg) => {
            let guard = db_state.lock_conn()?;
            if let Some(conn) = guard.as_ref() {
                let _ = conn.execute(
                    "UPDATE calendar_integrations SET last_sync_error = $1, updated_at = datetime('now') WHERE id = 1;",
                    [&err_msg],
                );
            }
            Err(err_msg)
        }
    }
}

fn format_rfc3339_offset(tz_offset_minutes: i32) -> String {
    let sign = if tz_offset_minutes >= 0 { '+' } else { '-' };
    let abs = tz_offset_minutes.abs();
    format!("{sign}{:02}:{:02}", abs / 60, abs % 60)
}

fn to_google_event_payload(
    title: &str,
    description: &str,
    location: &str,
    start_at: &str,
    end_at: &str,
    all_day: bool,
    tz_offset_minutes: i32,
) -> JsonValue {
    let offset = format_rfc3339_offset(tz_offset_minutes);
    if all_day || start_at.trim().len() <= 10 {
        let start_d = start_at.trim().chars().take(10).collect::<String>();
        let end_base = if end_at.trim().is_empty() {
            start_d.clone()
        } else {
            end_at.trim().chars().take(10).collect::<String>()
        };
        let exclusive_end = shift_ymd_days(&end_base, 1).unwrap_or(end_base);
        serde_json::json!({
            "summary": title,
            "description": description,
            "location": location,
            "start": { "date": start_d },
            "end": { "date": exclusive_end },
        })
    } else {
        let start_norm = if start_at.contains('Z') || start_at.contains('+') {
            start_at.to_string()
        } else {
            format!("{}{}", start_at.trim().replace(' ', "T"), offset)
        };
        let end_raw = if end_at.trim().is_empty() {
            start_at
        } else {
            end_at
        };
        let end_norm = if end_raw.contains('Z') || end_raw.contains('+') {
            end_raw.to_string()
        } else {
            format!("{}{}", end_raw.trim().replace(' ', "T"), offset)
        };
        serde_json::json!({
            "summary": title,
            "description": description,
            "location": location,
            "start": { "dateTime": start_norm },
            "end": { "dateTime": end_norm },
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoogleEventDateTime {
    date: Option<String>,
    date_time: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoogleEventRaw {
    id: String,
    summary: Option<String>,
    description: Option<String>,
    location: Option<String>,
    status: Option<String>,
    start: Option<GoogleEventDateTime>,
    end: Option<GoogleEventDateTime>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoogleEventListResp {
    items: Option<Vec<GoogleEventRaw>>,
    next_page_token: Option<String>,
}

#[derive(Deserialize)]
struct GoogleEventCreateResp {
    id: String,
}

fn google_dt_to_local(dt: &GoogleEventDateTime, tz_offset_minutes: i32) -> (String, bool) {
    if let Some(d) = dt.date.as_deref().filter(|s| !s.trim().is_empty()) {
        return (d.trim().chars().take(10).collect(), true);
    }
    if let Some(raw) = dt.date_time.as_deref().filter(|s| !s.trim().is_empty()) {
        let clean = raw.trim();
        if clean.ends_with('Z') {
            let compact = clean.replace(['-', ':'], "");
            if let Some(parsed) = parse_ics_dt_value("", &compact, tz_offset_minutes) {
                return parsed;
            }
        }
        if clean.len() >= 19 {
            return (clean[..19].to_string(), false);
        }
        return (clean.to_string(), false);
    }
    (String::new(), true)
}

async fn ensure_calendar_access_token(
    db_state: &DbState,
    client: &reqwest::Client,
    cfg: &GoogleOAuthConfig,
    row: &StoredCalendarIntegrationRow,
) -> Result<Zeroizing<String>, String> {
    let tokens = decode_protected_tokens(&row.oauth_tokens_enc)?
        .ok_or_else(|| "Akun Google Calendar belum ditautkan.".to_string())?;
    let now = now_unix_secs();
    if !tokens.access_token.is_empty() && tokens.expires_at_epoch > now.saturating_add(60) {
        return Ok(Zeroizing::new(tokens.access_token.clone()));
    }

    match refresh_access_token(client, cfg, &tokens.refresh_token).await {
        Ok((new_access, new_exp)) => {
            let next_tokens = StoredTokens {
                refresh_token: tokens.refresh_token.clone(),
                access_token: (*new_access).clone(),
                expires_at_epoch: new_exp,
            };
            let enc = encode_protected_tokens(&next_tokens)?;
            let guard = db_state.lock_conn()?;
            if let Some(conn) = guard.as_ref() {
                let _ = conn.execute(
                    "UPDATE calendar_integrations SET oauth_tokens_enc = $1, updated_at = datetime('now') WHERE id = 1;",
                    [enc],
                );
            }
            Ok(new_access)
        }
        Err((revoked, msg)) => {
            if revoked {
                let guard = db_state.lock_conn()?;
                if let Some(conn) = guard.as_ref() {
                    let _ = conn.execute(
                        "UPDATE calendar_integrations SET oauth_tokens_enc = '', connected = 0, last_sync_error = $1 WHERE id = 1;",
                        [&msg],
                    );
                }
            }
            Err(msg)
        }
    }
}

async fn push_single_google_event(
    client: &reqwest::Client,
    access_token: &str,
    encoded_cal_id: &str,
    existing_event_id: Option<&str>,
    payload: &JsonValue,
) -> Result<String, String> {
    if let Some(eid) = existing_event_id.filter(|s| !s.trim().is_empty()) {
        let put_url = format!("{GOOGLE_CALENDAR_API_BASE}/{encoded_cal_id}/events/{eid}");
        let resp = client
            .put(&put_url)
            .header(AUTHORIZATION, format!("Bearer {access_token}"))
            .json(payload)
            .send()
            .await
            .map_err(|_| "Gagal menghubungi Google Calendar saat memperbarui jadwal.".to_string())?;
        let status = resp.status().as_u16();
        if (200..300).contains(&status) {
            let parsed = resp
                .json::<GoogleEventCreateResp>()
                .await
                .map(|r| r.id)
                .unwrap_or_else(|_| eid.to_string());
            return Ok(parsed);
        }
        if status != 404 && status != 410 {
            return Err(format!("Google Calendar menolak pembaruan jadwal (HTTP {status})."));
        }
    }

    let post_url = format!("{GOOGLE_CALENDAR_API_BASE}/{encoded_cal_id}/events");
    let resp = client
        .post(&post_url)
        .header(AUTHORIZATION, format!("Bearer {access_token}"))
        .json(payload)
        .send()
        .await
        .map_err(|_| "Gagal mengirim jadwal ke Google Calendar.".to_string())?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(format!(
            "Google Calendar menolak penambahan jadwal (HTTP {status})."
        ));
    }
    let parsed: GoogleEventCreateResp = resp
        .json()
        .await
        .map_err(|_| "Respons Google Calendar tidak valid.".to_string())?;
    Ok(parsed.id)
}

async fn delete_single_google_event_at(
    client: &reqwest::Client,
    api_base: &str,
    access_token: &str,
    encoded_cal_id: &str,
    event_id: &str,
) -> Result<(), String> {
    let url = format!("{api_base}/{encoded_cal_id}/events/{event_id}");
    let resp = client
        .delete(&url)
        .header(AUTHORIZATION, format!("Bearer {access_token}"))
        .send()
        .await
        .map_err(|_| "Gagal menghubungi Google Calendar saat menghapus agenda.".to_string())?;
    let status = resp.status().as_u16();
    if (200..300).contains(&status) || status == 404 || status == 410 {
        Ok(())
    } else {
        Err(format!("Google Calendar menolak penghapusan agenda (HTTP {status})."))
    }
}

async fn delete_single_google_event(
    client: &reqwest::Client,
    access_token: &str,
    encoded_cal_id: &str,
    event_id: &str,
) -> Result<(), String> {
    delete_single_google_event_at(
        client,
        GOOGLE_CALENDAR_API_BASE,
        access_token,
        encoded_cal_id,
        event_id,
    )
    .await
}

async fn sync_pending_rpl_deletes_at(
    db_state: &DbState,
    client: &reqwest::Client,
    api_base: &str,
    access_token: &str,
    encoded_cal_id: &str,
    pending_rpl_delete: &[(i64, String)],
) -> Result<(usize, usize, String), String> {
    let mut deleted_count = 0usize;
    let mut error_count = 0usize;
    let mut last_error = String::new();

    for (rpl_id, gid) in pending_rpl_delete {
        match delete_single_google_event_at(client, api_base, access_token, encoded_cal_id, gid)
            .await
        {
            Ok(()) => {
                let guard = db_state.lock_conn()?;
                if let Some(conn) = guard.as_ref() {
                    let _ = conn.execute(
                        "UPDATE rpl_documents
                         SET google_event_id = NULL, last_synced_at = ''
                         WHERE id = $1;",
                        [rpl_id],
                    );
                }
                deleted_count += 1;
            }
            Err(err) => {
                error_count += 1;
                last_error = err;
            }
        }
    }
    Ok((deleted_count, error_count, last_error))
}

pub async fn delete_calendar_event_and_remote(
    db_state: &DbState,
    app_dir: &Path,
    id: i64,
    also_delete_remote: bool,
) -> Result<(), String> {
    if also_delete_remote && db_state.is_demo_mode() {
        return Err("Penghapusan agenda Google Calendar jarak jauh dinonaktifkan saat Mode Demo aktif.".to_string());
    }
    let google_event_id: Option<String> = {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        if !also_delete_remote {
            conn.execute("DELETE FROM calendar_events WHERE id = $1;", [id])
                .map_err(|err| format!("Gagal menghapus agenda kalender: {err}"))?;
            return Ok(());
        }
        let gid = conn
            .query_row(
                "SELECT google_event_id FROM calendar_events WHERE id = $1;",
                [id],
                |r| r.get::<_, Option<String>>(0),
            )
            .ok()
            .flatten();
        delete_calendar_event_on_conn(conn, id)?;
        gid
    };

    if let Some(eid) = google_event_id.filter(|s| !s.trim().is_empty()) {
        let row = {
            let guard = db_state.lock_conn()?;
            let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
            read_integration_row(conn)?
        };
        if row.connected
            && let Ok(cfg) = resolve_calendar_oauth_config(&row, app_dir).await
            && let Ok(client) = build_http_client(15)
            && let Ok(token) = ensure_calendar_access_token(db_state, &client, &cfg, &row).await
        {
            let cal_id = if row.calendar_id.trim().is_empty() {
                "primary"
            } else {
                row.calendar_id.trim()
            };
            let encoded_cal_id: String =
                url::form_urlencoded::byte_serialize(cal_id.as_bytes()).collect();
            if delete_single_google_event(&client, &token, &encoded_cal_id, &eid)
                .await
                .is_ok()
            {
                let guard = db_state.lock_conn()?;
                if let Some(conn) = guard.as_ref() {
                    let _ = conn.execute("DELETE FROM calendar_events WHERE id = $1;", [id]);
                }
            }
        }
    }
    Ok(())
}

pub async fn sync_google_calendar_now(
    db_state: &DbState,
    app_dir: &Path,
    tz_offset_minutes: Option<i32>,
) -> Result<CalendarSyncResult, String> {
    if db_state.is_demo_mode() {
        return Err("Sinkronisasi Google Calendar dinonaktifkan saat Mode Demo aktif.".to_string());
    }
    let row = {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        read_integration_row(conn)?
    };
    let tz = tz_offset_minutes.unwrap_or(420);

    if row.mode == "ical_link" && (!row.connected || row.oauth_tokens_enc.trim().is_empty()) {
        return sync_ical_feed(db_state, app_dir, None, Some(tz)).await;
    }

    let cfg = resolve_calendar_oauth_config(&row, app_dir).await?;
    let client = build_http_client(30)?;
    let access_token = ensure_calendar_access_token(db_state, &client, &cfg, &row).await?;
    let cal_id = if row.calendar_id.trim().is_empty() {
        "primary"
    } else {
        row.calendar_id.trim()
    };
    let encoded_cal_id: String = url::form_urlencoded::byte_serialize(cal_id.as_bytes()).collect();

    struct PendingCalendarRow {
        id: i64,
        title: String,
        description: String,
        location: String,
        start_at: String,
        end_at: String,
        all_day: bool,
        google_event_id: Option<String>,
    }
    struct PendingRplRow {
        id: i64,
        target_class: String,
        topic: String,
        komponen_pop: String,
        domain: String,
        purpose: String,
        plan_date: String,
        start_time: Option<String>,
        end_time: Option<String>,
        google_event_id: Option<String>,
    }

    let (pending_cal, pending_delete, pending_rpl, pending_rpl_delete) = {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;

        let mut c_stmt = conn
            .prepare(
                "SELECT id, title, description, location, start_at, end_at, all_day, google_event_id
                 FROM calendar_events
                 WHERE status <> 'deleted'
                   AND source_table NOT IN ('google_calendar', 'google_ical')
                   AND (sync_status IN ('pending_push', 'error') OR google_event_id IS NULL);",
            )
            .map_err(|err| format!("Gagal menyiapkan antrean dorong kalender: {err}"))?;
        let pending_cal = c_stmt
            .query_map([], |r| {
                Ok(PendingCalendarRow {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    description: r.get(2)?,
                    location: r.get(3)?,
                    start_at: r.get(4)?,
                    end_at: r.get(5)?,
                    all_day: r.get::<_, i64>(6)? != 0,
                    google_event_id: r.get(7)?,
                })
            })
            .map_err(|err| format!("Gagal membaca antrean dorong kalender: {err}"))?
            .filter_map(Result::ok)
            .collect::<Vec<_>>();

        let mut d_stmt = conn
            .prepare(
                "SELECT id, google_event_id FROM calendar_events
                 WHERE status = 'deleted' OR sync_status = 'pending_delete';",
            )
            .map_err(|err| format!("Gagal menyiapkan antrean hapus Google Calendar: {err}"))?;
        let pending_delete = d_stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?)))
            .map_err(|err| format!("Gagal membaca antrean hapus Google Calendar: {err}"))?
            .filter_map(Result::ok)
            .collect::<Vec<_>>();

        let mut r_stmt = conn
            .prepare(
                "SELECT id, target_class, topic, komponen_pop, service_domain, purpose,
                        tanggal_rencana, waktu_mulai, waktu_selesai, google_event_id
                 FROM rpl_documents
                 WHERE trim(coalesce(tanggal_rencana, '')) <> ''
                   AND coalesce(status, '') <> 'draft'
                   AND (google_event_id IS NULL OR trim(coalesce(last_synced_at, '')) = '');",
            )
            .map_err(|err| format!("Gagal menyiapkan antrean dorong RPL: {err}"))?;
        let pending_rpl = r_stmt
            .query_map([], |r| {
                Ok(PendingRplRow {
                    id: r.get(0)?,
                    target_class: r.get(1)?,
                    topic: r.get(2)?,
                    komponen_pop: r.get(3)?,
                    domain: r.get(4)?,
                    purpose: r.get(5)?,
                    plan_date: r.get(6)?,
                    start_time: r.get(7)?,
                    end_time: r.get(8)?,
                    google_event_id: r.get(9)?,
                })
            })
            .map_err(|err| format!("Gagal membaca antrean dorong RPL: {err}"))?
            .filter_map(Result::ok)
            .collect::<Vec<_>>();

        let mut rd_stmt = conn
            .prepare(
                "SELECT id, google_event_id
                 FROM rpl_documents
                 WHERE trim(coalesce(google_event_id, '')) <> ''
                   AND (trim(coalesce(tanggal_rencana, '')) = '' OR coalesce(status, '') = 'draft');",
            )
            .map_err(|err| format!("Gagal menyiapkan antrean hapus RPL Google Calendar: {err}"))?;
        let pending_rpl_delete = rd_stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
            .map_err(|err| format!("Gagal membaca antrean hapus RPL Google Calendar: {err}"))?
            .filter_map(Result::ok)
            .collect::<Vec<_>>();

        (pending_cal, pending_delete, pending_rpl, pending_rpl_delete)
    };

    let mut pushed_count = 0usize;
    let mut error_count = 0usize;
    let mut last_error = String::new();
    let synced_at = format_utc_iso(now_unix_secs());

    for (del_id, maybe_gid) in pending_delete {
        if let Some(eid) = maybe_gid.filter(|s| !s.trim().is_empty()) {
            match delete_single_google_event(&client, &access_token, &encoded_cal_id, &eid).await {
                Ok(()) => {
                    let guard = db_state.lock_conn()?;
                    if let Some(conn) = guard.as_ref() {
                        let _ = conn.execute("DELETE FROM calendar_events WHERE id = $1;", [del_id]);
                    }
                    pushed_count += 1;
                }
                Err(err) => {
                    error_count += 1;
                    last_error = err;
                }
            }
        } else {
            let guard = db_state.lock_conn()?;
            if let Some(conn) = guard.as_ref() {
                let _ = conn.execute("DELETE FROM calendar_events WHERE id = $1;", [del_id]);
            }
        }
    }

    let (rpl_del_ok, rpl_del_err, rpl_del_msg) = sync_pending_rpl_deletes_at(
        db_state,
        &client,
        GOOGLE_CALENDAR_API_BASE,
        &access_token,
        &encoded_cal_id,
        &pending_rpl_delete,
    )
    .await?;
    pushed_count += rpl_del_ok;
    error_count += rpl_del_err;
    if !rpl_del_msg.is_empty() {
        last_error = rpl_del_msg;
    }

    for ev in pending_cal {
        let payload = to_google_event_payload(
            &ev.title,
            &ev.description,
            &ev.location,
            &ev.start_at,
            &ev.end_at,
            ev.all_day,
            tz,
        );
        match push_single_google_event(
            &client,
            &access_token,
            &encoded_cal_id,
            ev.google_event_id.as_deref(),
            &payload,
        )
        .await
        {
            Ok(gid) => {
                let guard = db_state.lock_conn()?;
                if let Some(conn) = guard.as_ref() {
                    let _ = conn.execute(
                        "UPDATE calendar_events SET google_event_id = $1, sync_status = 'synced', updated_at = datetime('now') WHERE id = $2;",
                        params![gid, ev.id],
                    );
                }
                pushed_count += 1;
            }
            Err(err) => {
                error_count += 1;
                last_error = err;
                let guard = db_state.lock_conn()?;
                if let Some(conn) = guard.as_ref() {
                    let _ = conn.execute(
                        "UPDATE calendar_events SET sync_status = 'error' WHERE id = $1;",
                        [ev.id],
                    );
                }
            }
        }
    }

    for rpl in pending_rpl {
        let (start_at, end_at, all_day) = build_rpl_time_bounds(
            &rpl.plan_date,
            rpl.start_time.as_deref(),
            rpl.end_time.as_deref(),
        );
        let payload = to_google_event_payload(
            &format!("[RPL {}] {}", rpl.target_class, rpl.topic),
            &format!(
                "{} • Bidang {}\n{}",
                rpl.komponen_pop, rpl.domain, rpl.purpose
            ),
            &format!("Kelas {}", rpl.target_class),
            &start_at,
            &end_at,
            all_day,
            tz,
        );
        match push_single_google_event(
            &client,
            &access_token,
            &encoded_cal_id,
            rpl.google_event_id.as_deref(),
            &payload,
        )
        .await
        {
            Ok(gid) => {
                let guard = db_state.lock_conn()?;
                if let Some(conn) = guard.as_ref() {
                    let _ = conn.execute(
                        "UPDATE rpl_documents SET google_event_id = $1, last_synced_at = $2 WHERE id = $3;",
                        params![gid, synced_at, rpl.id],
                    );
                }
                pushed_count += 1;
            }
            Err(err) => {
                error_count += 1;
                last_error = err;
            }
        }
    }

    // Pull agenda dari Google Calendar (-60 hari s.d. +365 hari) dengan paginasi nextPageToken
    let now_s = now_unix_secs();
    let time_min = format_utc_iso(now_s.saturating_sub(60 * 86_400));
    let time_max = format_utc_iso(now_s.saturating_add(365 * 86_400));
    let list_url = format!("{GOOGLE_CALENDAR_API_BASE}/{encoded_cal_id}/events");
    let mut all_remote_items: Vec<GoogleEventRaw> = Vec::new();
    let mut page_token: Option<String> = None;

    for _ in 0..MAX_GCAL_PAGES {
        let mut query_params = vec![
            ("singleEvents", "true".to_string()),
            ("maxResults", "250".to_string()),
            ("timeMin", time_min.clone()),
            ("timeMax", time_max.clone()),
        ];
        if let Some(ref token) = page_token {
            query_params.push(("pageToken", token.clone()));
        }

        let pull_resp = client
            .get(&list_url)
            .query(&query_params)
            .header(AUTHORIZATION, format!("Bearer {}", *access_token))
            .send()
            .await
            .map_err(|_| "Gagal menarik daftar agenda dari Google Calendar.".to_string())?;

        if !pull_resp.status().is_success() {
            let err_msg = format!(
                "Google Calendar menolak pembacaan agenda (HTTP {}).",
                pull_resp.status().as_u16()
            );
            let guard = db_state.lock_conn()?;
            if let Some(conn) = guard.as_ref() {
                let _ = conn.execute(
                    "UPDATE calendar_integrations SET last_sync_error = $1, updated_at = datetime('now') WHERE id = 1;",
                    [&err_msg],
                );
            }
            return Err(err_msg);
        }

        let body = read_response_text_capped(
            pull_resp,
            MAX_ICAL_FEED_BYTES,
            "Gagal membaca daftar agenda Google Calendar.",
            "Respons daftar agenda Google Calendar melebihi batas ukuran 5 MB.",
        )
        .await?;
        let list_json: GoogleEventListResp = serde_json::from_str(&body)
            .map_err(|_| "Format daftar agenda Google Calendar tidak valid.".to_string())?;

        if let Some(mut items) = list_json.items {
            all_remote_items.append(&mut items);
        }
        match list_json.next_page_token.filter(|s| !s.trim().is_empty()) {
            Some(next) => page_token = Some(next),
            None => break,
        }
    }

    let (pulled_inserted, pulled_updated, final_status) = {
        let guard = db_state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;

        let mut known_local_gids = HashSet::new();
        if let Ok(mut s1) = conn.prepare(
            "SELECT google_event_id FROM rpl_documents WHERE trim(coalesce(google_event_id, '')) <> '';",
        ) && let Ok(mut rows) = s1.query([])
        {
            while let Ok(Some(r)) = rows.next() {
                if let Ok(g) = r.get::<_, String>(0) {
                    known_local_gids.insert(g);
                }
            }
        }
        if let Ok(mut s2) = conn.prepare(
            "SELECT google_event_id FROM calendar_events
             WHERE source_table NOT IN ('google_calendar', 'google_ical')
               AND trim(coalesce(google_event_id, '')) <> '';",
        ) && let Ok(mut rows) = s2.query([])
        {
            while let Ok(Some(r)) = rows.next() {
                if let Ok(g) = r.get::<_, String>(0) {
                    known_local_gids.insert(g);
                }
            }
        }

        let mut remote_events = Vec::new();
        for ev in all_remote_items {
            if ev.status.as_deref() == Some("cancelled") || known_local_gids.contains(&ev.id) {
                continue;
            }
            let Some(ref start_dt) = ev.start else {
                continue;
            };
            let (start_at, all_day) = google_dt_to_local(start_dt, tz);
            if start_at.is_empty() {
                continue;
            }
            let mut end_at = ev
                .end
                .as_ref()
                .map(|dt| google_dt_to_local(dt, tz).0)
                .unwrap_or_else(|| start_at.clone());
            if all_day
                && !end_at.is_empty()
                && end_at > start_at
                && let Some(inc) = shift_ymd_days(&end_at, -1)
                && inc >= start_at
            {
                end_at = inc;
            }
            remote_events.push(ParsedIcsEvent {
                uid: ev.id,
                title: ev
                    .summary
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "(Agenda Google Calendar)".to_string()),
                description: ev.description.unwrap_or_default(),
                location: ev.location.unwrap_or_default(),
                start_at,
                end_at,
                all_day,
                status: "terjadwal".to_string(),
            });
        }

        let (ins, upd) = upsert_external_events_on_conn(
            conn,
            "google_calendar",
            "gcal:",
            &remote_events,
            true,
        )?;

        conn.execute(
            "UPDATE calendar_integrations
             SET last_sync_at = $1, last_sync_error = $2, updated_at = datetime('now')
             WHERE id = 1;",
            params![synced_at, last_error],
        )
        .map_err(|err| format!("Gagal menyimpan status sinkronisasi Google Calendar: {err}"))?;

        let st = get_calendar_integration_status_on_conn(conn, app_dir)?;
        (ins, upd, st)
    };

    Ok(CalendarSyncResult {
        pushed_count,
        pulled_inserted,
        pulled_updated,
        error_count,
        synced_at,
        message: if error_count > 0 {
            format!(
                "Sinkronisasi selesai sebagian: {pushed_count} terkirim, {pulled_inserted} baru, {pulled_updated} diperbarui ({error_count} gagal)."
            )
        } else {
            format!(
                "Sinkronisasi Google Calendar selesai ({pushed_count} terkirim, {pulled_inserted} agenda baru, {pulled_updated} diperbarui)."
            )
        },
        status: final_status,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{DbPaths, setup_pin_with_paths};

    struct TempDirGuard(std::path::PathBuf);
    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let unique = format!(
                "sigurubk_cal_test_{label}_{}_{}",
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

    #[test]
    fn rpl_tracker_stats_and_unified_calendar_aggregate_all_sources() {
        let dir = TempDirGuard::new("tracker_cal");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "123456".to_string()).unwrap();
        let conn = slot.as_ref().unwrap();

        conn.execute(
            "INSERT INTO students (nisn, full_name, class_name, status) VALUES ('111', 'Budi Santoso', 'X-A', 'Aktif');",
            [],
        )
        .unwrap();
        let sid = conn.last_insert_rowid();

        conn.execute(
            "INSERT INTO rpl_documents (
                academic_year, semester, target_class, service_component, service_domain,
                topic, skkpd_goal, method, media
             ) VALUES ('2026/2027', 'Ganjil', 'X-A', 'Perencanaan Individual', 'Karier', 'Eksplorasi Karir', 'Wawasan Kesiapan Karir', 'Diskusi', 'Slide');",
            [],
        )
        .unwrap();
        let rpl_id = conn.last_insert_rowid();

        let updated = update_rpl_tracker_on_conn(
            conn,
            UpdateRplTrackerInput {
                id: rpl_id,
                status: "terjadwal".to_string(),
                tanggal_rencana: Some("2026-12-03".to_string()),
                waktu_mulai: Some("08:00".to_string()),
                waktu_selesai: Some("08:45".to_string()),
                tanggal_realisasi: None,
                catatan_evaluasi: Some("Siap dilaksanakan minggu pertama".to_string()),
                semester: None,
                komponen_pop: Some("Peminatan & Perencanaan Individual".to_string()),
            },
        )
        .unwrap();
        assert_eq!(updated.status, "terjadwal");
        assert_eq!(updated.komponen_pop, "Peminatan & Perencanaan Individual");

        conn.execute(
            "INSERT INTO counseling_records (student_id, session_date, session_number, service_type, summary, next_session_date)
             VALUES ($1, '2026-12-01', 1, 'Individu', 'Konseling awal', '2026-12-08');",
            [sid],
        )
        .unwrap();

        upsert_calendar_event_on_conn(
            conn,
            UpsertCalendarEventInput {
                id: None,
                title: "Asesmen AKPD Kelas X-A".to_string(),
                description: Some("Pelaksanaan AKPD serentak".to_string()),
                category: Some("asesmen".to_string()),
                source_table: None,
                source_id: None,
                start_at: "2026-12-05T09:00:00".to_string(),
                end_at: Some("2026-12-05T10:30:00".to_string()),
                all_day: Some(false),
                location: Some("Lab Komputer".to_string()),
                status: Some("terjadwal".to_string()),
            },
        )
        .unwrap();

        let stats_before = get_rpl_tracker_stats_on_conn(conn, &RplTrackerFilter::default()).unwrap();
        assert_eq!(stats_before.total, 1);
        assert_eq!(stats_before.terjadwal, 1);
        assert_eq!(stats_before.completion_percent, 0.0);

        update_rpl_tracker_on_conn(
            conn,
            UpdateRplTrackerInput {
                id: rpl_id,
                status: "terlaksana".to_string(),
                tanggal_rencana: Some("2026-12-03".to_string()),
                waktu_mulai: Some("08:00".to_string()),
                waktu_selesai: Some("08:45".to_string()),
                tanggal_realisasi: Some("2026-12-03".to_string()),
                catatan_evaluasi: Some("Siswa antusias".to_string()),
                semester: None,
                komponen_pop: None,
            },
        )
        .unwrap();

        let stats_after = get_rpl_tracker_stats_on_conn(conn, &RplTrackerFilter::default()).unwrap();
        assert_eq!(stats_after.terlaksana, 1);
        assert_eq!(stats_after.completion_percent, 100.0);

        let unified = list_unified_calendar_events_on_conn(conn, None, None).unwrap();
        assert!(unified.iter().any(|e| e.category == "rpl" && e.source_id == Some(rpl_id)));
        assert!(unified.iter().any(|e| e.category == "layanan" && e.uid_key.starts_with("counseling_next:")));
        assert!(unified.iter().any(|e| e.category == "asesmen" && e.title.contains("AKPD")));
    }

    #[test]
    fn ics_export_and_parse_roundtrips_with_folded_lines_and_utc_z() {
        let items = vec![
            CalendarScheduleItem {
                uid_key: "rpl:1".to_string(),
                id: None,
                title: "Layanan Klasikal: Disiplin & Manajemen Waktu, Semester Ganjil".to_string(),
                description: "Baris 1\nBaris 2; detail penting".to_string(),
                category: "rpl".to_string(),
                source_table: "rpl_documents".to_string(),
                source_id: Some(1),
                start_at: "2026-12-10T08:00:00".to_string(),
                end_at: "2026-12-10T08:45:00".to_string(),
                all_day: false,
                location: "Kelas X-1".to_string(),
                status: "terjadwal".to_string(),
                google_event_id: None,
                sync_status: "local_only".to_string(),
                updated_at: "".to_string(),
                is_external_google: false,
                meta_badge: "RPL".to_string(),
            },
            CalendarScheduleItem {
                uid_key: "event:2".to_string(),
                id: Some(2),
                title: "Rapat Tim BK".to_string(),
                description: "".to_string(),
                category: "umum".to_string(),
                source_table: "calendar_events".to_string(),
                source_id: None,
                start_at: "2026-12-11".to_string(),
                end_at: "2026-12-11".to_string(),
                all_day: true,
                location: "Ruang Guru".to_string(),
                status: "terjadwal".to_string(),
                google_event_id: None,
                sync_status: "local_only".to_string(),
                updated_at: "".to_string(),
                is_external_google: false,
                meta_badge: "Agenda BK".to_string(),
            },
        ];

        let ics = build_ics_document("SMA N 1 Nusantara", &items);
        let parsed = parse_ics_events(&ics, 420).unwrap();
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].title, items[0].title);
        assert_eq!(parsed[0].description, items[0].description);
        assert_eq!(parsed[0].start_at, "2026-12-10T08:00:00");
        assert!(!parsed[0].all_day);
        assert!(parsed[1].all_day);
        assert_eq!(parsed[1].start_at, "2026-12-11");
        assert_eq!(parsed[1].end_at, "2026-12-11");

        // Uji konversi UTC 'Z' ke WIB (+07:00) dan unfolding spasi
        let external_ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:gcal-123\r\nDTSTART:20261215T010000Z\r\nDTEND:20261215T023000Z\r\nSUMMARY:Koordinasi\r\n  BK Sekolah\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let ext_parsed = parse_ics_events(external_ics, 420).unwrap();
        assert_eq!(ext_parsed.len(), 1);
        assert_eq!(ext_parsed[0].start_at, "2026-12-15T08:00:00");
        assert_eq!(ext_parsed[0].end_at, "2026-12-15T09:30:00");
        assert_eq!(ext_parsed[0].title, "Koordinasi BK Sekolah");
    }

    #[test]
    fn google_credential_json_parser_supports_installed_web_and_flat_formats() {
        let installed = r#"{"installed":{"client_id":"cid-1.apps.googleusercontent.com","client_secret":"sec-1"}}"#;
        let parsed_i = parse_google_credential_json(installed).unwrap();
        assert_eq!(parsed_i.client_id, "cid-1.apps.googleusercontent.com");
        assert_eq!(parsed_i.client_secret.as_deref(), Some("sec-1"));

        let web = r#"{"web":{"client_id":"cid-2.apps.googleusercontent.com"}}"#;
        let parsed_w = parse_google_credential_json(web).unwrap();
        assert_eq!(parsed_w.client_id, "cid-2.apps.googleusercontent.com");
        assert_eq!(parsed_w.client_secret, None);

        assert!(parse_google_credential_json(r#"{"foo":"bar"}"#).is_err());
        assert!(validate_remote_https_url("http://evil.example/cred.json", false).is_err());
        assert!(validate_remote_https_url("https://calendar.google.com/calendar/ical/abc/basic.ics", true).is_ok());
    }

    #[test]
    fn validate_remote_https_url_blocks_loopback_link_local_and_private_ips() {
        for blocked in [
            "https://localhost/cred.json",
            "https://sub.localhost/cred.json",
            "https://intranet.local/cal.ics",
            "https://svc.internal/cred.json",
            "https://metadata/cred.json",
            "https://127.0.0.1/cred.json",
            "http://127.0.5.1/cal.ics",
            "https://169.254.169.254/latest/meta-data",
            "https://10.0.0.5/cred.json",
            "https://172.16.0.1/cred.json",
            "https://172.31.255.10/cred.json",
            "https://192.168.1.10/cred.json",
            "https://100.64.0.1/cred.json",
            "https://0.0.0.0/cred.json",
            "https://[::1]/cred.json",
            "https://[::ffff:127.0.0.1]/cred.json",
            "https://[fe80::1]/cred.json",
            "https://[fc00::1]/cred.json",
            "https://user:pass@calendar.google.com/cred.json",
        ] {
            assert!(
                validate_remote_https_url(blocked, true).is_err(),
                "SSRF URL harus ditolak: {blocked}"
            );
        }

        assert!(validate_remote_https_url("https://172.32.0.1/cal.ics", true).is_ok());
    }

    #[test]
    fn calendar_integration_encrypts_secrets_with_dpapi_and_migrates_legacy_plaintext() {
        let dir = TempDirGuard::new("dpapi_migrate");
        let paths = DbPaths::from_dir(&dir.0);
        let db_state = DbState::new();
        {
            let mut slot = db_state.lock_conn().unwrap();
            setup_pin_with_paths(&mut slot, &paths, "123456".to_string()).unwrap();
        }

        let status = tauri::async_runtime::block_on(save_calendar_integration(
            &db_state,
            &dir.0,
            SaveCalendarIntegrationInput {
                mode: "oauth_credential".to_string(),
                credential_source: Some("manual".to_string()),
                credential_url: None,
                credential_json: None,
                client_id: Some("cid-test.apps.googleusercontent.com".to_string()),
                client_secret: Some("super-secret-value".to_string()),
                clear_client_secret: None,
                calendar_id: Some("primary".to_string()),
                ical_url: None,
                auto_sync_enabled: Some(true),
            },
        ))
        .unwrap();
        assert!(status.has_client_secret);

        let guard = db_state.lock_conn().unwrap();
        let conn = guard.as_ref().unwrap();
        let stored_secret: String = conn
            .query_row(
                "SELECT client_secret FROM calendar_integrations WHERE id = 1;",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(stored_secret.starts_with(DPAPI_VALUE_PREFIX));
        assert_ne!(stored_secret, "super-secret-value");

        // Simulasikan baris lama yang masih plaintext lalu pastikan termigrasi saat dibaca
        let legacy_json = r#"{"installed":{"client_id":"cid-old","client_secret":"json-sec"}}"#;
        conn.execute(
            "UPDATE calendar_integrations SET credential_json = $1, client_secret = $2 WHERE id = 1;",
            params![legacy_json, "legacy-secret-123"],
        )
        .unwrap();

        let row = read_integration_row(conn).unwrap();
        assert_eq!(row.client_secret, "legacy-secret-123");
        assert_eq!(row.credential_json, legacy_json);

        let (upgraded_json, upgraded_secret): (String, String) = conn
            .query_row(
                "SELECT credential_json, client_secret FROM calendar_integrations WHERE id = 1;",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert!(upgraded_json.starts_with(DPAPI_VALUE_PREFIX));
        assert!(upgraded_secret.starts_with(DPAPI_VALUE_PREFIX));
    }

    #[test]
    fn rpl_clearing_plan_date_or_draft_clears_google_event_id_and_syncs_delete() {
        let dir = TempDirGuard::new("rpl_clear_gid");
        let paths = DbPaths::from_dir(&dir.0);
        let db_state = DbState::new();
        {
            let mut slot = db_state.lock_conn().unwrap();
            setup_pin_with_paths(&mut slot, &paths, "123456".to_string()).unwrap();
            let conn = slot.as_ref().unwrap();
            conn.execute_batch(
                "INSERT INTO rpl_documents (
                    academic_year, semester, target_class, service_component, komponen_pop,
                    service_domain, topic, skkpd_goal, purpose, method, media, status,
                    tanggal_rencana, waktu_mulai, waktu_selesai, google_event_id, last_synced_at
                 ) VALUES
                 ('2025/2026', 'Ganjil', 'X-1', 'Layanan Klasikal', 'Layanan Dasar',
                  'Pribadi', 'Topik 1', 'Tujuan', 'Maksud', 'Diskusi', 'Slide', 'terjadwal',
                  '2026-12-20', '08:00', '08:45', 'gcal-rpl-1', '2026-12-01T00:00:00Z'),
                 ('2025/2026', 'Ganjil', 'X-2', 'Layanan Klasikal', 'Layanan Dasar',
                  'Sosial', 'Topik 2', 'Tujuan', 'Maksud', 'Diskusi', 'Slide', 'terjadwal',
                  '2026-12-21', '09:00', '09:45', 'gcal-rpl-2', '2026-12-01T00:00:00Z');",
            )
            .unwrap();

            // 1) Saat OAuth tidak aktif: mengosongkan tanggal_rencana langsung membersihkan google_event_id
            let updated_offline = update_rpl_tracker_on_conn(
                conn,
                UpdateRplTrackerInput {
                    id: 1,
                    semester: None,
                    komponen_pop: None,
                    status: "terjadwal".to_string(),
                    tanggal_rencana: None,
                    waktu_mulai: None,
                    waktu_selesai: None,
                    tanggal_realisasi: None,
                    catatan_evaluasi: None,
                },
            )
            .unwrap();
            assert_eq!(updated_offline.google_event_id, None);

            // 2) Saat OAuth aktif: ID event dipertahankan sampai sync menghapusnya di Google Calendar
            conn.execute(
                "UPDATE calendar_integrations
                 SET mode = 'oauth_credential', connected = 1, oauth_tokens_enc = 'dummy'
                 WHERE id = 1;",
                [],
            )
            .unwrap();
            conn.execute(
                "UPDATE rpl_documents SET tanggal_rencana = '2026-12-20', google_event_id = 'gcal-rpl-1' WHERE id = 1;",
                [],
            )
            .unwrap();

            let cleared_date = update_rpl_tracker_on_conn(
                conn,
                UpdateRplTrackerInput {
                    id: 1,
                    semester: None,
                    komponen_pop: None,
                    status: "terjadwal".to_string(),
                    tanggal_rencana: None,
                    waktu_mulai: None,
                    waktu_selesai: None,
                    tanggal_realisasi: None,
                    catatan_evaluasi: None,
                },
            )
            .unwrap();
            assert_eq!(cleared_date.google_event_id.as_deref(), Some("gcal-rpl-1"));

            let reverted_draft = update_rpl_tracker_on_conn(
                conn,
                UpdateRplTrackerInput {
                    id: 2,
                    semester: None,
                    komponen_pop: None,
                    status: "draft".to_string(),
                    tanggal_rencana: Some("2026-12-21".to_string()),
                    waktu_mulai: None,
                    waktu_selesai: None,
                    tanggal_realisasi: None,
                    catatan_evaluasi: None,
                },
            )
            .unwrap();
            assert_eq!(reverted_draft.google_event_id.as_deref(), Some("gcal-rpl-2"));
        }

        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let addr = server.server_addr().to_ip().unwrap();
        let api_base = format!("http://{}:{}/calendars", addr.ip(), addr.port());
        let handle = std::thread::spawn(move || {
            let mut paths_hit = Vec::new();
            for _ in 0..2 {
                let req = server.recv().unwrap();
                assert_eq!(req.method().as_str(), "DELETE");
                paths_hit.push(req.url().to_string());
                let _ = req.respond(tiny_http::Response::empty(204));
            }
            paths_hit
        });

        let pending = vec![
            (1i64, "gcal-rpl-1".to_string()),
            (2i64, "gcal-rpl-2".to_string()),
        ];
        let client = build_http_client(5).unwrap();
        let (deleted, errors, _) = tauri::async_runtime::block_on(sync_pending_rpl_deletes_at(
            &db_state, &client, &api_base, "tok", "primary", &pending,
        ))
        .unwrap();
        let hits = handle.join().unwrap();

        assert_eq!(deleted, 2);
        assert_eq!(errors, 0);
        assert!(hits.iter().any(|p| p == "/calendars/primary/events/gcal-rpl-1"));
        assert!(hits.iter().any(|p| p == "/calendars/primary/events/gcal-rpl-2"));

        let guard = db_state.lock_conn().unwrap();
        let conn = guard.as_ref().unwrap();
        let g1: Option<String> = conn
            .query_row("SELECT google_event_id FROM rpl_documents WHERE id = 1;", [], |r| r.get(0))
            .unwrap();
        let g2: Option<String> = conn
            .query_row("SELECT google_event_id FROM rpl_documents WHERE id = 2;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(g1, None);
        assert_eq!(g2, None);
    }

    #[test]
    fn connect_google_calendar_op_lock_blocks_concurrent_launch() {
        let dir = TempDirGuard::new("cal_op_lock");
        let db_state = DbState::new();
        let cal_state = CalendarState::new();
        let _busy = cal_state.op_lock.try_lock().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let err = tauri::async_runtime::block_on(connect_google_calendar(
            &cal_state,
            &db_state,
            &dir.0,
            stop,
            |_| Ok(()),
        ))
        .unwrap_err();
        assert!(err.contains("sedang berjalan"));
    }

    #[test]
    fn locked_db_rejects_fetch_credential_and_save_integration_before_network() {
        let dir = TempDirGuard::new("cal_locked");
        let locked_db = DbState::new();

        // URL sengaja invalid (HTTP) untuk membuktikan ensure_db_unlocked menolak SEBELUM validasi/fetch jaringan.
        let fetch_err = tauri::async_runtime::block_on(fetch_credential_json_from_url_when_unlocked(
            &locked_db,
            "http://127.0.0.1:9/cred.json",
        ))
        .unwrap_err();
        assert!(fetch_err.contains("terkunci"));

        let save_err = tauri::async_runtime::block_on(save_calendar_integration(
            &locked_db,
            &dir.0,
            SaveCalendarIntegrationInput {
                mode: "oauth_credential".to_string(),
                credential_source: Some("url".to_string()),
                credential_url: Some("http://127.0.0.1:9/cred.json".to_string()),
                credential_json: None,
                client_id: None,
                client_secret: None,
                clear_client_secret: None,
                calendar_id: None,
                ical_url: None,
                auto_sync_enabled: None,
            },
        ))
        .unwrap_err();
        assert!(save_err.contains("terkunci"));
    }
}
