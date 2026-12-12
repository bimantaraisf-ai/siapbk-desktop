use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::path::Path;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rightkit_db::rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};

use crate::backup::{format_utc_iso, now_unix_secs};
use crate::db::{
    DbState, ensure_default_counselor_if_empty_on_conn, generate_uuid_v4, lock_slot,
    normalize_birth_date_str, now_utc_iso, open_demo_sandbox_conn, sha256_hex_str,
    soft_delete_row, split_birth_place_date_str, validate_logo_data_url,
};
use crate::lan_server::LanServerState;
use crate::local_ai::ensure_db_unlocked;

pub const SERVICE_DOMAINS: [&str; 4] = ["Pribadi", "Sosial", "Belajar", "Karier"];
pub const SERVICE_COMPONENTS: [&str; 4] = [
    "Layanan Dasar",
    "Layanan Responsif",
    "Perencanaan Individual",
    "Dukungan Sistem",
];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BkJournalEntry {
    pub id: i64,
    pub tanggal: String,
    pub waktu_jp: String,
    pub bidang_layanan: String,
    pub komponen_layanan: String,
    pub jenis_kegiatan: String,
    pub sasaran: String,
    pub jumlah_peserta: i64,
    pub jumlah_laki: i64,
    pub jumlah_perempuan: i64,
    pub uraian_kegiatan: String,
    pub hasil_tindak_lanjut: String,
    pub source_type: String,
    pub source_id: Option<i64>,
    #[serde(default)]
    pub counselor_id: Option<String>,
    pub created_at: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkRplRealizedInput {
    pub rpl_id: i64,
    pub tanggal_realisasi: Option<String>,
    pub waktu_jp: Option<String>,
    pub jumlah_peserta: Option<i64>,
    pub jumlah_laki: Option<i64>,
    pub jumlah_perempuan: Option<i64>,
    pub hasil_tindak_lanjut: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceActivityBucket {
    pub key: String,
    pub label: String,
    pub target: usize,
    pub realisasi: usize,
    pub siswa_laki: i64,
    pub siswa_perempuan: i64,
    pub siswa_total: i64,
    pub persentase: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceActivityReport {
    pub mode: String,
    pub period_label: String,
    pub total_target: usize,
    pub total_realisasi: usize,
    pub total_siswa_laki: i64,
    pub total_siswa_perempuan: i64,
    pub total_siswa: i64,
    pub overall_persentase: f64,
    pub by_bidang: Vec<ServiceActivityBucket>,
    pub by_komponen: Vec<ServiceActivityBucket>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveBkEvaluationInput {
    pub id: Option<i64>,
    pub rpl_id: Option<i64>,
    pub judul_program: String,
    pub periode: String,
    pub tanggal_evaluasi: String,
    pub bidang_layanan: String,
    pub komponen_layanan: String,
    pub sasaran: String,
    pub proses_sintaks_json: String,
    pub proses_kesesuaian_waktu: i64,
    pub proses_kesesuaian_media: i64,
    pub proses_antusiasme_siswa: i64,
    pub proses_catatan: String,
    pub hasil_understanding_pct: f64,
    pub hasil_comfortable_pct: f64,
    pub hasil_action_pct: f64,
    pub hasil_catatan: String,
    pub analisis_hasil: String,
    pub rekomendasi_tindak_lanjut: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BkEvaluationEntry {
    pub id: i64,
    pub rpl_id: Option<i64>,
    pub judul_program: String,
    pub periode: String,
    pub tanggal_evaluasi: String,
    pub bidang_layanan: String,
    pub komponen_layanan: String,
    pub sasaran: String,
    pub proses_sintaks_json: String,
    pub proses_kesesuaian_waktu: i64,
    pub proses_kesesuaian_media: i64,
    pub proses_antusiasme_siswa: i64,
    pub proses_persentase: f64,
    pub proses_catatan: String,
    pub hasil_understanding_pct: f64,
    pub hasil_comfortable_pct: f64,
    pub hasil_action_pct: f64,
    pub hasil_ketuntasan_pct: f64,
    pub hasil_kategori: String,
    pub hasil_catatan: String,
    pub analisis_hasil: String,
    pub rekomendasi_tindak_lanjut: String,
    pub created_at: String,
    pub updated_at: String,
}

fn today_ymd_utc() -> String {
    format_utc_iso(now_unix_secs())[..10].to_string()
}

fn opt_trimmed(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

pub fn normalize_domain(raw: &str) -> &'static str {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.contains("sosial") {
        "Sosial"
    } else if lower.contains("belajar") {
        "Belajar"
    } else if lower.contains("karir") || lower.contains("karier") {
        "Karier"
    } else {
        "Pribadi"
    }
}

pub fn normalize_component_4(raw: &str) -> &'static str {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.contains("perencanaan") || lower.contains("peminatan") {
        "Perencanaan Individual"
    } else if lower.contains("responsif") {
        "Layanan Responsif"
    } else if lower.contains("dukungan") {
        "Dukungan Sistem"
    } else {
        "Layanan Dasar"
    }
}

pub fn infer_domain_from_text(raw: &str) -> &'static str {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("karier") || lower.contains("karir") || lower.contains("kuliah") || lower.contains("kerja") || lower.contains("jurusan") {
        "Karier"
    } else if lower.contains("belajar") || lower.contains("nilai") || lower.contains("tugas") || lower.contains("ujian") || lower.contains("akademik") {
        "Belajar"
    } else if lower.contains("sosial") || lower.contains("teman") || lower.contains("bully") || lower.contains("konflik") || lower.contains("keluarga") {
        "Sosial"
    } else {
        "Pribadi"
    }
}

fn count_class_gender(conn: &Connection, target_class: &str) -> (i64, i64) {
    let clean = target_class.trim();
    let is_all = clean.is_empty() || clean.eq_ignore_ascii_case("Semua Kelas");
    let res = if is_all {
        conn.query_row(
            "SELECT
                COALESCE(SUM(CASE WHEN upper(trim(gender)) = 'L' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN upper(trim(gender)) = 'P' THEN 1 ELSE 0 END), 0)
             FROM students WHERE deleted_at IS NULL AND lower(trim(status)) IN ('active', 'aktif');",
            [],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
        )
    } else {
        conn.query_row(
            "SELECT
                COALESCE(SUM(CASE WHEN upper(trim(gender)) = 'L' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN upper(trim(gender)) = 'P' THEN 1 ELSE 0 END), 0)
             FROM students WHERE deleted_at IS NULL AND lower(trim(status)) IN ('active', 'aktif') AND lower(trim(class_name)) = lower(trim($1));",
            [clean],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
        )
    };
    res.unwrap_or((0, 0))
}

fn read_journal_by_source(
    conn: &Connection,
    source_type: &str,
    source_id: i64,
) -> Result<BkJournalEntry, String> {
    conn.query_row(
        "SELECT id, tanggal, waktu_jp, bidang_layanan, komponen_layanan, jenis_kegiatan,
                sasaran, jumlah_peserta, jumlah_laki, jumlah_perempuan, uraian_kegiatan,
                hasil_tindak_lanjut, source_type, source_id, counselor_id, created_at
         FROM bk_journals
         WHERE deleted_at IS NULL AND source_type = $1 AND source_id = $2
         LIMIT 1;",
        params![source_type, source_id],
        |r| {
            Ok(BkJournalEntry {
                id: r.get(0)?,
                tanggal: r.get(1)?,
                waktu_jp: r.get(2)?,
                bidang_layanan: r.get(3)?,
                komponen_layanan: r.get(4)?,
                jenis_kegiatan: r.get(5)?,
                sasaran: r.get(6)?,
                jumlah_peserta: r.get(7)?,
                jumlah_laki: r.get(8)?,
                jumlah_perempuan: r.get(9)?,
                uraian_kegiatan: r.get(10)?,
                hasil_tindak_lanjut: r.get(11)?,
                source_type: r.get(12)?,
                source_id: r.get(13)?,
                counselor_id: r.get(14)?,
                created_at: r.get(15)?,
            })
        },
    )
    .map_err(|err| format!("Gagal membaca entri Jurnal BK hasil sinkronisasi: {err}"))
}

struct JournalUpsert<'a> {
    tanggal: &'a str,
    waktu_jp: &'a str,
    bidang_layanan: &'a str,
    komponen_layanan: &'a str,
    jenis_kegiatan: &'a str,
    sasaran: &'a str,
    jumlah_peserta: i64,
    jumlah_laki: i64,
    jumlah_perempuan: i64,
    uraian_kegiatan: &'a str,
    hasil_tindak_lanjut: &'a str,
    source_type: &'a str,
    source_id: i64,
    counselor_id: Option<&'a str>,
}

fn upsert_journal_source_on_conn(
    conn: &Connection,
    entry: JournalUpsert<'_>,
) -> Result<BkJournalEntry, String> {
    conn.execute(
        "INSERT INTO bk_journals (
            tanggal, waktu_jp, bidang_layanan, komponen_layanan, jenis_kegiatan,
            sasaran, jumlah_peserta, jumlah_laki, jumlah_perempuan,
            uraian_kegiatan, hasil_tindak_lanjut, source_type, source_id, counselor_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT(source_type, source_id)
         WHERE trim(source_type) <> '' AND source_type <> 'manual' AND source_id IS NOT NULL
         DO UPDATE SET
            tanggal = excluded.tanggal,
            waktu_jp = excluded.waktu_jp,
            bidang_layanan = excluded.bidang_layanan,
            komponen_layanan = excluded.komponen_layanan,
            jenis_kegiatan = excluded.jenis_kegiatan,
            sasaran = excluded.sasaran,
            jumlah_peserta = excluded.jumlah_peserta,
            jumlah_laki = excluded.jumlah_laki,
            jumlah_perempuan = excluded.jumlah_perempuan,
            uraian_kegiatan = excluded.uraian_kegiatan,
            hasil_tindak_lanjut = excluded.hasil_tindak_lanjut,
            counselor_id = COALESCE(excluded.counselor_id, bk_journals.counselor_id);",
        params![
            entry.tanggal,
            entry.waktu_jp,
            entry.bidang_layanan,
            entry.komponen_layanan,
            entry.jenis_kegiatan,
            entry.sasaran,
            entry.jumlah_peserta.max(0),
            entry.jumlah_laki.max(0),
            entry.jumlah_perempuan.max(0),
            entry.uraian_kegiatan,
            entry.hasil_tindak_lanjut,
            entry.source_type,
            entry.source_id,
            entry.counselor_id
        ],
    )
    .map_err(|err| format!("Gagal menyinkronkan kegiatan ke Jurnal BK: {err}"))?;

    read_journal_by_source(conn, entry.source_type, entry.source_id)
}

pub fn mark_rpl_realized_and_sync_journal_on_conn(
    conn: &Connection,
    input: MarkRplRealizedInput,
) -> Result<BkJournalEntry, String> {
    if input.rpl_id <= 0 {
        return Err("ID RPL tidak valid.".to_string());
    }
    let row = conn
        .query_row(
            "SELECT topic, target_class, service_domain, komponen_pop, service_component,
                    jenis_layanan, alokasi_waktu, tanggal_rencana, tanggal_realisasi,
                    tanggal_pelaksanaan, catatan_tindak_lanjut, catatan_evaluasi,
                    identifikasi_layanan, kegiatan_awal, inti_memahami, counselor_id
             FROM rpl_documents WHERE id = $1;",
            [input.rpl_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, Option<String>>(7)?.unwrap_or_default(),
                    r.get::<_, Option<String>>(8)?.unwrap_or_default(),
                    r.get::<_, String>(9)?,
                    r.get::<_, String>(10)?,
                    r.get::<_, Option<String>>(11)?.unwrap_or_default(),
                    r.get::<_, String>(12)?,
                    r.get::<_, String>(13)?,
                    r.get::<_, String>(14)?,
                    r.get::<_, Option<String>>(15).ok().flatten(),
                ))
            },
        )
        .map_err(|_| format!("Dokumen RPL #{} tidak ditemukan.", input.rpl_id))?;

    let (
        topic,
        target_class,
        service_domain,
        komponen_pop,
        service_component,
        jenis_layanan,
        alokasi_waktu,
        tanggal_rencana,
        tanggal_realisasi_cur,
        tanggal_pelaksanaan_cur,
        catatan_tindak_lanjut,
        catatan_evaluasi,
        identifikasi_layanan,
        kegiatan_awal,
        inti_memahami,
        counselor_id,
    ) = row;

    let realized_date = opt_trimmed(input.tanggal_realisasi)
        .or_else(|| opt_trimmed(Some(tanggal_realisasi_cur)))
        .or_else(|| opt_trimmed(Some(tanggal_pelaksanaan_cur)))
        .or_else(|| opt_trimmed(Some(tanggal_rencana)))
        .unwrap_or_else(today_ymd_utc);

    conn.execute(
        "UPDATE rpl_documents
         SET status = 'terlaksana',
             status_pelaksanaan = 'Terlaksana',
             tanggal_realisasi = $1,
             tanggal_pelaksanaan = $1,
             last_synced_at = ''
         WHERE id = $2;",
        params![realized_date, input.rpl_id],
    )
    .map_err(|err| format!("Gagal menandai RPL terlaksana: {err}"))?;

    let (auto_l, auto_p) = count_class_gender(conn, &target_class);
    let jumlah_laki = input.jumlah_laki.unwrap_or(auto_l).max(0);
    let jumlah_perempuan = input.jumlah_perempuan.unwrap_or(auto_p).max(0);
    let jumlah_peserta = input
        .jumlah_peserta
        .unwrap_or_else(|| jumlah_laki + jumlah_perempuan)
        .max(jumlah_laki + jumlah_perempuan);

    let comp_src = if komponen_pop.trim().is_empty() {
        &service_component
    } else {
        &komponen_pop
    };
    let komponen_layanan = normalize_component_4(comp_src);
    let bidang_layanan = normalize_domain(&service_domain);
    let waktu_jp = opt_trimmed(input.waktu_jp)
        .or_else(|| opt_trimmed(Some(alokasi_waktu)))
        .unwrap_or_else(|| "2 JP x @ 45 Menit".to_string());
    let jenis_lbl = if jenis_layanan.trim().is_empty() {
        "Bimbingan Klasikal"
    } else {
        jenis_layanan.trim()
    };
    let jenis_kegiatan = format!("{jenis_lbl}: {topic}");

    let uraian = if !identifikasi_layanan.trim().is_empty() {
        format!("Topik: {topic}. {}", identifikasi_layanan.trim())
    } else if !inti_memahami.trim().is_empty() {
        format!("Topik: {topic}. {}", inti_memahami.trim())
    } else if !kegiatan_awal.trim().is_empty() {
        format!("Topik: {topic}. {}", kegiatan_awal.trim())
    } else {
        format!("Pelaksanaan layanan RPL Deep Learning topik \"{topic}\" pada sasaran {target_class}.")
    };

    let tindak_lanjut = opt_trimmed(input.hasil_tindak_lanjut)
        .or_else(|| opt_trimmed(Some(catatan_tindak_lanjut)))
        .or_else(|| opt_trimmed(Some(catatan_evaluasi)))
        .unwrap_or_else(|| "Layanan terlaksana sesuai RPL Deep Learning.".to_string());

    upsert_journal_source_on_conn(
        conn,
        JournalUpsert {
            tanggal: &realized_date,
            waktu_jp: &waktu_jp,
            bidang_layanan,
            komponen_layanan,
            jenis_kegiatan: &jenis_kegiatan,
            sasaran: &target_class,
            jumlah_peserta,
            jumlah_laki,
            jumlah_perempuan,
            uraian_kegiatan: &uraian,
            hasil_tindak_lanjut: &tindak_lanjut,
            source_type: "rpl",
            source_id: input.rpl_id,
            counselor_id: counselor_id.as_deref(),
        },
    )
}

pub fn sync_rpl_to_journal_if_realized_on_conn(
    conn: &Connection,
    rpl_id: i64,
) -> Result<Option<BkJournalEntry>, String> {
    let status: Option<String> = conn
        .query_row(
            "SELECT status FROM rpl_documents WHERE id = $1;",
            [rpl_id],
            |r| r.get(0),
        )
        .ok();
    if status.as_deref() == Some("terlaksana") {
        let entry = mark_rpl_realized_and_sync_journal_on_conn(
            conn,
            MarkRplRealizedInput {
                rpl_id,
                tanggal_realisasi: None,
                waktu_jp: None,
                jumlah_peserta: None,
                jumlah_laki: None,
                jumlah_perempuan: None,
                hasil_tindak_lanjut: None,
            },
        )?;
        Ok(Some(entry))
    } else {
        Ok(None)
    }
}

pub fn sync_counseling_to_journal_on_conn(
    conn: &Connection,
    counseling_id: i64,
) -> Result<BkJournalEntry, String> {
    if counseling_id <= 0 {
        return Err("ID layanan konseling tidak valid.".to_string());
    }
    let row = conn
        .query_row(
            "SELECT c.session_date, c.service_type, c.symptoms, c.diagnosis, c.summary, c.follow_up_plan,
                    COALESCE(s.full_name, 'Konseli'), COALESCE(s.class_name, ''), COALESCE(s.gender, 'L'),
                    c.counselor_id
             FROM counseling_records c
             LEFT JOIN students s ON s.id = c.student_id
             WHERE c.id = $1;",
            [counseling_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, Option<String>>(9).ok().flatten(),
                ))
            },
        )
        .map_err(|_| format!("Rekam konseling #{counseling_id} tidak ditemukan."))?;

    let (
        session_date,
        service_type,
        symptoms,
        diagnosis,
        summary,
        follow_up_plan,
        student_name,
        class_name,
        gender,
        counselor_id,
    ) = row;

    let combined_text = format!("{symptoms} {diagnosis} {summary}");
    let bidang = infer_domain_from_text(&combined_text);
    let is_female = gender.trim().eq_ignore_ascii_case("P");
    let (l, p) = if is_female { (0, 1) } else { (1, 0) };
    let sasaran = if class_name.trim().is_empty() {
        student_name
    } else {
        format!("{student_name} ({class_name})")
    };
    let jenis_kegiatan = format!("Konseling {service_type}");
    let uraian = if !summary.trim().is_empty() {
        summary.trim().to_string()
    } else if !symptoms.trim().is_empty() {
        symptoms.trim().to_string()
    } else {
        format!("Pelaksanaan layanan {jenis_kegiatan}")
    };
    let hasil = if !follow_up_plan.trim().is_empty() {
        follow_up_plan.trim().to_string()
    } else {
        "Sesi konseling terlaksana dan dicatat rahasia.".to_string()
    };

    upsert_journal_source_on_conn(
        conn,
        JournalUpsert {
            tanggal: &session_date,
            waktu_jp: "1 JP (45 Menit)",
            bidang_layanan: bidang,
            komponen_layanan: "Layanan Responsif",
            jenis_kegiatan: &jenis_kegiatan,
            sasaran: &sasaran,
            jumlah_peserta: 1,
            jumlah_laki: l,
            jumlah_perempuan: p,
            uraian_kegiatan: &uraian,
            hasil_tindak_lanjut: &hasil,
            source_type: "counseling",
            source_id: counseling_id,
            counselor_id: counselor_id.as_deref(),
        },
    )
}

fn date_matches_period(
    date_str: &str,
    mode: &str,
    month_key: &str,
    academic_year: &str,
) -> bool {
    let trimmed = date_str.trim();
    if mode == "Bulanan" {
        return !month_key.trim().is_empty() && trimmed.starts_with(month_key.trim());
    }
    let parts: Vec<i32> = academic_year
        .split('/')
        .filter_map(|p| p.trim().parse::<i32>().ok())
        .collect();
    if parts.len() != 2 || trimmed.len() < 7 {
        return true;
    }
    let (start_y, end_y) = (parts[0], parts[1]);
    let Ok(y) = trimmed[0..4].parse::<i32>() else {
        return true;
    };
    let Ok(m) = trimmed[5..7].parse::<u32>() else {
        return true;
    };
    match mode {
        "Semester Ganjil" => y == start_y && (7..=12).contains(&m),
        "Semester Genap" => y == end_y && (1..=6).contains(&m),
        _ => (y == start_y && (7..=12).contains(&m)) || (y == end_y && (1..=6).contains(&m)),
    }
}

fn round_one_decimal(num: usize, den: usize) -> f64 {
    if den == 0 {
        return 0.0;
    }
    ((num as f64 / den as f64) * 1000.0).round() / 10.0
}

pub fn aggregate_service_activity_report_on_conn(
    conn: &Connection,
    mode: &str,
    month_key: Option<&str>,
    academic_year: Option<&str>,
    semester: Option<&str>,
) -> Result<ServiceActivityReport, String> {
    let norm_mode = match mode.trim() {
        "Bulanan" => "Bulanan",
        "Semester Ganjil" => "Semester Ganjil",
        "Semester Genap" => "Semester Genap",
        "Semesteran" => {
            if semester.unwrap_or("Ganjil").eq_ignore_ascii_case("Genap") {
                "Semester Genap"
            } else {
                "Semester Ganjil"
            }
        }
        _ => "Tahun Pelajaran",
    };
    let month_k = month_key.unwrap_or("").trim();
    let acad_y = academic_year.unwrap_or("2026/2027").trim();

    #[derive(Default, Clone)]
    struct Acc {
        target: usize,
        realisasi: usize,
        l: i64,
        p: i64,
        total: i64,
    }
    let mut by_dom: HashMap<&'static str, Acc> = SERVICE_DOMAINS
        .iter()
        .map(|&d| (d, Acc::default()))
        .collect();
    let mut by_comp: HashMap<&'static str, Acc> = SERVICE_COMPONENTS
        .iter()
        .map(|&c| (c, Acc::default()))
        .collect();

    let mut seen_rpl_ids: HashSet<i64> = HashSet::new();
    let mut seen_counseling_ids: HashSet<i64> = HashSet::new();

    // 1. Baca seluruh entri Jurnal BK dalam periode terpilih
    {
        let mut stmt = conn
            .prepare(
                "SELECT tanggal, bidang_layanan, komponen_layanan, jumlah_peserta, jumlah_laki, jumlah_perempuan, source_type, source_id
                 FROM bk_journals
                 WHERE deleted_at IS NULL;",
            )
            .map_err(|err| format!("Gagal membaca Jurnal BK untuk rekapitulasi: {err}"))?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let tanggal: String = r.get(0).unwrap_or_default();
            if !date_matches_period(&tanggal, norm_mode, month_k, acad_y) {
                continue;
            }
            let dom = normalize_domain(&r.get::<_, String>(1).unwrap_or_default());
            let comp = normalize_component_4(&r.get::<_, String>(2).unwrap_or_default());
            let total: i64 = r.get(3).unwrap_or(0);
            let l: i64 = r.get(4).unwrap_or(0);
            let p: i64 = r.get(5).unwrap_or(0);
            let src_type: String = r.get(6).unwrap_or_default();
            let src_id: Option<i64> = r.get(7).ok().flatten();
            if let Some(sid) = src_id {
                if src_type == "rpl" {
                    seen_rpl_ids.insert(sid);
                } else if src_type == "counseling" {
                    seen_counseling_ids.insert(sid);
                }
            }
            let eff_total = total.max(l + p);
            for (map, key) in [(&mut by_dom, dom), (&mut by_comp, comp)] {
                let entry = map.entry(key).or_default();
                entry.realisasi += 1;
                entry.l += l;
                entry.p += p;
                entry.total += eff_total;
            }
        }
    }

    // 2. Hitung target dari RPL pada periode & tambahkan realisasi RPL terlaksana yang belum ada di jurnal
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, academic_year, semester, target_class, service_domain, komponen_pop, service_component,
                        status, tanggal_rencana, tanggal_realisasi, tanggal_pelaksanaan, created_at
                 FROM rpl_documents
                 WHERE deleted_at IS NULL;",
            )
            .map_err(|err| format!("Gagal membaca RPL untuk rekapitulasi: {err}"))?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let id: i64 = r.get(0).unwrap_or(0);
            let r_year: String = r.get(1).unwrap_or_default();
            let r_sem: String = r.get(2).unwrap_or_default();
            let target_class: String = r.get(3).unwrap_or_default();
            let dom = normalize_domain(&r.get::<_, String>(4).unwrap_or_default());
            let pop_raw: String = r.get(5).unwrap_or_default();
            let svc_raw: String = r.get(6).unwrap_or_default();
            let comp = normalize_component_4(if pop_raw.trim().is_empty() { &svc_raw } else { &pop_raw });
            let status: String = r.get(7).unwrap_or_default();
            let t_plan: String = r.get::<_, Option<String>>(8).ok().flatten().unwrap_or_default();
            let t_real: String = r.get::<_, Option<String>>(9).ok().flatten().unwrap_or_default();
            let t_pel: String = r.get::<_, String>(10).unwrap_or_default();
            let created: String = r.get::<_, String>(11).unwrap_or_default();

            let eff_date = [t_real.as_str(), t_pel.as_str(), t_plan.as_str(), created.as_str()]
                .into_iter()
                .find(|s| !s.trim().is_empty())
                .unwrap_or("");

            let in_period = match norm_mode {
                "Bulanan" => date_matches_period(eff_date, "Bulanan", month_k, acad_y),
                "Semester Ganjil" => r_year == acad_y && r_sem.eq_ignore_ascii_case("Ganjil"),
                "Semester Genap" => r_year == acad_y && r_sem.eq_ignore_ascii_case("Genap"),
                _ => r_year == acad_y,
            };
            if !in_period {
                continue;
            }
            by_dom.entry(dom).or_default().target += 1;
            by_comp.entry(comp).or_default().target += 1;

            if status == "terlaksana" && !seen_rpl_ids.contains(&id) {
                let (l, p) = count_class_gender(conn, &target_class);
                let tot = l + p;
                for (m, k) in [(&mut by_dom, dom), (&mut by_comp, comp)] {
                    let e = m.entry(k).or_default();
                    e.realisasi += 1;
                    e.l += l;
                    e.p += p;
                    e.total += tot;
                }
            }
        }
    }

    // 3. Tambahkan konseling dalam periode yang belum disinkronkan ke bk_journals
    {
        let mut stmt = conn
            .prepare(
                "SELECT c.id, c.session_date, c.symptoms, c.diagnosis, c.summary, COALESCE(s.gender, 'L')
                 FROM counseling_records c
                 LEFT JOIN students s ON s.id = c.student_id;",
            )
            .map_err(|err| format!("Gagal membaca konseling untuk rekapitulasi: {err}"))?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let id: i64 = r.get(0).unwrap_or(0);
            if seen_counseling_ids.contains(&id) {
                continue;
            }
            let sdate: String = r.get(1).unwrap_or_default();
            if !date_matches_period(&sdate, norm_mode, month_k, acad_y) {
                continue;
            }
            let txt = format!(
                "{} {} {}",
                r.get::<_, String>(2).unwrap_or_default(),
                r.get::<_, String>(3).unwrap_or_default(),
                r.get::<_, String>(4).unwrap_or_default()
            );
            let dom = infer_domain_from_text(&txt);
            let gender: String = r.get(5).unwrap_or_default();
            let (l, p) = if gender.trim().eq_ignore_ascii_case("P") { (0, 1) } else { (1, 0) };
            for (m, k) in [(&mut by_dom, dom), (&mut by_comp, "Layanan Responsif")] {
                let e = m.entry(k).or_default();
                e.realisasi += 1;
                e.l += l;
                e.p += p;
                e.total += 1;
            }
        }
    }

    let to_buckets = |keys: &[&'static str], map: &HashMap<&'static str, Acc>| -> Vec<ServiceActivityBucket> {
        keys.iter()
            .map(|&k| {
                let a = map.get(k).cloned().unwrap_or_default();
                let pct = if a.target > 0 {
                    round_one_decimal(a.realisasi, a.target)
                } else if a.realisasi > 0 {
                    100.0
                } else {
                    0.0
                };
                ServiceActivityBucket {
                    key: k.to_string(),
                    label: k.to_string(),
                    target: a.target,
                    realisasi: a.realisasi,
                    siswa_laki: a.l,
                    siswa_perempuan: a.p,
                    siswa_total: a.total,
                    persentase: pct,
                }
            })
            .collect()
    };

    let by_bidang = to_buckets(&SERVICE_DOMAINS, &by_dom);
    let by_komponen = to_buckets(&SERVICE_COMPONENTS, &by_comp);
    let total_target: usize = by_bidang.iter().map(|b| b.target).sum();
    let total_realisasi: usize = by_bidang.iter().map(|b| b.realisasi).sum();
    let total_siswa_laki: i64 = by_bidang.iter().map(|b| b.siswa_laki).sum();
    let total_siswa_perempuan: i64 = by_bidang.iter().map(|b| b.siswa_perempuan).sum();
    let total_siswa: i64 = by_bidang.iter().map(|b| b.siswa_total).sum();
    let overall_persentase = if total_target > 0 {
        round_one_decimal(total_realisasi, total_target)
    } else if total_realisasi > 0 {
        100.0
    } else {
        0.0
    };

    let period_label = match norm_mode {
        "Bulanan" => format!("Bulan {month_k}"),
        "Semester Ganjil" => format!("Semester Ganjil TA {acad_y}"),
        "Semester Genap" => format!("Semester Genap TA {acad_y}"),
        _ => format!("Tahun Pelajaran {acad_y}"),
    };

    Ok(ServiceActivityReport {
        mode: norm_mode.to_string(),
        period_label,
        total_target,
        total_realisasi,
        total_siswa_laki,
        total_siswa_perempuan,
        total_siswa,
        overall_persentase,
        by_bidang,
        by_komponen,
    })
}

pub fn compute_evaluation_metrics(
    sintaks_json: &str,
    waktu: i64,
    media: i64,
    antusiasme: i64,
    understanding: f64,
    comfortable: f64,
    action: f64,
) -> (f64, f64, &'static str) {
    let syntax_pct = match serde_json::from_str::<JsonValue>(sintaks_json) {
        Ok(JsonValue::Object(map)) if !map.is_empty() => {
            let total = map.len() as f64;
            let done = map
                .values()
                .filter(|v| v.as_bool() == Some(true) || v.as_i64().is_some_and(|n| n > 0))
                .count() as f64;
            (done / total) * 100.0
        }
        _ => 100.0,
    };
    let rubric_sum = (waktu.clamp(1, 4) + media.clamp(1, 4) + antusiasme.clamp(1, 4)) as f64;
    let rubric_pct = (rubric_sum / 12.0) * 100.0;
    let proses_pct = (((syntax_pct * 0.5 + rubric_pct * 0.5) * 10.0).round()) / 10.0;

    let u = understanding.clamp(0.0, 100.0);
    let c = comfortable.clamp(0.0, 100.0);
    let a = action.clamp(0.0, 100.0);
    let ketuntasan = (((u + c + a) / 3.0) * 10.0).round() / 10.0;
    let kategori = if ketuntasan >= 85.0 {
        "Sangat Baik"
    } else if ketuntasan >= 70.0 {
        "Baik"
    } else if ketuntasan >= 55.0 {
        "Cukup"
    } else {
        "Perlu Perbaikan"
    };
    (proses_pct, ketuntasan, kategori)
}

pub fn save_bk_evaluation_on_conn(
    conn: &Connection,
    input: SaveBkEvaluationInput,
) -> Result<BkEvaluationEntry, String> {
    let judul = input.judul_program.trim().to_string();
    if judul.is_empty() {
        return Err("Judul program atau layanan wajib diisi.".to_string());
    }
    let tanggal = if input.tanggal_evaluasi.trim().is_empty() {
        today_ymd_utc()
    } else {
        input.tanggal_evaluasi.trim().to_string()
    };
    let waktu = input.proses_kesesuaian_waktu.clamp(1, 4);
    let media = input.proses_kesesuaian_media.clamp(1, 4);
    let antusias = input.proses_antusiasme_siswa.clamp(1, 4);
    let u = input.hasil_understanding_pct.clamp(0.0, 100.0);
    let c = input.hasil_comfortable_pct.clamp(0.0, 100.0);
    let a = input.hasil_action_pct.clamp(0.0, 100.0);
    let (proses_pct, ketuntasan_pct, kategori) = compute_evaluation_metrics(
        &input.proses_sintaks_json,
        waktu,
        media,
        antusias,
        u,
        c,
        a,
    );
    let bidang = normalize_domain(&input.bidang_layanan);
    let komponen = normalize_component_4(&input.komponen_layanan);

    let eval_id = if let Some(id) = input.id.filter(|&v| v > 0) {
        let affected = conn
            .execute(
                "UPDATE bk_evaluations
                 SET rpl_id = $1, judul_program = $2, periode = $3, tanggal_evaluasi = $4,
                     bidang_layanan = $5, komponen_layanan = $6, sasaran = $7,
                     proses_sintaks_json = $8, proses_kesesuaian_waktu = $9,
                     proses_kesesuaian_media = $10, proses_antusiasme_siswa = $11,
                     proses_persentase = $12, proses_catatan = $13,
                     hasil_understanding_pct = $14, hasil_comfortable_pct = $15,
                     hasil_action_pct = $16, hasil_ketuntasan_pct = $17,
                     hasil_kategori = $18, hasil_catatan = $19,
                     analisis_hasil = $20, rekomendasi_tindak_lanjut = $21,
                     updated_at = datetime('now')
                 WHERE id = $22;",
                params![
                    input.rpl_id,
                    judul,
                    input.periode.trim(),
                    tanggal,
                    bidang,
                    komponen,
                    input.sasaran.trim(),
                    input.proses_sintaks_json,
                    waktu,
                    media,
                    antusias,
                    proses_pct,
                    input.proses_catatan.trim(),
                    u,
                    c,
                    a,
                    ketuntasan_pct,
                    kategori,
                    input.hasil_catatan.trim(),
                    input.analisis_hasil.trim(),
                    input.rekomendasi_tindak_lanjut.trim(),
                    id
                ],
            )
            .map_err(|err| format!("Gagal memperbarui Evaluasi BK: {err}"))?;
        if affected == 0 {
            return Err(format!("Evaluasi BK #{id} tidak ditemukan."));
        }
        id
    } else {
        conn.execute(
            "INSERT INTO bk_evaluations (
                rpl_id, judul_program, periode, tanggal_evaluasi, bidang_layanan, komponen_layanan, sasaran,
                proses_sintaks_json, proses_kesesuaian_waktu, proses_kesesuaian_media, proses_antusiasme_siswa,
                proses_persentase, proses_catatan, hasil_understanding_pct, hasil_comfortable_pct,
                hasil_action_pct, hasil_ketuntasan_pct, hasil_kategori, hasil_catatan,
                analisis_hasil, rekomendasi_tindak_lanjut
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21);",
            params![
                input.rpl_id,
                judul,
                input.periode.trim(),
                tanggal,
                bidang,
                komponen,
                input.sasaran.trim(),
                input.proses_sintaks_json,
                waktu,
                media,
                antusias,
                proses_pct,
                input.proses_catatan.trim(),
                u,
                c,
                a,
                ketuntasan_pct,
                kategori,
                input.hasil_catatan.trim(),
                input.analisis_hasil.trim(),
                input.rekomendasi_tindak_lanjut.trim(),
            ],
        )
        .map_err(|err| format!("Gagal menyimpan Evaluasi BK: {err}"))?;
        conn.last_insert_rowid()
    };

    conn.query_row(
        "SELECT id, rpl_id, judul_program, periode, tanggal_evaluasi, bidang_layanan, komponen_layanan, sasaran,
                proses_sintaks_json, proses_kesesuaian_waktu, proses_kesesuaian_media, proses_antusiasme_siswa,
                proses_persentase, proses_catatan, hasil_understanding_pct, hasil_comfortable_pct,
                hasil_action_pct, hasil_ketuntasan_pct, hasil_kategori, hasil_catatan,
                analisis_hasil, rekomendasi_tindak_lanjut, created_at, updated_at
         FROM bk_evaluations WHERE id = $1;",
        [eval_id],
        |r| {
            Ok(BkEvaluationEntry {
                id: r.get(0)?,
                rpl_id: r.get(1)?,
                judul_program: r.get(2)?,
                periode: r.get(3)?,
                tanggal_evaluasi: r.get(4)?,
                bidang_layanan: r.get(5)?,
                komponen_layanan: r.get(6)?,
                sasaran: r.get(7)?,
                proses_sintaks_json: r.get(8)?,
                proses_kesesuaian_waktu: r.get(9)?,
                proses_kesesuaian_media: r.get(10)?,
                proses_antusiasme_siswa: r.get(11)?,
                proses_persentase: r.get(12)?,
                proses_catatan: r.get(13)?,
                hasil_understanding_pct: r.get(14)?,
                hasil_comfortable_pct: r.get(15)?,
                hasil_action_pct: r.get(16)?,
                hasil_ketuntasan_pct: r.get(17)?,
                hasil_kategori: r.get(18)?,
                hasil_catatan: r.get(19)?,
                analisis_hasil: r.get(20)?,
                rekomendasi_tindak_lanjut: r.get(21)?,
                created_at: r.get(22)?,
                updated_at: r.get(23)?,
            })
        },
    )
    .map_err(|err| format!("Gagal membaca Evaluasi BK tersimpan: {err}"))
}

pub fn mark_rpl_realized_and_sync_journal(
    db_state: &DbState,
    input: MarkRplRealizedInput,
) -> Result<BkJournalEntry, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    mark_rpl_realized_and_sync_journal_on_conn(conn, input)
}

pub fn sync_counseling_to_journal(
    db_state: &DbState,
    counseling_id: i64,
) -> Result<BkJournalEntry, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    sync_counseling_to_journal_on_conn(conn, counseling_id)
}

pub fn get_service_activity_report(
    db_state: &DbState,
    mode: &str,
    month_key: Option<&str>,
    academic_year: Option<&str>,
    semester: Option<&str>,
) -> Result<ServiceActivityReport, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    aggregate_service_activity_report_on_conn(conn, mode, month_key, academic_year, semester)
}

pub fn save_bk_evaluation(
    db_state: &DbState,
    input: SaveBkEvaluationInput,
) -> Result<BkEvaluationEntry, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    save_bk_evaluation_on_conn(conn, input)
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassPromotionPlan {
    pub source_class: String,
    pub action: String,
    pub target_class: Option<String>,
    pub target_grade_level: Option<String>,
    pub graduation_year: Option<String>,
    #[serde(default)]
    pub excluded_student_ids: Vec<i64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkPromotionInput {
    pub new_academic_year: Option<String>,
    pub plans: Vec<ClassPromotionPlan>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BulkPromotionResult {
    pub batch_id: Option<String>,
    pub promoted_count: usize,
    pub graduated_count: usize,
    pub retained_count: usize,
    pub active_academic_year: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StudentPromotionBatch {
    pub id: String,
    pub action_type: String,
    pub academic_year_before: String,
    pub academic_year_after: String,
    pub summary_label: String,
    pub affected_count: i64,
    pub created_at: String,
    pub rolled_back_at: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraduateCohortInput {
    pub cohort_year: String,
    pub graduation_year: Option<String>,
    #[serde(default)]
    pub student_ids: Option<Vec<i64>>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GraduateCohortResult {
    pub batch_id: Option<String>,
    pub graduated_count: usize,
    pub cohort_year: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RollbackPromotionResult {
    pub batch_id: String,
    pub restored_count: usize,
    pub restored_academic_year: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AlumniRestorePreviewItem {
    pub student_id: i64,
    pub full_name: String,
    pub current_class: String,
    pub previous_class: Option<String>,
    pub previous_grade_level: Option<String>,
    pub has_snapshot: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreAlumniItemInput {
    pub student_id: i64,
    pub target_class: Option<String>,
    pub target_grade_level: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreAlumniResult {
    pub restored_count: usize,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DapodikStudentUpsertRow {
    pub nisn: String,
    #[serde(default)]
    pub nis: String,
    pub full_name: String,
    #[serde(default)]
    pub gender: String,
    pub class_name: String,
    #[serde(default)]
    pub grade_level: String,
    #[serde(default)]
    pub cohort_year: String,
    #[serde(default)]
    pub birth_place_date: String,
    #[serde(default)]
    pub birth_place: String,
    #[serde(default)]
    pub birth_date: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub parent_name: String,
    #[serde(default)]
    pub parent_phone: String,
    #[serde(default)]
    pub father_or_guardian_name: String,
    #[serde(default)]
    pub mother_name: String,
    #[serde(default)]
    pub father_or_guardian_wa: String,
    #[serde(default)]
    pub mother_wa: String,
    #[serde(default)]
    pub parent_status: String,
    #[serde(default)]
    pub living_with: String,
    #[serde(default)]
    pub family_condition: String,
    #[serde(default)]
    pub is_kip: i64,
    #[serde(default)]
    pub risk_flag: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DapodikUpsertResult {
    pub inserted_count: usize,
    pub updated_count: usize,
    pub total_processed: usize,
}

pub fn promote_and_graduate_students_on_conn(
    conn: &Connection,
    input: BulkPromotionInput,
) -> Result<BulkPromotionResult, String> {
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|err| format!("Gagal memulai transaksi kenaikan kelas: {err}"))?;

    let work = (|| -> Result<BulkPromotionResult, String> {
        let academic_year_before: String = conn
            .query_row(
                "SELECT COALESCE(active_academic_year, '') FROM school_settings WHERE id = 1;",
                [],
                |r| r.get(0),
            )
            .unwrap_or_default();

        // Resolve every rombel's active student rows upfront to prevent chain collisions
        // (e.g. X-A -> XI-A and XI-A -> XII-A in the same batch).
        struct SnapshotCandidate {
            student_id: i64,
            previous_class: String,
            previous_grade_level: String,
            previous_status: String,
            previous_graduation_year: Option<String>,
            previous_portal_active: Option<i64>,
        }
        struct ResolvedPlan {
            source_class: String,
            action: String,
            target_class: String,
            target_grade_level: String,
            graduation_year: String,
            targets: Vec<SnapshotCandidate>,
            retained: usize,
        }
        let mut resolved = Vec::with_capacity(input.plans.len());

        for plan in input.plans {
            let source_class = plan.source_class.trim().to_string();
            if source_class.is_empty() {
                continue;
            }
            let action = plan.action.trim().to_ascii_lowercase();
            let target_class = plan.target_class.as_deref().unwrap_or("").trim().to_string();
            let target_grade_level = plan
                .target_grade_level
                .as_deref()
                .unwrap_or("")
                .trim()
                .to_string();
            let graduation_year = plan.graduation_year.as_deref().unwrap_or("").trim().to_string();

            if action == "promote" && target_class.is_empty() {
                return Err(format!(
                    "Rombel tujuan wajib diisi untuk kenaikan kelas {source_class}."
                ));
            }
            if action == "graduate" && graduation_year.is_empty() {
                return Err(format!(
                    "Tahun lulus wajib diisi untuk meluluskan rombel {source_class}."
                ));
            }
            if action != "promote" && action != "graduate" && action != "keep" {
                return Err(format!("Aksi kenaikan kelas tidak dikenal: {action}"));
            }

            let mut stmt = conn
                .prepare(
                    "SELECT s.id, s.class_name, COALESCE(s.grade_level, ''), COALESCE(s.status, 'active'),
                            s.graduation_year, p.is_active
                     FROM students s
                     LEFT JOIN parent_portal_access p ON p.student_id = s.id
                     WHERE lower(trim(s.class_name)) = lower(trim($1))
                       AND lower(trim(s.status)) IN ('active', 'aktif')
                       AND s.deleted_at IS NULL;",
                )
                .map_err(|err| format!("Gagal memuat siswa rombel {source_class}: {err}"))?;
            let rows = stmt
                .query_map([&source_class], |r| {
                    Ok(SnapshotCandidate {
                        student_id: r.get(0)?,
                        previous_class: r.get(1)?,
                        previous_grade_level: r.get(2)?,
                        previous_status: r.get(3)?,
                        previous_graduation_year: r.get(4)?,
                        previous_portal_active: r.get(5)?,
                    })
                })
                .map_err(|err| format!("Gagal membaca daftar siswa rombel {source_class}: {err}"))?;

            let excluded: HashSet<i64> = plan.excluded_student_ids.into_iter().collect();
            let mut targets = Vec::new();
            let mut all_count = 0usize;
            for r in rows {
                let cand = r.map_err(|err| format!("Gagal membaca data siswa: {err}"))?;
                all_count += 1;
                if !excluded.contains(&cand.student_id) {
                    targets.push(cand);
                }
            }
            let retained = if action == "keep" {
                targets.clear();
                all_count
            } else {
                all_count.saturating_sub(targets.len())
            };

            resolved.push(ResolvedPlan {
                source_class,
                action,
                target_class,
                target_grade_level,
                graduation_year,
                targets,
                retained,
            });
        }

        let now_utc = now_utc_iso();
        let requested_year = input
            .new_academic_year
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let academic_year_after = requested_year
            .clone()
            .unwrap_or_else(|| academic_year_before.clone());

        let mut promoted_count = 0usize;
        let mut graduated_count = 0usize;
        let mut retained_count = 0usize;
        let mut summary_parts: Vec<String> = Vec::new();

        for item in &resolved {
            retained_count += item.retained;
            if item.targets.is_empty() {
                continue;
            }
            if item.action == "promote" {
                promoted_count += item.targets.len();
                summary_parts.push(format!(
                    "{} → {} ({} siswa)",
                    item.source_class,
                    item.target_class,
                    item.targets.len()
                ));
            } else if item.action == "graduate" {
                graduated_count += item.targets.len();
                summary_parts.push(format!(
                    "{} → Alumni ({} siswa)",
                    item.source_class,
                    item.targets.len()
                ));
            }
        }

        let total_affected = promoted_count + graduated_count;
        let batch_id = if total_affected > 0 {
            let bid = generate_uuid_v4()?;
            let batch_action_type = if promoted_count == 0 && graduated_count > 0 {
                "graduate"
            } else {
                "promote"
            };
            let summary_label = summary_parts.join("; ");
            conn.execute(
                "INSERT INTO student_promotion_batches (
                    id, action_type, academic_year_before, academic_year_after,
                    summary_label, affected_count, created_at, rolled_back_at
                 ) VALUES ($1, $2, $3, $4, $5, $6, $7, NULL);",
                params![
                    bid,
                    batch_action_type,
                    academic_year_before,
                    academic_year_after,
                    summary_label,
                    total_affected as i64,
                    now_utc,
                ],
            )
            .map_err(|err| format!("Gagal mencatat riwayat batch kenaikan kelas: {err}"))?;
            Some(bid)
        } else {
            None
        };

        if let Some(ref bid) = batch_id {
            let mut snap_stmt = conn
                .prepare(
                    "INSERT INTO student_promotion_snapshots (
                        batch_id, student_id, previous_class, previous_grade_level,
                        previous_status, previous_academic_year, previous_graduation_year,
                        new_class, new_status, new_graduation_year, previous_portal_active
                     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11);",
                )
                .map_err(|err| format!("Gagal menyiapkan snapshot siswa: {err}"))?;

            for item in &resolved {
                match item.action.as_str() {
                    "promote" => {
                        let mut stmt = conn
                            .prepare(
                                "UPDATE students
                                 SET class_name = $1,
                                     grade_level = CASE WHEN trim($2) <> '' THEN $2 ELSE grade_level END,
                                     status = 'active',
                                     graduation_year = NULL,
                                     deleted_at = NULL,
                                     updated_at = $3
                                 WHERE id = $4;",
                            )
                            .map_err(|err| format!("Gagal menyiapkan pembaruan kenaikan kelas: {err}"))?;
                        for cand in &item.targets {
                            snap_stmt
                                .execute(params![
                                    bid,
                                    cand.student_id,
                                    cand.previous_class,
                                    cand.previous_grade_level,
                                    cand.previous_status,
                                    academic_year_before,
                                    cand.previous_graduation_year,
                                    item.target_class,
                                    "active",
                                    Option::<String>::None,
                                    cand.previous_portal_active,
                                ])
                                .map_err(|err| format!("Gagal menyimpan snapshot siswa #{}: {err}", cand.student_id))?;
                            stmt.execute(params![
                                item.target_class,
                                item.target_grade_level,
                                now_utc,
                                cand.student_id
                            ])
                            .map_err(|err| format!("Gagal menaikkan kelas siswa #{}: {err}", cand.student_id))?;
                        }
                    }
                    "graduate" => {
                        let mut stmt = conn
                            .prepare(
                                "UPDATE students
                                 SET status = 'alumni',
                                     graduation_year = $1,
                                     updated_at = $2
                                 WHERE id = $3;",
                            )
                            .map_err(|err| format!("Gagal menyiapkan pelulusan siswa: {err}"))?;
                        let mut revoke_portal_stmt = conn
                            .prepare(
                                "UPDATE parent_portal_access
                                 SET is_active = 0,
                                     token_version = token_version + 1,
                                     updated_at = $1
                                 WHERE student_id = $2;",
                            )
                            .map_err(|err| {
                                format!("Gagal menyiapkan pencabutan akses portal alumni: {err}")
                            })?;
                        for cand in &item.targets {
                            snap_stmt
                                .execute(params![
                                    bid,
                                    cand.student_id,
                                    cand.previous_class,
                                    cand.previous_grade_level,
                                    cand.previous_status,
                                    academic_year_before,
                                    cand.previous_graduation_year,
                                    cand.previous_class,
                                    "alumni",
                                    Some(item.graduation_year.clone()),
                                    cand.previous_portal_active,
                                ])
                                .map_err(|err| format!("Gagal menyimpan snapshot alumni #{}: {err}", cand.student_id))?;
                            stmt.execute(params![item.graduation_year, now_utc, cand.student_id])
                                .map_err(|err| format!("Gagal meluluskan siswa #{}: {err}", cand.student_id))?;
                            revoke_portal_stmt
                                .execute(params![now_utc, cand.student_id])
                                .map_err(|err| {
                                    format!("Gagal menonaktifkan portal wali alumni #{}: {err}", cand.student_id)
                                })?;
                        }
                    }
                    _ => {}
                }
            }
        }

        let mut updated_academic_year = None;
        if let Some(trimmed) = requested_year {
            conn.execute(
                "UPDATE school_settings
                 SET active_academic_year = $1, updated_at = $2
                 WHERE id = 1;",
                params![trimmed, now_utc],
            )
            .map_err(|err| format!("Gagal memperbarui tahun pelajaran aktif: {err}"))?;
            updated_academic_year = Some(trimmed);
        }

        Ok(BulkPromotionResult {
            batch_id,
            promoted_count,
            graduated_count,
            retained_count,
            active_academic_year: updated_academic_year,
        })
    })();

    match work {
        Ok(res) => {
            conn.execute_batch("COMMIT;")
                .map_err(|err| format!("Gagal mengkomit transaksi kenaikan kelas: {err}"))?;
            Ok(res)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(err)
        }
    }
}

pub fn promote_and_graduate_students(
    db_state: &DbState,
    input: BulkPromotionInput,
) -> Result<BulkPromotionResult, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    promote_and_graduate_students_on_conn(conn, input)
}

fn infer_cohort_year_rust(grade_level: &str, class_name: &str, academic_start_year: i32) -> String {
    let token = format!(
        "{} {}",
        grade_level.trim().to_ascii_uppercase(),
        class_name.trim().to_ascii_uppercase()
    );
    let has_token = |targets: &[&str]| {
        token
            .split(|c: char| !c.is_ascii_alphanumeric())
            .any(|part| targets.contains(&part))
    };
    let offset = if has_token(&["XII", "IX", "12", "9"]) {
        2
    } else if has_token(&["XI", "VIII", "11", "8"]) {
        1
    } else {
        0
    };
    (academic_start_year - offset).to_string()
}

pub fn graduate_cohort_students_on_conn(
    conn: &Connection,
    input: GraduateCohortInput,
) -> Result<GraduateCohortResult, String> {
    let cohort_year = input.cohort_year.trim().to_string();
    if cohort_year.is_empty() {
        return Err("Tahun angkatan wajib dipilih.".to_string());
    }
    let grad_year = input
        .graduation_year
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&cohort_year)
        .to_string();

    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|err| format!("Gagal memulai transaksi pelulusan angkatan: {err}"))?;

    let work = (|| -> Result<GraduateCohortResult, String> {
        let academic_year_before: String = conn
            .query_row(
                "SELECT COALESCE(active_academic_year, '') FROM school_settings WHERE id = 1;",
                [],
                |r| r.get(0),
            )
            .unwrap_or_default();
        let acad_start: i32 = academic_year_before
            .split('/')
            .next()
            .and_then(|s| s.trim().parse::<i32>().ok())
            .unwrap_or(2026);
        let explicit_ids: Option<HashSet<i64>> = input
            .student_ids
            .as_ref()
            .filter(|v| !v.is_empty())
            .map(|v| v.iter().copied().collect());

        struct GradCandidate {
            student_id: i64,
            class_name: String,
            grade_level: String,
            cohort_year: String,
            status: String,
            graduation_year: Option<String>,
            portal_active: Option<i64>,
        }
        let mut stmt = conn
            .prepare(
                "SELECT s.id, s.class_name, COALESCE(s.grade_level, ''), COALESCE(s.cohort_year, ''),
                        COALESCE(s.status, 'active'), s.graduation_year, p.is_active
                 FROM students s
                 LEFT JOIN parent_portal_access p ON p.student_id = s.id
                 WHERE lower(trim(s.status)) IN ('active', 'aktif')
                   AND s.deleted_at IS NULL;",
            )
            .map_err(|err| format!("Gagal memuat siswa angkatan {cohort_year}: {err}"))?;
        let rows = stmt
            .query_map([], |r| {
                Ok(GradCandidate {
                    student_id: r.get(0)?,
                    class_name: r.get(1)?,
                    grade_level: r.get(2)?,
                    cohort_year: r.get(3)?,
                    status: r.get(4)?,
                    graduation_year: r.get(5)?,
                    portal_active: r.get(6)?,
                })
            })
            .map_err(|err| format!("Gagal membaca daftar siswa angkatan: {err}"))?;

        let mut targets = Vec::new();
        for r in rows {
            let cand = r.map_err(|err| format!("Gagal membaca baris siswa: {err}"))?;
            if let Some(ref ids) = explicit_ids {
                if ids.contains(&cand.student_id) {
                    targets.push(cand);
                }
            } else {
                let effective_cohort = if cand.cohort_year.trim().is_empty() {
                    infer_cohort_year_rust(&cand.grade_level, &cand.class_name, acad_start)
                } else {
                    cand.cohort_year.trim().to_string()
                };
                if effective_cohort == cohort_year {
                    targets.push(cand);
                }
            }
        }
        drop(stmt);

        if targets.is_empty() {
            return Ok(GraduateCohortResult {
                batch_id: None,
                graduated_count: 0,
                cohort_year,
            });
        }

        let now_utc = now_utc_iso();
        let batch_id = generate_uuid_v4()?;
        let summary_label = format!("Angkatan {cohort_year} → Alumni ({} siswa)", targets.len());

        conn.execute(
            "INSERT INTO student_promotion_batches (
                id, action_type, academic_year_before, academic_year_after,
                summary_label, affected_count, created_at, rolled_back_at
             ) VALUES ($1, 'graduate', $2, $3, $4, $5, $6, NULL);",
            params![
                batch_id,
                academic_year_before,
                academic_year_before,
                summary_label,
                targets.len() as i64,
                now_utc,
            ],
        )
        .map_err(|err| format!("Gagal mencatat batch kelulusan angkatan: {err}"))?;

        let mut snap_stmt = conn
            .prepare(
                "INSERT INTO student_promotion_snapshots (
                    batch_id, student_id, previous_class, previous_grade_level,
                    previous_status, previous_academic_year, previous_graduation_year,
                    new_class, new_status, new_graduation_year, previous_portal_active
                 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'alumni', $9, $10);",
            )
            .map_err(|err| format!("Gagal menyiapkan snapshot angkatan: {err}"))?;
        let mut upd_stmt = conn
            .prepare(
                "UPDATE students
                 SET status = 'alumni',
                     graduation_year = $1,
                     updated_at = $2
                 WHERE id = $3;",
            )
            .map_err(|err| format!("Gagal menyiapkan pembaruan alumni angkatan: {err}"))?;
        let mut revoke_portal_stmt = conn
            .prepare(
                "UPDATE parent_portal_access
                 SET is_active = 0,
                     token_version = token_version + 1,
                     updated_at = $1
                 WHERE student_id = $2;",
            )
            .map_err(|err| format!("Gagal menyiapkan pencabutan portal alumni: {err}"))?;

        for cand in &targets {
            snap_stmt
                .execute(params![
                    batch_id,
                    cand.student_id,
                    cand.class_name,
                    cand.grade_level,
                    cand.status,
                    academic_year_before,
                    cand.graduation_year,
                    cand.class_name,
                    Some(grad_year.clone()),
                    cand.portal_active,
                ])
                .map_err(|err| format!("Gagal menyimpan snapshot siswa #{}: {err}", cand.student_id))?;
            upd_stmt
                .execute(params![grad_year, now_utc, cand.student_id])
                .map_err(|err| format!("Gagal meluluskan siswa #{}: {err}", cand.student_id))?;
            revoke_portal_stmt
                .execute(params![now_utc, cand.student_id])
                .map_err(|err| format!("Gagal menonaktifkan portal siswa #{}: {err}", cand.student_id))?;
        }

        Ok(GraduateCohortResult {
            batch_id: Some(batch_id),
            graduated_count: targets.len(),
            cohort_year,
        })
    })();

    match work {
        Ok(res) => {
            conn.execute_batch("COMMIT;")
                .map_err(|err| format!("Gagal mengkomit pelulusan angkatan: {err}"))?;
            Ok(res)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(err)
        }
    }
}

pub fn graduate_cohort_students(
    db_state: &DbState,
    input: GraduateCohortInput,
) -> Result<GraduateCohortResult, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    graduate_cohort_students_on_conn(conn, input)
}

pub fn list_promotion_batches_on_conn(
    conn: &Connection,
) -> Result<Vec<StudentPromotionBatch>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, action_type, academic_year_before, academic_year_after,
                    summary_label, affected_count, created_at, rolled_back_at
             FROM student_promotion_batches
             ORDER BY created_at DESC, rowid DESC
             LIMIT 50;",
        )
        .map_err(|err| format!("Gagal memuat riwayat batch kenaikan kelas: {err}"))?;
    let rows = stmt
        .query_map([], |r| {
            Ok(StudentPromotionBatch {
                id: r.get(0)?,
                action_type: r.get(1)?,
                academic_year_before: r.get(2)?,
                academic_year_after: r.get(3)?,
                summary_label: r.get(4)?,
                affected_count: r.get(5)?,
                created_at: r.get(6)?,
                rolled_back_at: r.get(7)?,
            })
        })
        .map_err(|err| format!("Gagal membaca daftar riwayat batch: {err}"))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|err| err.to_string())?);
    }
    Ok(out)
}

pub fn list_promotion_batches(db_state: &DbState) -> Result<Vec<StudentPromotionBatch>, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    list_promotion_batches_on_conn(conn)
}

pub fn rollback_promotion_batch_on_conn(
    conn: &Connection,
    batch_id: &str,
) -> Result<RollbackPromotionResult, String> {
    let bid = batch_id.trim();
    if bid.is_empty() {
        return Err("ID batch rollback tidak valid.".to_string());
    }

    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|err| format!("Gagal memulai transaksi rollback batch: {err}"))?;

    let work = (|| -> Result<RollbackPromotionResult, String> {
        let (academic_year_before, academic_year_after, rolled_back_at): (
            String,
            String,
            Option<String>,
        ) = conn
            .query_row(
                "SELECT academic_year_before, academic_year_after, rolled_back_at
                 FROM student_promotion_batches
                 WHERE id = $1;",
                [bid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|_| "Riwayat batch kenaikan kelas tidak ditemukan.".to_string())?;

        if rolled_back_at.is_some() {
            return Err("Batch kenaikan kelas ini sudah pernah dibatalkan (rollback).".to_string());
        }

        struct SnapRow {
            student_id: i64,
            previous_class: String,
            previous_grade_level: String,
            previous_status: String,
            previous_academic_year: String,
            previous_graduation_year: Option<String>,
            previous_portal_active: Option<i64>,
        }
        let mut stmt = conn
            .prepare(
                "SELECT student_id, previous_class, previous_grade_level,
                        previous_status, previous_academic_year, previous_graduation_year,
                        previous_portal_active
                 FROM student_promotion_snapshots
                 WHERE batch_id = $1;",
            )
            .map_err(|err| format!("Gagal memuat snapshot rollback: {err}"))?;
        let snaps: Vec<SnapRow> = stmt
            .query_map([bid], |r| {
                Ok(SnapRow {
                    student_id: r.get(0)?,
                    previous_class: r.get(1)?,
                    previous_grade_level: r.get(2)?,
                    previous_status: r.get(3)?,
                    previous_academic_year: r.get(4)?,
                    previous_graduation_year: r.get(5)?,
                    previous_portal_active: r.get(6)?,
                })
            })
            .map_err(|err| format!("Gagal membaca snapshot rollback: {err}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|err| format!("Gagal memproses baris snapshot: {err}"))?;
        drop(stmt);

        let now_utc = now_utc_iso();
        let mut upd_stmt = conn
            .prepare(
                "UPDATE students
                 SET class_name = $1,
                     grade_level = CASE WHEN trim($2) <> '' THEN $2 ELSE grade_level END,
                     status = $3,
                     graduation_year = $4,
                     deleted_at = NULL,
                     updated_at = $5
                 WHERE id = $6;",
            )
            .map_err(|err| format!("Gagal menyiapkan pemulihan siswa: {err}"))?;
        let mut portal_stmt = conn
            .prepare(
                "UPDATE parent_portal_access
                 SET is_active = $1, updated_at = $2
                 WHERE student_id = $3;",
            )
            .map_err(|err| format!("Gagal menyiapkan pemulihan portal wali: {err}"))?;

        let mut restored_academic_year = academic_year_before.clone();
        for s in &snaps {
            if restored_academic_year.trim().is_empty() && !s.previous_academic_year.trim().is_empty() {
                restored_academic_year = s.previous_academic_year.clone();
            }
            upd_stmt
                .execute(params![
                    s.previous_class,
                    s.previous_grade_level,
                    s.previous_status,
                    s.previous_graduation_year,
                    now_utc,
                    s.student_id,
                ])
                .map_err(|err| format!("Gagal memulihkan siswa #{}: {err}", s.student_id))?;
            if let Some(prev_active) = s.previous_portal_active {
                portal_stmt
                    .execute(params![prev_active, now_utc, s.student_id])
                    .map_err(|err| format!("Gagal memulihkan portal siswa #{}: {err}", s.student_id))?;
            }
        }

        if !restored_academic_year.trim().is_empty() && restored_academic_year != academic_year_after {
            conn.execute(
                "UPDATE school_settings
                 SET active_academic_year = $1, updated_at = $2
                 WHERE id = 1;",
                params![restored_academic_year, now_utc],
            )
            .map_err(|err| format!("Gagal memulihkan tahun pelajaran sebelumnya: {err}"))?;
        }

        conn.execute(
            "UPDATE student_promotion_batches
             SET rolled_back_at = $1
             WHERE id = $2;",
            params![now_utc, bid],
        )
        .map_err(|err| format!("Gagal menandai batch rollback: {err}"))?;

        Ok(RollbackPromotionResult {
            batch_id: bid.to_string(),
            restored_count: snaps.len(),
            restored_academic_year,
        })
    })();

    match work {
        Ok(res) => {
            conn.execute_batch("COMMIT;")
                .map_err(|err| format!("Gagal mengkomit rollback batch: {err}"))?;
            Ok(res)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(err)
        }
    }
}

pub fn rollback_promotion_batch(
    db_state: &DbState,
    batch_id: String,
) -> Result<RollbackPromotionResult, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    rollback_promotion_batch_on_conn(conn, &batch_id)
}

pub fn get_alumni_restore_preview_on_conn(
    conn: &Connection,
    student_ids: Vec<i64>,
) -> Result<Vec<AlumniRestorePreviewItem>, String> {
    let mut out = Vec::with_capacity(student_ids.len());
    for sid in student_ids {
        let (full_name, current_class): (String, String) = conn
            .query_row(
                "SELECT full_name, class_name FROM students WHERE id = $1 AND deleted_at IS NULL;",
                [sid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|_| format!("Siswa #{sid} tidak ditemukan."))?;

        let snap: Option<(String, String)> = conn
            .query_row(
                "SELECT previous_class, COALESCE(previous_grade_level, '')
                 FROM student_promotion_snapshots
                 WHERE student_id = $1 AND trim(COALESCE(previous_class, '')) <> ''
                 ORDER BY id DESC
                 LIMIT 1;",
                [sid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .ok();

        let (previous_class, previous_grade_level, has_snapshot) = match snap {
            Some((cls, gr)) => (Some(cls), Some(gr), true),
            None => (None, None, false),
        };
        out.push(AlumniRestorePreviewItem {
            student_id: sid,
            full_name,
            current_class,
            previous_class,
            previous_grade_level,
            has_snapshot,
        });
    }
    Ok(out)
}

pub fn get_alumni_restore_preview(
    db_state: &DbState,
    student_ids: Vec<i64>,
) -> Result<Vec<AlumniRestorePreviewItem>, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    get_alumni_restore_preview_on_conn(conn, student_ids)
}

pub fn restore_alumni_students_on_conn(
    conn: &Connection,
    items: Vec<RestoreAlumniItemInput>,
) -> Result<RestoreAlumniResult, String> {
    if items.is_empty() {
        return Ok(RestoreAlumniResult { restored_count: 0 });
    }
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|err| format!("Gagal memulai transaksi pemulihan alumni: {err}"))?;

    let work = (|| -> Result<RestoreAlumniResult, String> {
        let now_utc = now_utc_iso();
        let mut restored_count = 0usize;

        for item in items {
            let snap: Option<(String, String)> = conn
                .query_row(
                    "SELECT previous_class, COALESCE(previous_grade_level, '')
                     FROM student_promotion_snapshots
                     WHERE student_id = $1 AND trim(COALESCE(previous_class, '')) <> ''
                     ORDER BY id DESC
                     LIMIT 1;",
                    [item.student_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .ok();

            let requested_cls = item
                .target_class
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            let requested_grade = item
                .target_grade_level
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);

            let (resolved_class, resolved_grade) = if let Some(cls) = requested_cls {
                (cls, requested_grade.unwrap_or_default())
            } else if let Some((prev_cls, prev_gr)) = snap {
                (prev_cls, requested_grade.unwrap_or(prev_gr))
            } else {
                return Err(format!(
                    "Kelas tujuan wajib dipilih untuk memulihkan siswa #{} karena belum ada snapshot kelas sebelumnya.",
                    item.student_id
                ));
            };

            let updated = conn
                .execute(
                    "UPDATE students
                     SET status = 'active',
                         class_name = $1,
                         grade_level = CASE WHEN trim($2) <> '' THEN $2 ELSE grade_level END,
                         graduation_year = NULL,
                         deleted_at = NULL,
                         updated_at = $3
                     WHERE id = $4 AND deleted_at IS NULL;",
                    params![resolved_class, resolved_grade, now_utc, item.student_id],
                )
                .map_err(|err| format!("Gagal memulihkan alumni #{}: {err}", item.student_id))?;
            if updated > 0 {
                restored_count += 1;
            }
        }

        Ok(RestoreAlumniResult { restored_count })
    })();

    match work {
        Ok(res) => {
            conn.execute_batch("COMMIT;")
                .map_err(|err| format!("Gagal mengkomit pemulihan alumni: {err}"))?;
            Ok(res)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(err)
        }
    }
}

pub fn restore_alumni_students(
    db_state: &DbState,
    items: Vec<RestoreAlumniItemInput>,
) -> Result<RestoreAlumniResult, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    restore_alumni_students_on_conn(conn, items)
}

pub fn smart_upsert_students_dapodik_on_conn(
    conn: &Connection,
    rows: Vec<DapodikStudentUpsertRow>,
) -> Result<DapodikUpsertResult, String> {
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|err| format!("Gagal memulai transaksi impor siswa Dapodik: {err}"))?;

    let work = (|| -> Result<DapodikUpsertResult, String> {
        let mut inserted_count = 0usize;
        let mut updated_count = 0usize;

        for row in rows {
            let full_name = row.full_name.trim().to_string();
            let class_name = row.class_name.trim().to_string();
            if full_name.is_empty() || class_name.is_empty() {
                continue;
            }
            let nisn = row.nisn.trim().to_string();
            let gender = if row.gender.trim().eq_ignore_ascii_case("P")
                || row.gender.trim().to_ascii_lowercase().starts_with('p')
                || row.gender.trim().eq_ignore_ascii_case("F")
            {
                "P".to_string()
            } else {
                "L".to_string()
            };

            let (birth_place, birth_date) = if row.birth_place.trim().is_empty()
                && row.birth_date.trim().is_empty()
                && !row.birth_place_date.trim().is_empty()
            {
                split_birth_place_date_str(&row.birth_place_date)
            } else {
                (
                    row.birth_place.trim().to_string(),
                    normalize_birth_date_str(&row.birth_date),
                )
            };
            let birth_place_date = match (birth_place.is_empty(), birth_date.is_empty()) {
                (false, false) => format!("{birth_place}, {birth_date}"),
                (false, true) => birth_place.clone(),
                (true, false) => birth_date.clone(),
                (true, true) => row.birth_place_date.trim().to_string(),
            };

            let father_or_guardian_name = if !row.father_or_guardian_name.trim().is_empty() {
                row.father_or_guardian_name.trim().to_string()
            } else {
                row.parent_name.trim().to_string()
            };
            let mother_name = row.mother_name.trim().to_string();
            let father_or_guardian_wa = if !row.father_or_guardian_wa.trim().is_empty() {
                row.father_or_guardian_wa.trim().to_string()
            } else {
                row.parent_phone.trim().to_string()
            };
            let mother_wa = row.mother_wa.trim().to_string();

            let parent_name = if !father_or_guardian_name.is_empty() {
                father_or_guardian_name.clone()
            } else if !mother_name.is_empty() {
                mother_name.clone()
            } else {
                row.parent_name.trim().to_string()
            };
            let parent_phone = if !father_or_guardian_wa.is_empty() {
                father_or_guardian_wa.clone()
            } else if !mother_wa.is_empty() {
                mother_wa.clone()
            } else {
                row.parent_phone.trim().to_string()
            };

            let parent_status = row.parent_status.trim().to_string();
            let living_with = row.living_with.trim().to_string();

            let existing_id: Option<i64> = if !nisn.is_empty() {
                conn.query_row(
                    "SELECT id FROM students
                     WHERE trim(nisn) = trim($1)
                     ORDER BY CASE WHEN lower(trim(status)) IN ('active', 'aktif') THEN 0 ELSE 1 END, id ASC
                     LIMIT 1;",
                    [&nisn],
                    |r| r.get(0),
                )
                .ok()
            } else {
                None
            };

            if let Some(sid) = existing_id {
                conn.execute(
                    "UPDATE students
                     SET full_name = $1,
                         gender = $2,
                         class_name = $3,
                         grade_level = CASE WHEN trim($4) <> '' THEN $4 ELSE grade_level END,
                         nis = CASE WHEN trim($5) <> '' THEN $5 ELSE nis END,
                         cohort_year = CASE WHEN trim($6) <> '' THEN $6 ELSE cohort_year END,
                         birth_place_date = CASE WHEN trim($7) <> '' THEN $7 ELSE birth_place_date END,
                         birth_place = CASE WHEN trim($8) <> '' THEN $8 ELSE birth_place END,
                         birth_date = CASE WHEN trim($9) <> '' THEN $9 ELSE birth_date END,
                         address = CASE WHEN trim($10) <> '' THEN $10 ELSE address END,
                         parent_name = CASE WHEN trim($11) <> '' THEN $11 ELSE parent_name END,
                         parent_phone = CASE WHEN trim($12) <> '' THEN $12 ELSE parent_phone END,
                         father_or_guardian_name = CASE WHEN trim($13) <> '' THEN $13 ELSE father_or_guardian_name END,
                         mother_name = CASE WHEN trim($14) <> '' THEN $14 ELSE mother_name END,
                         father_or_guardian_wa = CASE WHEN trim($15) <> '' THEN $15 ELSE father_or_guardian_wa END,
                         mother_wa = CASE WHEN trim($16) <> '' THEN $16 ELSE mother_wa END,
                         parent_status = CASE WHEN trim($17) <> '' THEN $17 ELSE parent_status END,
                         living_with = CASE WHEN trim($18) <> '' THEN $18 ELSE living_with END,
                         family_condition = CASE WHEN trim($19) <> '' THEN $19 ELSE family_condition END,
                         is_kip = CASE WHEN $20 <> 0 THEN 1 ELSE is_kip END,
                         risk_flag = CASE WHEN $21 <> 0 THEN 1 ELSE risk_flag END,
                         status = 'active',
                         graduation_year = NULL,
                         updated_at = datetime('now')
                     WHERE id = $22;",
                    params![
                        full_name,
                        gender,
                        class_name,
                        row.grade_level.trim(),
                        row.nis.trim(),
                        row.cohort_year.trim(),
                        birth_place_date,
                        birth_place,
                        birth_date,
                        row.address.trim(),
                        parent_name,
                        parent_phone,
                        father_or_guardian_name,
                        mother_name,
                        father_or_guardian_wa,
                        mother_wa,
                        parent_status,
                        living_with,
                        row.family_condition.trim(),
                        row.is_kip,
                        row.risk_flag,
                        sid
                    ],
                )
                .map_err(|err| format!("Gagal memperbarui siswa NISN {nisn}: {err}"))?;
                updated_count += 1;
            } else {
                conn.execute(
                    "INSERT INTO students (
                        nisn, nis, full_name, gender, class_name, grade_level, cohort_year,
                        birth_place_date, birth_place, birth_date, address,
                        parent_name, parent_phone, father_or_guardian_name, mother_name,
                        father_or_guardian_wa, mother_wa, parent_status, living_with,
                        family_condition, is_kip, risk_flag, status, graduation_year
                    ) VALUES (
                        $1, $2, $3, $4, $5, $6, $7,
                        $8, $9, $10, $11,
                        $12, $13, $14, $15,
                        $16, $17, $18, $19,
                        $20, $21, $22, 'active', NULL
                    );",
                    params![
                        nisn,
                        row.nis.trim(),
                        full_name,
                        gender,
                        class_name,
                        row.grade_level.trim(),
                        row.cohort_year.trim(),
                        birth_place_date,
                        birth_place,
                        birth_date,
                        row.address.trim(),
                        parent_name,
                        parent_phone,
                        father_or_guardian_name,
                        mother_name,
                        father_or_guardian_wa,
                        mother_wa,
                        parent_status,
                        living_with,
                        row.family_condition.trim(),
                        if row.is_kip != 0 { 1 } else { 0 },
                        if row.risk_flag != 0 { 1 } else { 0 },
                    ],
                )
                .map_err(|err| format!("Gagal menyisipkan siswa baru {full_name}: {err}"))?;
                inserted_count += 1;
            }
        }

        Ok(DapodikUpsertResult {
            inserted_count,
            updated_count,
            total_processed: inserted_count + updated_count,
        })
    })();

    match work {
        Ok(res) => {
            conn.execute_batch("COMMIT;")
                .map_err(|err| format!("Gagal mengkomit transaksi impor siswa: {err}"))?;
            Ok(res)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(err)
        }
    }
}

pub fn smart_upsert_students_dapodik(
    db_state: &DbState,
    rows: Vec<DapodikStudentUpsertRow>,
) -> Result<DapodikUpsertResult, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    smart_upsert_students_dapodik_on_conn(conn, rows)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BkCaseDocument {
    pub id: i64,
    pub doc_type: String,
    pub document_number: String,
    pub student_id: Option<i64>,
    pub event_date: String,
    pub event_time: String,
    pub location: String,
    pub payload_json: String,
    pub summary: String,
    #[serde(default)]
    pub counselor_id: Option<String>,
    #[serde(default)]
    pub share_with_parent: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveBkCaseDocumentInput {
    pub id: Option<i64>,
    pub doc_type: String,
    pub document_number: Option<String>,
    pub student_id: Option<i64>,
    pub event_date: String,
    pub event_time: String,
    pub location: String,
    pub payload_json: String,
    pub summary: String,
    #[serde(default)]
    pub counselor_id: Option<String>,
    #[serde(default)]
    pub sync_to_journal: bool,
    #[serde(default)]
    pub share_with_parent: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveBkCaseDocumentResult {
    pub document: BkCaseDocument,
    pub journal_entry: Option<BkJournalEntry>,
}

pub fn normalize_case_doc_type(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "home_visit" => Ok("home_visit"),
        "case_conference" => Ok("case_conference"),
        "informed_consent" => Ok("informed_consent"),
        "referral" => Ok("referral"),
        other => Err(format!("Jenis dokumen kasus POP BK tidak dikenal: '{other}'.")),
    }
}

fn case_doc_code(doc_type: &str) -> &'static str {
    match doc_type {
        "home_visit" => "BK-HV",
        "case_conference" => "BK-KK",
        "informed_consent" => "BK-IC",
        "referral" => "BK-ATK",
        _ => "BK-DOC",
    }
}

fn case_doc_label(doc_type: &str) -> &'static str {
    match doc_type {
        "home_visit" => "Berita Acara Kunjungan Rumah",
        "case_conference" => "Berita Acara Konferensi Kasus",
        "informed_consent" => "Surat Persetujuan Konseling",
        "referral" => "Surat Alih Tangan Kasus",
        _ => "Dokumen BK",
    }
}

fn roman_month(month: u32) -> &'static str {
    match month {
        1 => "I",
        2 => "II",
        3 => "III",
        4 => "IV",
        5 => "V",
        6 => "VI",
        7 => "VII",
        8 => "VIII",
        9 => "IX",
        10 => "X",
        11 => "XI",
        _ => "XII",
    }
}

fn extract_year_month(date_str: Option<&str>) -> (String, u32) {
    let fallback = today_ymd_utc();
    let candidate = date_str
        .map(str::trim)
        .filter(|s| s.len() >= 7 && s.as_bytes()[4] == b'-')
        .unwrap_or(&fallback);
    let year = candidate[0..4]
        .parse::<u32>()
        .ok()
        .filter(|y| (1900..=2100).contains(y))
        .map(|y| format!("{y:04}"))
        .unwrap_or_else(|| fallback[0..4].to_string());
    let month = candidate[5..7]
        .parse::<u32>()
        .ok()
        .filter(|m| (1..=12).contains(m))
        .unwrap_or_else(|| fallback[5..7].parse::<u32>().unwrap_or(12));
    (year, month)
}

fn read_active_school_profile(conn: &Connection) -> (String, String) {
    conn.query_row(
        "SELECT COALESCE(school_name, ''), COALESCE(education_level, '') FROM school_settings WHERE id = 1 LIMIT 1;",
        [],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    )
    .unwrap_or_else(|_| ("Sekolah".to_string(), "SMA".to_string()))
}

fn case_document_number_exists(
    conn: &Connection,
    doc_num: &str,
    exclude_id: Option<i64>,
) -> Result<bool, String> {
    let trimmed = doc_num.trim();
    if trimmed.is_empty() {
        return Ok(false);
    }
    let count_case: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM bk_case_documents
             WHERE lower(trim(document_number)) = lower(trim($1))
               AND ($2 IS NULL OR id <> $2);",
            params![trimmed, exclude_id],
            |r| r.get(0),
        )
        .map_err(|err| format!("Gagal memeriksa keunikan nomor dokumen kasus: {err}"))?;
    Ok(count_case > 0)
}

pub fn generate_case_document_number_on_conn(
    conn: &Connection,
    doc_type: &str,
    event_date: Option<&str>,
) -> Result<String, String> {
    let norm_type = normalize_case_doc_type(doc_type)?;
    let _school_profile = read_active_school_profile(conn);
    let (year, month) = extract_year_month(event_date);
    let code = case_doc_code(norm_type);
    let roman = roman_month(month);

    let mut stmt = conn
        .prepare(
            "SELECT document_number FROM bk_case_documents
             WHERE doc_type = $1
               AND (substr(event_date, 1, 4) = $2 OR instr(document_number, '/' || $2) > 0);",
        )
        .map_err(|err| format!("Gagal membaca urutan nomor dokumen POP BK: {err}"))?;
    let mut rows = stmt
        .query(params![norm_type, year])
        .map_err(|err| format!("Gagal memindai nomor dokumen POP BK: {err}"))?;

    let mut count: u32 = 0;
    let mut max_seq: u32 = 0;
    while let Some(row) = rows.next().map_err(|err| err.to_string())? {
        count += 1;
        let num_str: String = row.get(0).unwrap_or_default();
        if let Some(first_seg) = num_str.trim().split('/').next()
            && let Ok(parsed) = first_seg.trim().parse::<u32>()
        {
            max_seq = max_seq.max(parsed);
        }
    }

    let mut seq = max_seq.max(count) + 1;
    loop {
        let candidate = format!("{seq:03}/{code}/{roman}/{year}");
        if !case_document_number_exists(conn, &candidate, None)? {
            return Ok(candidate);
        }
        seq += 1;
    }
}

pub fn next_case_document_number(
    db_state: &DbState,
    doc_type: String,
    event_date: Option<String>,
) -> Result<String, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    generate_case_document_number_on_conn(conn, &doc_type, event_date.as_deref())
}

fn read_case_document_by_id(conn: &Connection, id: i64) -> Result<BkCaseDocument, String> {
    conn.query_row(
        "SELECT id, doc_type, document_number, student_id, event_date, event_time,
                location, payload_json, summary, counselor_id, share_with_parent, created_at, updated_at
         FROM bk_case_documents
         WHERE deleted_at IS NULL AND id = $1;",
        [id],
        |r| {
            Ok(BkCaseDocument {
                id: r.get(0)?,
                doc_type: r.get(1)?,
                document_number: r.get(2)?,
                student_id: r.get(3)?,
                event_date: r.get(4)?,
                event_time: r.get(5)?,
                location: r.get(6)?,
                payload_json: r.get(7)?,
                summary: r.get(8)?,
                counselor_id: r.get(9)?,
                share_with_parent: r.get::<_, i64>(10).unwrap_or(0) != 0,
                created_at: r.get(11)?,
                updated_at: r.get(12)?,
            })
        },
    )
    .map_err(|err| format!("Dokumen kasus #{id} tidak ditemukan: {err}"))
}

pub fn list_bk_case_documents_on_conn(
    conn: &Connection,
    doc_type: Option<&str>,
    student_id: Option<i64>,
) -> Result<Vec<BkCaseDocument>, String> {
    let norm_type = match doc_type.map(str::trim).filter(|s| !s.is_empty()) {
        Some(t) => Some(normalize_case_doc_type(t)?),
        None => None,
    };
    let mut stmt = conn
        .prepare(
            "SELECT id, doc_type, document_number, student_id, event_date, event_time,
                    location, payload_json, summary, counselor_id, share_with_parent, created_at, updated_at
             FROM bk_case_documents
             WHERE deleted_at IS NULL
               AND ($1 IS NULL OR doc_type = $1)
               AND ($2 IS NULL OR student_id = $2)
             ORDER BY event_date DESC, id DESC;",
        )
        .map_err(|err| format!("Gagal menyiapkan daftar dokumen kasus POP BK: {err}"))?;
    let rows = stmt
        .query_map(params![norm_type, student_id], |r| {
            Ok(BkCaseDocument {
                id: r.get(0)?,
                doc_type: r.get(1)?,
                document_number: r.get(2)?,
                student_id: r.get(3)?,
                event_date: r.get(4)?,
                event_time: r.get(5)?,
                location: r.get(6)?,
                payload_json: r.get(7)?,
                summary: r.get(8)?,
                counselor_id: r.get(9)?,
                share_with_parent: r.get::<_, i64>(10).unwrap_or(0) != 0,
                created_at: r.get(11)?,
                updated_at: r.get(12)?,
            })
        })
        .map_err(|err| format!("Gagal membaca daftar dokumen kasus POP BK: {err}"))?;

    let mut items = Vec::new();
    for row in rows {
        items.push(row.map_err(|err| format!("Gagal memuat baris dokumen kasus POP BK: {err}"))?);
    }
    Ok(items)
}

pub fn list_bk_case_documents(
    db_state: &DbState,
    doc_type: Option<String>,
    student_id: Option<i64>,
) -> Result<Vec<BkCaseDocument>, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    list_bk_case_documents_on_conn(conn, doc_type.as_deref(), student_id)
}

fn json_str<'a>(val: &'a JsonValue, key: &str) -> &'a str {
    val.get(key).and_then(JsonValue::as_str).map(str::trim).unwrap_or("")
}

fn derive_case_doc_summary(doc_type: &str, student_label: &str, payload: &JsonValue) -> String {
    let label = case_doc_label(doc_type);
    let detail = match doc_type {
        "home_visit" => json_str(payload, "purpose"),
        "case_conference" => json_str(payload, "jointDecision"),
        "informed_consent" => json_str(payload, "consentStatus"),
        "referral" => json_str(payload, "targetAgency"),
        _ => "",
    };
    if !detail.is_empty() && !student_label.is_empty() {
        format!("{label} • {student_label}: {detail}")
    } else if !student_label.is_empty() {
        format!("{label} • {student_label}")
    } else if !detail.is_empty() {
        format!("{label}: {detail}")
    } else {
        label.to_string()
    }
}

fn sync_case_doc_to_journal_on_conn(
    conn: &Connection,
    doc: &BkCaseDocument,
    payload: &JsonValue,
) -> Result<BkJournalEntry, String> {
    let (student_name, class_name, gender) = match doc.student_id {
        Some(sid) if sid > 0 => conn
            .query_row(
                "SELECT COALESCE(full_name, ''), COALESCE(class_name, ''), COALESCE(gender, 'L')
                 FROM students WHERE id = $1;",
                [sid],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                },
            )
            .unwrap_or_else(|_| (json_str(payload, "studentName").to_string(), json_str(payload, "studentClass").to_string(), "L".to_string())),
        _ => (
            json_str(payload, "studentName").to_string(),
            json_str(payload, "studentClass").to_string(),
            "L".to_string(),
        ),
    };

    let display_name = if student_name.trim().is_empty() {
        "Konseli".to_string()
    } else {
        student_name
    };
    let sasaran = if class_name.trim().is_empty() {
        display_name
    } else {
        format!("{display_name} ({class_name})")
    };

    let (l, p) = if gender.trim().eq_ignore_ascii_case("P") {
        (0, 1)
    } else {
        (1, 0)
    };
    let waktu_jp = if doc.event_time.trim().is_empty() {
        "1 JP (45 Menit)".to_string()
    } else {
        doc.event_time.trim().to_string()
    };

    let (jenis_kegiatan, uraian, hasil) = if doc.doc_type == "home_visit" {
        let purpose = json_str(payload, "purpose");
        let findings = json_str(payload, "familyEnvironmentFindings");
        let agreement = json_str(payload, "agreementPlan");
        let uraian = if !purpose.is_empty() {
            purpose.to_string()
        } else if !findings.is_empty() {
            findings.to_string()
        } else {
            format!("Pelaksanaan Kunjungan Rumah (Home Visit) nomor {}", doc.document_number)
        };
        let hasil = if !agreement.is_empty() {
            agreement.to_string()
        } else {
            "Kunjungan rumah terlaksana dan berita acara didokumentasikan.".to_string()
        };
        (
            format!("Kunjungan Rumah (Home Visit) — {}", doc.document_number),
            uraian,
            hasil,
        )
    } else {
        let desc = json_str(payload, "problemDescription");
        let decision = json_str(payload, "jointDecision");
        let uraian = if !desc.is_empty() {
            desc.to_string()
        } else {
            format!("Pelaksanaan Konferensi Kasus nomor {}", doc.document_number)
        };
        let hasil = if !decision.is_empty() {
            decision.to_string()
        } else {
            "Konferensi kasus terlaksana sesuai kode etik kerahasiaan BK.".to_string()
        };
        (
            format!("Konferensi Kasus — {}", doc.document_number),
            uraian,
            hasil,
        )
    };

    let bidang = infer_domain_from_text(&format!("{uraian} {hasil}"));
    upsert_journal_source_on_conn(
        conn,
        JournalUpsert {
            tanggal: &doc.event_date,
            waktu_jp: &waktu_jp,
            bidang_layanan: bidang,
            komponen_layanan: "Layanan Responsif",
            jenis_kegiatan: &jenis_kegiatan,
            sasaran: &sasaran,
            jumlah_peserta: 1,
            jumlah_laki: l,
            jumlah_perempuan: p,
            uraian_kegiatan: &uraian,
            hasil_tindak_lanjut: &hasil,
            source_type: &doc.doc_type,
            source_id: doc.id,
            counselor_id: doc.counselor_id.as_deref(),
        },
    )
}

pub fn save_bk_case_document_on_conn(
    conn: &Connection,
    input: SaveBkCaseDocumentInput,
) -> Result<SaveBkCaseDocumentResult, String> {
    let norm_type = normalize_case_doc_type(&input.doc_type)?;
    let event_date = if input.event_date.trim().is_empty() {
        today_ymd_utc()
    } else {
        input.event_date.trim().to_string()
    };
    let payload_val: JsonValue = serde_json::from_str(&input.payload_json)
        .map_err(|err| format!("Format payload_json dokumen tidak valid: {err}"))?;
    if !payload_val.is_object() {
        return Err("payload_json dokumen kasus harus berupa objek JSON.".to_string());
    }

    if let Some(sid) = input.student_id
        && sid > 0
    {
        let exists: bool = conn
            .query_row("SELECT COUNT(*) > 0 FROM students WHERE id = $1;", [sid], |r| r.get(0))
            .unwrap_or(false);
        if !exists {
            return Err(format!("Siswa dengan ID #{sid} tidak ditemukan."));
        }
    }

    let doc_number = match opt_trimmed(input.document_number) {
        Some(num) => {
            if case_document_number_exists(conn, &num, input.id)? {
                return Err(format!(
                    "Nomor dokumen '{num}' sudah digunakan. Gunakan nomor lain atau klik tombol nomor otomatis."
                ));
            }
            num
        }
        None => generate_case_document_number_on_conn(conn, norm_type, Some(&event_date))?,
    };

    let student_id = input.student_id.filter(|&id| id > 0);
    let student_label = if let Some(sid) = student_id {
        conn.query_row(
            "SELECT full_name || ' (' || class_name || ')' FROM students WHERE id = $1;",
            [sid],
            |r| r.get::<_, String>(0),
        )
        .unwrap_or_else(|_| json_str(&payload_val, "studentName").to_string())
    } else {
        json_str(&payload_val, "studentName").to_string()
    };

    let summary = if input.summary.trim().is_empty() {
        derive_case_doc_summary(norm_type, &student_label, &payload_val)
    } else {
        input.summary.trim().to_string()
    };

    let counselor_id = opt_trimmed(input.counselor_id);
    let allow_share = !matches!(norm_type, "case_conference" | "referral");
    let share_opt = input.share_with_parent.map(|v| if allow_share && v { 1i64 } else { 0i64 });
    let doc_id = if let Some(existing_id) = input.id.filter(|&id| id > 0) {
        let updated = conn
            .execute(
                "UPDATE bk_case_documents
                 SET doc_type = $1,
                     document_number = $2,
                     student_id = $3,
                     event_date = $4,
                     event_time = $5,
                     location = $6,
                     payload_json = $7,
                     summary = $8,
                     counselor_id = COALESCE($9, counselor_id),
                     share_with_parent = CASE WHEN $10 IS NOT NULL THEN $10 WHEN $1 IN ('case_conference', 'referral') THEN 0 ELSE share_with_parent END,
                     updated_at = datetime('now')
                 WHERE id = $11;",
                params![
                    norm_type,
                    doc_number,
                    student_id,
                    event_date,
                    input.event_time.trim(),
                    input.location.trim(),
                    input.payload_json,
                    summary,
                    counselor_id,
                    share_opt,
                    existing_id,
                ],
            )
            .map_err(|err| format!("Gagal memperbarui dokumen kasus POP BK: {err}"))?;
        if updated == 0 {
            return Err(format!("Dokumen kasus #{existing_id} tidak ditemukan."));
        }
        existing_id
    } else {
        let share_int = share_opt.unwrap_or(0);
        conn.execute(
            "INSERT INTO bk_case_documents (
                doc_type, document_number, student_id, event_date, event_time,
                location, payload_json, summary, counselor_id, share_with_parent, updated_at
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,datetime('now'));",
            params![
                norm_type,
                doc_number,
                student_id,
                event_date,
                input.event_time.trim(),
                input.location.trim(),
                input.payload_json,
                summary,
                counselor_id,
                share_int,
            ],
        )
        .map_err(|err| format!("Gagal menyimpan dokumen kasus POP BK: {err}"))?;
        conn.last_insert_rowid()
    };

    let document = read_case_document_by_id(conn, doc_id)?;
    let journal_entry = if input.sync_to_journal
        && (norm_type == "home_visit" || norm_type == "case_conference")
    {
        Some(sync_case_doc_to_journal_on_conn(conn, &document, &payload_val)?)
    } else {
        None
    };

    Ok(SaveBkCaseDocumentResult {
        document,
        journal_entry,
    })
}

pub fn save_bk_case_document(
    db_state: &DbState,
    input: SaveBkCaseDocumentInput,
) -> Result<SaveBkCaseDocumentResult, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    save_bk_case_document_on_conn(conn, input)
}

pub fn delete_bk_case_document_on_conn(conn: &Connection, id: i64) -> Result<(), String> {
    if id <= 0 {
        return Err("ID dokumen kasus tidak valid.".to_string());
    }
    soft_delete_row(conn, "bk_case_documents", "id", &id.to_string())?;
    Ok(())
}

pub fn delete_bk_case_document(db_state: &DbState, id: i64) -> Result<(), String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    delete_bk_case_document_on_conn(conn, id)
}

// ==================== MULTI-GURU BK, ROMBEL ASUH & DASBOR KEPALA SEKOLAH ====================

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BkCounselor {
    pub id: String,
    pub name: String,
    pub nip: String,
    pub role: String,
    pub phone: String,
    pub is_active: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveBkCounselorInput {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub nip: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub phone: String,
    pub is_active: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BkClassAssignment {
    pub id: String,
    pub counselor_id: String,
    pub counselor_name: String,
    pub academic_year: String,
    pub class_name: String,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClassAssignmentMatrixRow {
    pub class_name: String,
    pub grade_level: String,
    pub student_count: i64,
    pub assignment_id: Option<String>,
    pub counselor_id: Option<String>,
    pub counselor_name: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssignClassCounselorInput {
    pub academic_year: String,
    pub class_name: String,
    pub counselor_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrincipalDashboardFilter {
    pub academic_year: String,
    #[serde(default)]
    pub semester: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrincipalKeyMetrics {
    pub total_active_students: usize,
    pub total_classes: usize,
    pub active_counselors_count: usize,
    pub unassigned_classes_count: usize,
    pub total_services_realized: usize,
    pub rpl_total: usize,
    pub rpl_terlaksana: usize,
    pub rpl_terjadwal: usize,
    pub rpl_draft: usize,
    pub rpl_tertunda: usize,
    pub rpl_completion_percent: f64,
    pub early_warning_students_count: usize,
    pub behavior_early_warning_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CounselorWorkloadStat {
    pub counselor_id: String,
    pub counselor_name: String,
    pub role: String,
    pub assigned_classes_count: usize,
    pub assigned_students_count: usize,
    pub ideal_ratio_max_students: usize,
    pub rpl_total: usize,
    pub rpl_terlaksana: usize,
    pub journal_services_count: usize,
    pub counseling_sessions_count: usize,
    pub follow_up_docs_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GradeLevelServiceStat {
    pub grade_level: String,
    pub classes_count: usize,
    pub students_count: usize,
    pub early_warning_count: usize,
    pub rpl_total: usize,
    pub rpl_terlaksana: usize,
    pub services_realized_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainDistributionStat {
    pub domain: String,
    pub rpl_count: usize,
    pub journal_count: usize,
    pub akpd_affected_students: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentDistributionStat {
    pub component: String,
    pub rpl_count: usize,
    pub journal_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopAssessmentTrendItem {
    pub question_id: String,
    pub item_number: i64,
    pub domain: String,
    pub topic: String,
    pub is_critical: bool,
    pub respondent_count: usize,
    pub percentage: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowUpSummaryStat {
    pub home_visit_count: usize,
    pub case_conference_count: usize,
    pub referral_count: usize,
    pub informed_consent_count: usize,
    pub total_follow_ups: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrincipalDashboardSummary {
    pub academic_year: String,
    pub semester: String,
    pub school_name: String,
    pub education_level: String,
    pub principal_name: String,
    pub principal_nip: String,
    pub coordinator_name: String,
    pub key_metrics: PrincipalKeyMetrics,
    pub counselor_workloads: Vec<CounselorWorkloadStat>,
    pub grade_level_stats: Vec<GradeLevelServiceStat>,
    pub domain_distribution: Vec<DomainDistributionStat>,
    pub component_distribution: Vec<ComponentDistributionStat>,
    pub top_assessment_trends: Vec<TopAssessmentTrendItem>,
    pub follow_up_summary: FollowUpSummaryStat,
}

fn generate_random_id(prefix: &str) -> Result<String, String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).map_err(|_| "Gagal menghasilkan ID unik.".to_string())?;
    let mut hex = String::with_capacity(16);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    Ok(format!("{prefix}-{hex}"))
}

pub fn normalize_counselor_role(raw: &str) -> &'static str {
    let lower = raw.trim().to_ascii_lowercase();
    if lower == "koordinator" || lower.contains("koordinator") {
        "koordinator"
    } else {
        "guru_bk"
    }
}

pub fn normalize_class_key(raw: &str) -> String {
    raw.trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn infer_grade_level_from_class(grade_level: &str, class_name: &str) -> String {
    let explicit = grade_level.trim();
    if !explicit.is_empty() {
        return explicit.to_string();
    }
    let upper = class_name.trim().to_ascii_uppercase();
    for prefix in [
        "XII", "XI", "X", "IX", "VIII", "VII", "VI", "V", "IV", "III", "II", "I", "12", "11",
        "10", "9", "8", "7", "6", "5", "4", "3", "2", "1",
    ] {
        if let Some(rest) = upper.strip_prefix(prefix)
            && (rest.is_empty()
                || !rest.chars().next().is_some_and(|c| c.is_ascii_alphanumeric()))
        {
            return prefix.to_string();
        }
    }
    if let Some(tok) = upper.split(|c: char| !c.is_ascii_alphanumeric()).find(|s| !s.is_empty())
    {
        return tok.to_string();
    }
    "Umum".to_string()
}

fn read_counselor_by_id(conn: &Connection, id: &str) -> Result<BkCounselor, String> {
    conn.query_row(
        "SELECT id, name, COALESCE(nip, ''), role, COALESCE(phone, ''),
                is_active, COALESCE(created_at, ''), COALESCE(updated_at, '')
         FROM bk_counselors
         WHERE deleted_at IS NULL AND id = $1;",
        [id],
        |r| {
            Ok(BkCounselor {
                id: r.get(0)?,
                name: r.get(1)?,
                nip: r.get(2)?,
                role: r.get(3)?,
                phone: r.get(4)?,
                is_active: r.get::<_, i64>(5).unwrap_or(1) != 0,
                created_at: r.get(6)?,
                updated_at: r.get(7)?,
            })
        },
    )
    .map_err(|err| format!("Data Guru BK '{id}' tidak ditemukan: {err}"))
}

pub fn list_bk_counselors_on_conn(
    conn: &Connection,
    include_inactive: bool,
) -> Result<Vec<BkCounselor>, String> {
    ensure_default_counselor_if_empty_on_conn(conn)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, name, COALESCE(nip, ''), role, COALESCE(phone, ''),
                    is_active, COALESCE(created_at, ''), COALESCE(updated_at, '')
             FROM bk_counselors
             WHERE deleted_at IS NULL AND ($1 <> 0 OR is_active = 1)
             ORDER BY CASE role WHEN 'koordinator' THEN 0 ELSE 1 END, is_active DESC, lower(name) ASC;",
        )
        .map_err(|err| format!("Gagal menyiapkan daftar Guru BK: {err}"))?;
    let rows = stmt
        .query_map([if include_inactive { 1i64 } else { 0i64 }], |r| {
            Ok(BkCounselor {
                id: r.get(0)?,
                name: r.get(1)?,
                nip: r.get(2)?,
                role: r.get(3)?,
                phone: r.get(4)?,
                is_active: r.get::<_, i64>(5).unwrap_or(1) != 0,
                created_at: r.get(6)?,
                updated_at: r.get(7)?,
            })
        })
        .map_err(|err| format!("Gagal membaca daftar Guru BK: {err}"))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|err| format!("Gagal memindai baris Guru BK: {err}"))?);
    }
    Ok(out)
}

pub fn list_bk_counselors(
    db_state: &DbState,
    include_inactive: Option<bool>,
) -> Result<Vec<BkCounselor>, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    list_bk_counselors_on_conn(conn, include_inactive.unwrap_or(true))
}

pub fn save_bk_counselor_on_conn(
    conn: &Connection,
    input: SaveBkCounselorInput,
) -> Result<BkCounselor, String> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err("Nama Guru BK wajib diisi.".to_string());
    }
    let nip = input.nip.trim();
    let role = normalize_counselor_role(&input.role);
    let phone = input.phone.trim();
    let is_active = input.is_active.unwrap_or(true);

    let existing_id = opt_trimmed(input.id);
    if let Some(ref cid) = existing_id {
        if !is_active {
            let other_active: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM bk_counselors WHERE is_active = 1 AND id <> $1;",
                    [cid],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            if other_active == 0 {
                return Err(
                    "Minimal harus ada satu Guru BK aktif di sekolah sebelum menonaktifkan anggota ini."
                        .to_string(),
                );
            }
        }
        let updated = conn
            .execute(
                "UPDATE bk_counselors
                 SET name = $1, nip = $2, role = $3, phone = $4, is_active = $5, updated_at = datetime('now')
                 WHERE id = $6;",
                params![name, nip, role, phone, if is_active { 1i64 } else { 0i64 }, cid],
            )
            .map_err(|err| format!("Gagal memperbarui data Guru BK: {err}"))?;
        if updated == 0 {
            return Err(format!("Data Guru BK '{cid}' tidak ditemukan."));
        }
        read_counselor_by_id(conn, cid)
    } else {
        let new_id = generate_random_id("cns")?;
        conn.execute(
            "INSERT INTO bk_counselors (
                id, name, nip, role, phone, is_active, created_at, updated_at
             ) VALUES ($1, $2, $3, $4, $5, $6, datetime('now'), datetime('now'));",
            params![new_id, name, nip, role, phone, if is_active { 1i64 } else { 0i64 }],
        )
        .map_err(|err| format!("Gagal menambahkan Guru BK baru: {err}"))?;
        read_counselor_by_id(conn, &new_id)
    }
}

pub fn save_bk_counselor(
    db_state: &DbState,
    input: SaveBkCounselorInput,
) -> Result<BkCounselor, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    save_bk_counselor_on_conn(conn, input)
}

pub fn set_bk_counselor_active_on_conn(
    conn: &Connection,
    id: &str,
    is_active: bool,
) -> Result<BkCounselor, String> {
    let cid = id.trim();
    if cid.is_empty() {
        return Err("ID Guru BK tidak valid.".to_string());
    }
    if !is_active {
        let other_active: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM bk_counselors WHERE is_active = 1 AND id <> $1;",
                [cid],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if other_active == 0 {
            return Err(
                "Minimal harus ada satu Guru BK aktif di sekolah.".to_string(),
            );
        }
    }
    let updated = conn
        .execute(
            "UPDATE bk_counselors SET is_active = $1, updated_at = datetime('now') WHERE id = $2;",
            params![if is_active { 1i64 } else { 0i64 }, cid],
        )
        .map_err(|err| format!("Gagal mengubah status aktif Guru BK: {err}"))?;
    if updated == 0 {
        return Err(format!("Data Guru BK '{cid}' tidak ditemukan."));
    }
    read_counselor_by_id(conn, cid)
}

pub fn set_bk_counselor_active(
    db_state: &DbState,
    id: String,
    is_active: bool,
) -> Result<BkCounselor, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    set_bk_counselor_active_on_conn(conn, &id, is_active)
}

pub fn list_bk_class_assignments_on_conn(
    conn: &Connection,
    academic_year: &str,
) -> Result<Vec<BkClassAssignment>, String> {
    let year = academic_year.trim();
    let mut stmt = conn
        .prepare(
            "SELECT a.id, a.counselor_id, COALESCE(c.name, ''), a.academic_year, a.class_name,
                    COALESCE(a.created_at, '')
             FROM bk_class_assignments a
             LEFT JOIN bk_counselors c ON c.id = a.counselor_id AND c.deleted_at IS NULL
             WHERE a.deleted_at IS NULL AND ($1 = '' OR a.academic_year = $1)
             ORDER BY a.class_name ASC;",
        )
        .map_err(|err| format!("Gagal menyiapkan daftar pembagian rombel asuh: {err}"))?;
    let rows = stmt
        .query_map([year], |r| {
            Ok(BkClassAssignment {
                id: r.get(0)?,
                counselor_id: r.get(1)?,
                counselor_name: r.get(2)?,
                academic_year: r.get(3)?,
                class_name: r.get(4)?,
                created_at: r.get(5)?,
            })
        })
        .map_err(|err| format!("Gagal membaca pembagian rombel asuh: {err}"))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|err| format!("Gagal memindai baris rombel asuh: {err}"))?);
    }
    Ok(out)
}

pub fn list_bk_class_assignments(
    db_state: &DbState,
    academic_year: String,
) -> Result<Vec<BkClassAssignment>, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    list_bk_class_assignments_on_conn(conn, &academic_year)
}

pub fn get_class_assignment_matrix_on_conn(
    conn: &Connection,
    academic_year: &str,
) -> Result<Vec<ClassAssignmentMatrixRow>, String> {
    ensure_default_counselor_if_empty_on_conn(conn)?;
    let year = academic_year.trim();

    let mut class_stats: HashMap<String, (String, String, i64)> = HashMap::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT trim(class_name) AS cls, COALESCE(MAX(NULLIF(trim(grade_level), '')), ''), COUNT(*)
                 FROM students
                 WHERE deleted_at IS NULL
                   AND lower(trim(status)) IN ('active', 'aktif')
                   AND trim(class_name) <> ''
                 GROUP BY trim(class_name);",
            )
            .map_err(|err| format!("Gagal mengelompokkan rombel siswa aktif: {err}"))?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let cls: String = r.get(0).unwrap_or_default();
            let grade_raw: String = r.get(1).unwrap_or_default();
            let cnt: i64 = r.get(2).unwrap_or(0);
            let key = normalize_class_key(&cls);
            if key.is_empty() {
                continue;
            }
            let entry = class_stats.entry(key).or_insert_with(|| {
                (
                    cls.clone(),
                    infer_grade_level_from_class(&grade_raw, &cls),
                    0,
                )
            });
            entry.2 += cnt;
        }
    }

    let mut assignment_by_key: HashMap<String, BkClassAssignment> = HashMap::new();
    for asg in list_bk_class_assignments_on_conn(conn, year)? {
        let key = normalize_class_key(&asg.class_name);
        if key.is_empty() {
            continue;
        }
        class_stats.entry(key.clone()).or_insert_with(|| {
            (
                asg.class_name.clone(),
                infer_grade_level_from_class("", &asg.class_name),
                0,
            )
        });
        assignment_by_key.insert(key, asg);
    }

    let mut result: Vec<ClassAssignmentMatrixRow> = class_stats
        .into_iter()
        .map(|(key, (class_name, grade_level, student_count))| {
            let asg = assignment_by_key.get(&key);
            ClassAssignmentMatrixRow {
                class_name,
                grade_level,
                student_count,
                assignment_id: asg.map(|a| a.id.clone()),
                counselor_id: asg.map(|a| a.counselor_id.clone()),
                counselor_name: asg.map(|a| a.counselor_name.clone()),
            }
        })
        .collect();
    result.sort_by(|a, b| a.class_name.cmp(&b.class_name));
    Ok(result)
}

pub fn get_class_assignment_matrix(
    db_state: &DbState,
    academic_year: String,
) -> Result<Vec<ClassAssignmentMatrixRow>, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    get_class_assignment_matrix_on_conn(conn, &academic_year)
}

pub fn assign_class_counselor_on_conn(
    conn: &Connection,
    input: AssignClassCounselorInput,
) -> Result<Option<BkClassAssignment>, String> {
    let academic_year = input.academic_year.trim();
    let class_name = input.class_name.trim();
    if academic_year.is_empty() || class_name.is_empty() {
        return Err("Tahun pelajaran dan nama rombel wajib diisi.".to_string());
    }

    let target_counselor_id = opt_trimmed(input.counselor_id);
    let Some(cid) = target_counselor_id else {
        conn.execute(
            "DELETE FROM bk_class_assignments
             WHERE academic_year = $1 AND lower(trim(class_name)) = lower(trim($2));",
            params![academic_year, class_name],
        )
        .map_err(|err| format!("Gagal melepas penugasan rombel '{class_name}': {err}"))?;
        return Ok(None);
    };

    let (counselor_name, is_active): (String, i64) = conn
        .query_row(
            "SELECT name, is_active FROM bk_counselors WHERE id = $1;",
            [&cid],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| format!("Guru BK '{cid}' tidak ditemukan."))?;
    if is_active == 0 {
        return Err(format!(
            "Guru BK '{counselor_name}' berstatus nonaktif dan tidak dapat menerima rombel asuh."
        ));
    }

    // Bersihkan variasi spasi/kapitalisasi rombel yang sama pada tahun pelajaran ini sebelum upsert.
    conn.execute(
        "DELETE FROM bk_class_assignments
         WHERE academic_year = $1
           AND lower(trim(class_name)) = lower(trim($2))
           AND class_name <> $2;",
        params![academic_year, class_name],
    )
    .map_err(|err| format!("Gagal menormalkan pemetaan rombel '{class_name}': {err}"))?;

    let new_id = generate_random_id("asg")?;
    conn.execute(
        "INSERT INTO bk_class_assignments (
            id, counselor_id, academic_year, class_name, created_at
         ) VALUES ($1, $2, $3, $4, datetime('now'))
         ON CONFLICT(academic_year, class_name) DO UPDATE SET
            counselor_id = excluded.counselor_id;",
        params![new_id, cid, academic_year, class_name],
    )
    .map_err(|err| format!("Gagal menyimpan pembagian rombel '{class_name}': {err}"))?;

    let row = conn
        .query_row(
            "SELECT a.id, a.counselor_id, COALESCE(c.name, ''), a.academic_year, a.class_name,
                    COALESCE(a.created_at, '')
             FROM bk_class_assignments a
             LEFT JOIN bk_counselors c ON c.id = a.counselor_id
             WHERE a.academic_year = $1 AND a.class_name = $2
             LIMIT 1;",
            params![academic_year, class_name],
            |r| {
                Ok(BkClassAssignment {
                    id: r.get(0)?,
                    counselor_id: r.get(1)?,
                    counselor_name: r.get(2)?,
                    academic_year: r.get(3)?,
                    class_name: r.get(4)?,
                    created_at: r.get(5)?,
                })
            },
        )
        .map_err(|err| format!("Gagal membaca pemetaan rombel tersimpan: {err}"))?;
    Ok(Some(row))
}

pub fn assign_class_counselor(
    db_state: &DbState,
    input: AssignClassCounselorInput,
) -> Result<Option<BkClassAssignment>, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    assign_class_counselor_on_conn(conn, input)
}

fn extract_class_key_from_sasaran(sasaran: &str, known_class_keys: &HashSet<String>) -> Option<String> {
    let direct = normalize_class_key(sasaran);
    if known_class_keys.contains(&direct) {
        return Some(direct);
    }
    if let (Some(open), Some(close)) = (sasaran.rfind('('), sasaran.rfind(')'))
        && close > open
    {
        let inner = normalize_class_key(&sasaran[open + 1..close]);
        if known_class_keys.contains(&inner) {
            return Some(inner);
        }
    }
    None
}

pub fn get_principal_dashboard_summary_on_conn(
    conn: &Connection,
    filter: PrincipalDashboardFilter,
) -> Result<PrincipalDashboardSummary, String> {
    ensure_default_counselor_if_empty_on_conn(conn)?;

    let (school_name, education_level, principal_name, principal_nip, coordinator_name, default_year): (
        String,
        String,
        String,
        String,
        String,
        String,
    ) = conn
        .query_row(
            "SELECT COALESCE(school_name, 'Sekolah'), COALESCE(education_level, 'SMA'),
                    COALESCE(principal_name, ''), COALESCE(principal_nip, ''),
                    COALESCE(coordinator_name, ''), COALESCE(active_academic_year, '2025/2026')
             FROM school_settings
             WHERE id = 1
             LIMIT 1;",
            [],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .unwrap_or_else(|_| {
            (
                "Sekolah".to_string(),
                "SMA".to_string(),
                String::new(),
                String::new(),
                String::new(),
                "2025/2026".to_string(),
            )
        });

    let acad_year = if filter.academic_year.trim().is_empty() {
        default_year
    } else {
        filter.academic_year.trim().to_string()
    };
    let sem_raw = filter.semester.as_deref().map(str::trim).unwrap_or("ALL");
    let norm_sem = if sem_raw.eq_ignore_ascii_case("Ganjil") {
        "Ganjil".to_string()
    } else if sem_raw.eq_ignore_ascii_case("Genap") {
        "Genap".to_string()
    } else {
        "ALL".to_string()
    };
    let period_mode = match norm_sem.as_str() {
        "Ganjil" => "Semester Ganjil",
        "Genap" => "Semester Genap",
        _ => "Tahun Pelajaran",
    };

    // 1. Guru BK aktif & pemetaan rombel asuh pada Tahun Pelajaran terpilih
    let active_counselors = list_bk_counselors_on_conn(conn, false)?;
    let assignments = list_bk_class_assignments_on_conn(conn, &acad_year)?;
    let mut class_to_counselor: HashMap<String, String> = HashMap::new();
    let mut counselor_classes: HashMap<String, HashSet<String>> = HashMap::new();
    for asg in &assignments {
        let ckey = normalize_class_key(&asg.class_name);
        if ckey.is_empty() {
            continue;
        }
        class_to_counselor.insert(ckey.clone(), asg.counselor_id.clone());
        counselor_classes
            .entry(asg.counselor_id.clone())
            .or_default()
            .insert(ckey);
    }

    // 2. Siswa aktif (HANYA kolom non-sensitif: id, class_name, grade_level, risk_flag)
    struct StudentMeta {
        id: i64,
        grade: String,
        risk_flag: i64,
    }
    let mut active_students: Vec<StudentMeta> = Vec::new();
    let mut student_by_id: HashMap<i64, (String, String)> = HashMap::new();
    let mut active_classes: HashSet<String> = HashSet::new();
    let mut grade_classes: HashMap<String, HashSet<String>> = HashMap::new();
    let mut grade_students_count: HashMap<String, usize> = HashMap::new();
    let mut counselor_students_count: HashMap<String, usize> = HashMap::new();

    {
        let mut stmt = conn
            .prepare(
                "SELECT id, COALESCE(class_name, ''), COALESCE(grade_level, ''), COALESCE(risk_flag, 0)
                 FROM students
                 WHERE deleted_at IS NULL AND lower(trim(status)) IN ('active', 'aktif');",
            )
            .map_err(|err| format!("Gagal membaca agregat siswa aktif: {err}"))?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let sid: i64 = r.get(0).unwrap_or(0);
            let cls: String = r.get(1).unwrap_or_default();
            let grade_raw: String = r.get(2).unwrap_or_default();
            let risk_flag: i64 = r.get(3).unwrap_or(0);
            let class_key = normalize_class_key(&cls);
            let grade = infer_grade_level_from_class(&grade_raw, &cls);
            if !class_key.is_empty() {
                active_classes.insert(class_key.clone());
                grade_classes.entry(grade.clone()).or_default().insert(class_key.clone());
                if let Some(cid) = class_to_counselor.get(&class_key) {
                    *counselor_students_count.entry(cid.clone()).or_default() += 1;
                }
            }
            *grade_students_count.entry(grade.clone()).or_default() += 1;
            student_by_id.insert(sid, (class_key.clone(), grade.clone()));
            active_students.push(StudentMeta {
                id: sid,
                grade,
                risk_flag,
            });
        }
    }

    let unassigned_classes_count = active_classes
        .iter()
        .filter(|ckey| !class_to_counselor.contains_key(*ckey))
        .count();

    // 3. Early Warning agregat (tanpa mengekspos teks catatan perilaku atau detail jawaban pribadi)
    let mut critical_qids: HashSet<String> = HashSet::new();
    struct AkpdItemMeta {
        item_number: i64,
        domain: String,
        topic: String,
        is_critical: bool,
    }
    let mut akpd_meta_by_id: HashMap<String, AkpdItemMeta> = HashMap::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, item_number, domain, COALESCE(NULLIF(trim(default_rpl_topic), ''), statement), is_critical
                 FROM akpd_questions;",
            )
            .map_err(|err| format!("Gagal membaca katalog butir AKPD: {err}"))?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let qid: String = r.get(0).unwrap_or_default();
            let item_number: i64 = r.get(1).unwrap_or(0);
            let domain = normalize_domain(&r.get::<_, String>(2).unwrap_or_default()).to_string();
            let topic: String = r.get(3).unwrap_or_default();
            let is_critical = r.get::<_, i64>(4).unwrap_or(0) != 0;
            if is_critical {
                critical_qids.insert(qid.clone());
            }
            akpd_meta_by_id.insert(
                qid,
                AkpdItemMeta {
                    item_number,
                    domain,
                    topic,
                    is_critical,
                },
            );
        }
    }

    let mut akpd_critical_students: HashSet<i64> = HashSet::new();
    let mut akpd_item_counts: HashMap<String, usize> = HashMap::new();
    let mut akpd_domain_students: HashMap<&'static str, HashSet<i64>> = HashMap::new();
    let mut akpd_respondents_count: usize = 0;
    {
        let mut stmt = conn
            .prepare(
                "SELECT student_id, answers_json
                 FROM akpd_responses
                 WHERE trim(academic_year) = '' OR academic_year = $1;",
            )
            .map_err(|err| format!("Gagal membaca agregat respons AKPD: {err}"))?;
        let mut rows = stmt.query([&acad_year]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let sid: i64 = r.get(0).unwrap_or(0);
            if !student_by_id.contains_key(&sid) {
                continue;
            }
            akpd_respondents_count += 1;
            let raw_ans: String = r.get(1).unwrap_or_default();
            if let Ok(JsonValue::Array(arr)) = serde_json::from_str::<JsonValue>(&raw_ans) {
                let mut seen_for_student: HashSet<String> = HashSet::new();
                for v in arr {
                    let Some(qid) = v.as_str() else { continue };
                    if !seen_for_student.insert(qid.to_string()) {
                        continue;
                    }
                    if critical_qids.contains(qid) {
                        akpd_critical_students.insert(sid);
                    }
                    if let Some(meta) = akpd_meta_by_id.get(qid) {
                        *akpd_item_counts.entry(qid.to_string()).or_default() += 1;
                        akpd_domain_students
                            .entry(normalize_domain(&meta.domain))
                            .or_default()
                            .insert(sid);
                    }
                }
            }
        }
    }

    let mut beh_points_by_student: HashMap<i64, i64> = HashMap::new();
    let mut beh_alpa_by_student: HashMap<i64, usize> = HashMap::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT student_id, category, points, description
                 FROM behavior_logs;",
            )
            .map_err(|err| format!("Gagal memeriksa indikator perilaku untuk Early Warning: {err}"))?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let sid: i64 = r.get(0).unwrap_or(0);
            let cat: String = r.get(1).unwrap_or_default();
            if !cat.trim().eq_ignore_ascii_case("Pelanggaran") {
                continue;
            }
            let pts: i64 = r.get(2).unwrap_or(0);
            let desc: String = r.get(3).unwrap_or_default();
            *beh_points_by_student.entry(sid).or_default() += pts.abs();
            let lower = desc.to_ascii_lowercase();
            if lower.contains("alpa")
                || lower.contains("tanpa keterangan")
                || lower.contains("bolos")
            {
                *beh_alpa_by_student.entry(sid).or_default() += 1;
            }
        }
    }

    let mut early_warning_ids: HashSet<i64> = HashSet::new();
    let mut grade_ew_count: HashMap<String, usize> = HashMap::new();
    for st in &active_students {
        let is_ew = st.risk_flag != 0
            || akpd_critical_students.contains(&st.id)
            || beh_points_by_student.get(&st.id).copied().unwrap_or(0) >= 50
            || beh_alpa_by_student.get(&st.id).copied().unwrap_or(0) >= 3;
        if is_ew {
            early_warning_ids.insert(st.id);
            *grade_ew_count.entry(st.grade.clone()).or_default() += 1;
        }
    }

    // 4. Agregasi Jurnal BK, RPL, Konseling, dan Tindak Lanjut (HANYA metadata & hitungan)
    let mut seen_rpl_ids: HashSet<i64> = HashSet::new();
    let mut seen_counseling_ids: HashSet<i64> = HashSet::new();

    let mut domain_rpl_count: HashMap<&'static str, usize> = HashMap::new();
    let mut domain_journal_count: HashMap<&'static str, usize> = HashMap::new();
    let mut comp_rpl_count: HashMap<&'static str, usize> = HashMap::new();
    let mut comp_journal_count: HashMap<&'static str, usize> = HashMap::new();

    let mut counselor_rpl_total: HashMap<String, usize> = HashMap::new();
    let mut counselor_rpl_done: HashMap<String, usize> = HashMap::new();
    let mut counselor_journals: HashMap<String, usize> = HashMap::new();
    let mut counselor_counseling: HashMap<String, usize> = HashMap::new();
    let mut counselor_follow_ups: HashMap<String, usize> = HashMap::new();

    let mut grade_rpl_total: HashMap<String, usize> = HashMap::new();
    let mut grade_rpl_done: HashMap<String, usize> = HashMap::new();
    let mut grade_services: HashMap<String, usize> = HashMap::new();

    let mut total_services_realized: usize = 0;

    // 4a. Jurnal BK
    {
        let mut stmt = conn
            .prepare(
                "SELECT tanggal, bidang_layanan, komponen_layanan, sasaran, source_type, source_id, counselor_id
                 FROM bk_journals
                 WHERE deleted_at IS NULL;",
            )
            .map_err(|err| format!("Gagal membaca agregat Jurnal BK: {err}"))?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let tanggal: String = r.get(0).unwrap_or_default();
            if !date_matches_period(&tanggal, period_mode, "", &acad_year) {
                continue;
            }
            let dom = normalize_domain(&r.get::<_, String>(1).unwrap_or_default());
            let comp = normalize_component_4(&r.get::<_, String>(2).unwrap_or_default());
            let sasaran: String = r.get(3).unwrap_or_default();
            let src_type: String = r.get(4).unwrap_or_default();
            let src_id: Option<i64> = r.get(5).ok().flatten();
            let cid_opt: Option<String> = r.get(6).ok().flatten().filter(|s: &String| !s.trim().is_empty());

            if let Some(sid) = src_id {
                if src_type == "rpl" {
                    seen_rpl_ids.insert(sid);
                } else if src_type == "counseling" {
                    seen_counseling_ids.insert(sid);
                }
            }

            total_services_realized += 1;
            *domain_journal_count.entry(dom).or_default() += 1;
            *comp_journal_count.entry(comp).or_default() += 1;

            let ckey = extract_class_key_from_sasaran(&sasaran, &active_classes);
            let resolved_cid = cid_opt.or_else(|| ckey.as_ref().and_then(|k| class_to_counselor.get(k).cloned()));
            if let Some(cid) = resolved_cid {
                *counselor_journals.entry(cid).or_default() += 1;
            }
            if let Some(k) = ckey {
                let gr = infer_grade_level_from_class("", &k);
                *grade_services.entry(gr).or_default() += 1;
            }
        }
    }

    // 4b. RPL Deep Learning
    let mut rpl_total: usize = 0;
    let mut rpl_terlaksana: usize = 0;
    let mut rpl_terjadwal: usize = 0;
    let mut rpl_draft: usize = 0;
    let mut rpl_tertunda: usize = 0;
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, academic_year, semester, target_class, service_domain, komponen_pop,
                        service_component, status, counselor_id
                 FROM rpl_documents
                 WHERE deleted_at IS NULL;",
            )
            .map_err(|err| format!("Gagal membaca agregat RPL Deep Learning: {err}"))?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let id: i64 = r.get(0).unwrap_or(0);
            let r_year: String = r.get(1).unwrap_or_default();
            let r_sem: String = r.get(2).unwrap_or_default();
            if r_year.trim() != acad_year {
                continue;
            }
            if norm_sem != "ALL" && !r_sem.trim().eq_ignore_ascii_case(&norm_sem) {
                continue;
            }
            let target_class: String = r.get(3).unwrap_or_default();
            let dom = normalize_domain(&r.get::<_, String>(4).unwrap_or_default());
            let pop_raw: String = r.get(5).unwrap_or_default();
            let svc_raw: String = r.get(6).unwrap_or_default();
            let comp = normalize_component_4(if pop_raw.trim().is_empty() { &svc_raw } else { &pop_raw });
            let status_raw: String = r.get(7).unwrap_or_else(|_| "draft".to_string());
            let cid_opt: Option<String> = r.get(8).ok().flatten().filter(|s: &String| !s.trim().is_empty());

            rpl_total += 1;
            let norm_status = match status_raw.trim().to_ascii_lowercase().as_str() {
                "terlaksana" => {
                    rpl_terlaksana += 1;
                    "terlaksana"
                }
                "terjadwal" => {
                    rpl_terjadwal += 1;
                    "terjadwal"
                }
                "tertunda" => {
                    rpl_tertunda += 1;
                    "tertunda"
                }
                _ => {
                    rpl_draft += 1;
                    "draft"
                }
            };

            *domain_rpl_count.entry(dom).or_default() += 1;
            *comp_rpl_count.entry(comp).or_default() += 1;

            let ckey = normalize_class_key(&target_class);
            let resolved_cid = cid_opt.or_else(|| class_to_counselor.get(&ckey).cloned());
            if let Some(cid) = resolved_cid {
                *counselor_rpl_total.entry(cid.clone()).or_default() += 1;
                if norm_status == "terlaksana" {
                    *counselor_rpl_done.entry(cid).or_default() += 1;
                }
            }
            if !ckey.is_empty() && ckey != "semuakelas" {
                let gr = infer_grade_level_from_class("", &target_class);
                *grade_rpl_total.entry(gr.clone()).or_default() += 1;
                if norm_status == "terlaksana" {
                    *grade_rpl_done.entry(gr.clone()).or_default() += 1;
                }
                if norm_status == "terlaksana" && !seen_rpl_ids.contains(&id) {
                    *grade_services.entry(gr).or_default() += 1;
                }
            }

            if norm_status == "terlaksana" && !seen_rpl_ids.contains(&id) {
                total_services_realized += 1;
                *domain_journal_count.entry(dom).or_default() += 1;
                *comp_journal_count.entry(comp).or_default() += 1;
            }
        }
    }

    // 4c. Konseling (HANYA id, student_id, session_date, counselor_id — DILARANG MEMBACA CATATAN KONSELING)
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, student_id, session_date, counselor_id
                 FROM counseling_records;",
            )
            .map_err(|err| format!("Gagal membaca hitungan sesi konseling: {err}"))?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let id: i64 = r.get(0).unwrap_or(0);
            let student_id: i64 = r.get(1).unwrap_or(0);
            let sdate: String = r.get(2).unwrap_or_default();
            let cid_opt: Option<String> = r.get(3).ok().flatten().filter(|s: &String| !s.trim().is_empty());

            if !date_matches_period(&sdate, period_mode, "", &acad_year) {
                continue;
            }
            let st_meta = student_by_id.get(&student_id);
            let resolved_cid = cid_opt.or_else(|| {
                st_meta.and_then(|(ckey, _)| class_to_counselor.get(ckey).cloned())
            });
            if let Some(cid) = resolved_cid {
                *counselor_counseling.entry(cid).or_default() += 1;
            }
            if !seen_counseling_ids.contains(&id) {
                total_services_realized += 1;
                *comp_journal_count.entry("Layanan Responsif").or_default() += 1;
                if let Some((_, gr)) = st_meta {
                    *grade_services.entry(gr.clone()).or_default() += 1;
                }
            }
        }
    }

    // 4d. Tindak Lanjut Kasus (HANYA doc_type, student_id, event_date, counselor_id — DILARANG MEMBACA payload_json/summary)
    let mut home_visit_count: usize = 0;
    let mut case_conference_count: usize = 0;
    let mut referral_count: usize = 0;
    let mut informed_consent_count: usize = 0;
    {
        let mut stmt = conn
            .prepare(
                "SELECT doc_type, student_id, event_date, counselor_id
                 FROM bk_case_documents
                 WHERE deleted_at IS NULL;",
            )
            .map_err(|err| format!("Gagal membaca rekap tindak lanjut kasus: {err}"))?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let dtype: String = r.get(0).unwrap_or_default();
            let student_id: Option<i64> = r.get(1).ok().flatten();
            let edate: String = r.get(2).unwrap_or_default();
            let cid_opt: Option<String> = r.get(3).ok().flatten().filter(|s: &String| !s.trim().is_empty());
            if !date_matches_period(&edate, period_mode, "", &acad_year) {
                continue;
            }
            match dtype.as_str() {
                "home_visit" => home_visit_count += 1,
                "case_conference" => case_conference_count += 1,
                "referral" => referral_count += 1,
                "informed_consent" => informed_consent_count += 1,
                _ => {}
            }
            let resolved_cid = cid_opt.or_else(|| {
                student_id
                    .and_then(|sid| student_by_id.get(&sid))
                    .and_then(|(ckey, _)| class_to_counselor.get(ckey).cloned())
            });
            if let Some(cid) = resolved_cid {
                *counselor_follow_ups.entry(cid).or_default() += 1;
            }
        }
    }
    // Hitung juga entri home_visits legacy jika ada dalam periode
    {
        let mut stmt = conn
            .prepare("SELECT student_id, visit_date FROM home_visits;")
            .map_err(|err| format!("Gagal membaca rekap kunjungan rumah: {err}"))?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let sid: i64 = r.get(0).unwrap_or(0);
            let vdate: String = r.get(1).unwrap_or_default();
            if !date_matches_period(&vdate, period_mode, "", &acad_year) {
                continue;
            }
            home_visit_count += 1;
            if let Some((ckey, _)) = student_by_id.get(&sid)
                && let Some(cid) = class_to_counselor.get(ckey)
            {
                *counselor_follow_ups.entry(cid.clone()).or_default() += 1;
            }
        }
    }

    let counselor_workloads: Vec<CounselorWorkloadStat> = active_counselors
        .iter()
        .map(|c| CounselorWorkloadStat {
            counselor_id: c.id.clone(),
            counselor_name: c.name.clone(),
            role: c.role.clone(),
            assigned_classes_count: counselor_classes.get(&c.id).map_or(0, HashSet::len),
            assigned_students_count: counselor_students_count.get(&c.id).copied().unwrap_or(0),
            ideal_ratio_max_students: 150,
            rpl_total: counselor_rpl_total.get(&c.id).copied().unwrap_or(0),
            rpl_terlaksana: counselor_rpl_done.get(&c.id).copied().unwrap_or(0),
            journal_services_count: counselor_journals.get(&c.id).copied().unwrap_or(0),
            counseling_sessions_count: counselor_counseling.get(&c.id).copied().unwrap_or(0),
            follow_up_docs_count: counselor_follow_ups.get(&c.id).copied().unwrap_or(0),
        })
        .collect();

    let mut all_grades: HashSet<String> = grade_students_count.keys().cloned().collect();
    all_grades.extend(grade_rpl_total.keys().cloned());
    all_grades.extend(grade_services.keys().cloned());
    let mut sorted_grades: Vec<String> = all_grades.into_iter().collect();
    sorted_grades.sort();
    let grade_level_stats: Vec<GradeLevelServiceStat> = sorted_grades
        .into_iter()
        .map(|gr| GradeLevelServiceStat {
            classes_count: grade_classes.get(&gr).map_or(0, HashSet::len),
            students_count: grade_students_count.get(&gr).copied().unwrap_or(0),
            early_warning_count: grade_ew_count.get(&gr).copied().unwrap_or(0),
            rpl_total: grade_rpl_total.get(&gr).copied().unwrap_or(0),
            rpl_terlaksana: grade_rpl_done.get(&gr).copied().unwrap_or(0),
            services_realized_count: grade_services.get(&gr).copied().unwrap_or(0),
            grade_level: gr,
        })
        .collect();

    let domain_distribution: Vec<DomainDistributionStat> = SERVICE_DOMAINS
        .iter()
        .map(|&dom| DomainDistributionStat {
            domain: dom.to_string(),
            rpl_count: domain_rpl_count.get(dom).copied().unwrap_or(0),
            journal_count: domain_journal_count.get(dom).copied().unwrap_or(0),
            akpd_affected_students: akpd_domain_students.get(dom).map_or(0, HashSet::len),
        })
        .collect();

    let component_distribution: Vec<ComponentDistributionStat> = SERVICE_COMPONENTS
        .iter()
        .map(|&comp| ComponentDistributionStat {
            component: comp.to_string(),
            rpl_count: comp_rpl_count.get(comp).copied().unwrap_or(0),
            journal_count: comp_journal_count.get(comp).copied().unwrap_or(0),
        })
        .collect();

    let mut top_assessment_trends: Vec<TopAssessmentTrendItem> = akpd_item_counts
        .into_iter()
        .filter_map(|(qid, cnt)| {
            let meta = akpd_meta_by_id.get(&qid)?;
            Some(TopAssessmentTrendItem {
                question_id: qid,
                item_number: meta.item_number,
                domain: meta.domain.clone(),
                topic: meta.topic.clone(),
                is_critical: meta.is_critical,
                respondent_count: cnt,
                percentage: round_one_decimal(cnt, akpd_respondents_count),
            })
        })
        .collect();
    top_assessment_trends.sort_by(|a, b| {
        b.respondent_count
            .cmp(&a.respondent_count)
            .then_with(|| b.is_critical.cmp(&a.is_critical))
            .then_with(|| a.item_number.cmp(&b.item_number))
    });
    top_assessment_trends.truncate(8);

    let total_follow_ups =
        home_visit_count + case_conference_count + referral_count + informed_consent_count;

    let mut behavior_early_warning_count: usize = 0;
    if let Ok(ew_rows) = compute_early_warning_students_on_conn(conn, Some(&acad_year), None, None, &today_ymd_utc()) {
        behavior_early_warning_count = ew_rows.len();
        for ew in ew_rows {
            early_warning_ids.insert(ew.student_id);
        }
    }

    Ok(PrincipalDashboardSummary {
        academic_year: acad_year,
        semester: norm_sem,
        school_name,
        education_level,
        principal_name,
        principal_nip,
        coordinator_name,
        key_metrics: PrincipalKeyMetrics {
            total_active_students: active_students.len(),
            total_classes: active_classes.len(),
            active_counselors_count: active_counselors.len(),
            unassigned_classes_count,
            total_services_realized,
            rpl_total,
            rpl_terlaksana,
            rpl_terjadwal,
            rpl_draft,
            rpl_tertunda,
            rpl_completion_percent: round_one_decimal(rpl_terlaksana, rpl_total),
            early_warning_students_count: early_warning_ids.len(),
            behavior_early_warning_count,
        },
        counselor_workloads,
        grade_level_stats,
        domain_distribution,
        component_distribution,
        top_assessment_trends,
        follow_up_summary: FollowUpSummaryStat {
            home_visit_count,
            case_conference_count,
            referral_count,
            informed_consent_count,
            total_follow_ups,
        },
    })
}

pub fn get_principal_dashboard_summary(
    db_state: &DbState,
    filter: PrincipalDashboardFilter,
) -> Result<PrincipalDashboardSummary, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    get_principal_dashboard_summary_on_conn(conn, filter)
}

// ==================== TAHAP 4: KOP SURAT DINAMIS, SOSIOMETRI, TRACER ALUMNI, SPJ BOS & MODE DEMO ====================

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSchoolLetterheadInput {
    #[serde(default)]
    pub department_name: String,
    pub school_name: String,
    #[serde(default)]
    pub npsn: String,
    #[serde(default)]
    pub education_level: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub phone_email: String,
    #[serde(default)]
    pub logo_base64: String,
    #[serde(default)]
    pub institution_header_line1: String,
    #[serde(default)]
    pub institution_header_line2: String,
    #[serde(default)]
    pub school_phone: String,
    #[serde(default)]
    pub school_email: String,
    #[serde(default)]
    pub school_website: String,
    #[serde(default)]
    pub logo_left_data_url: String,
    #[serde(default)]
    pub logo_right_data_url: String,
    #[serde(default)]
    pub principal_name: String,
    #[serde(default)]
    pub principal_nip: String,
    #[serde(default)]
    pub coordinator_name: String,
    #[serde(default)]
    pub counselor_name: String,
    #[serde(default)]
    pub counselor_nip: String,
    #[serde(default)]
    pub auto_lock_minutes: Option<i64>,
    #[serde(default)]
    pub confirm_student_delete: Option<i64>,
    #[serde(default)]
    pub hide_sidebar_donation: Option<i64>,
    #[serde(default)]
    pub active_academic_year: Option<String>,
}

pub fn save_school_letterhead_on_conn(
    conn: &Connection,
    input: SaveSchoolLetterheadInput,
) -> Result<(), String> {
    let school_name = input.school_name.trim();
    if school_name.is_empty() {
        return Err("Nama sekolah wajib diisi.".to_string());
    }
    validate_logo_data_url(&input.logo_left_data_url)?;
    validate_logo_data_url(&input.logo_right_data_url)?;
    if !input.logo_base64.trim().is_empty() {
        validate_logo_data_url(&input.logo_base64)?;
    }

    let line2 = if !input.institution_header_line2.trim().is_empty() {
        input.institution_header_line2.trim()
    } else {
        input.department_name.trim()
    };
    let right_logo = if !input.logo_right_data_url.trim().is_empty() {
        input.logo_right_data_url.trim()
    } else {
        input.logo_base64.trim()
    };
    let phone_combined = if !input.phone_email.trim().is_empty() {
        input.phone_email.trim().to_string()
    } else {
        [input.school_phone.trim(), input.school_email.trim()]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" • ")
    };

    let _ = conn.execute("INSERT OR IGNORE INTO school_settings (id) VALUES (1);", []);
    conn.execute(
        "UPDATE school_settings
         SET department_name = $1,
             school_name = $2,
             npsn = $3,
             education_level = COALESCE(NULLIF(trim($4), ''), education_level),
             address = $5,
             phone_email = $6,
             logo_base64 = $7,
             institution_header_line1 = $8,
             institution_header_line2 = $9,
             school_phone = $10,
             school_email = $11,
             school_website = $12,
             logo_left_data_url = $13,
             logo_right_data_url = $14,
             principal_name = $15,
             principal_nip = $16,
             coordinator_name = $17,
             counselor_name = $18,
             counselor_nip = $19,
             auto_lock_minutes = COALESCE($20, auto_lock_minutes),
             confirm_student_delete = COALESCE($21, confirm_student_delete),
             hide_sidebar_donation = COALESCE($22, hide_sidebar_donation),
             active_academic_year = COALESCE(NULLIF(trim($23), ''), active_academic_year),
             updated_at = datetime('now')
         WHERE id = 1;",
        params![
            line2,
            school_name,
            input.npsn.trim(),
            input.education_level.trim(),
            input.address.trim(),
            phone_combined,
            right_logo,
            input.institution_header_line1.trim(),
            line2,
            input.school_phone.trim(),
            input.school_email.trim(),
            input.school_website.trim(),
            input.logo_left_data_url.trim(),
            right_logo,
            input.principal_name.trim(),
            input.principal_nip.trim(),
            input.coordinator_name.trim(),
            input.counselor_name.trim(),
            input.counselor_nip.trim(),
            input.auto_lock_minutes,
            input.confirm_student_delete,
            input.hide_sidebar_donation,
            input.active_academic_year.as_deref().unwrap_or(""),
        ],
    )
    .map_err(|err| format!("Gagal menyimpan profil & kop surat sekolah: {err}"))?;
    Ok(())
}

pub fn save_school_letterhead(
    db_state: &DbState,
    input: SaveSchoolLetterheadInput,
) -> Result<(), String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    save_school_letterhead_on_conn(conn, input)
}

// --- Sosiometri Kelas (sociometry_sessions + sociometry_choices) ---

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSociometrySessionV2Input {
    pub academic_year: String,
    pub class_name: String,
    #[serde(default)]
    pub title: String,
    pub criterion: String,
    #[serde(default = "default_max_choices")]
    pub max_choices: i64,
    #[serde(default)]
    pub session_date: String,
    #[serde(default)]
    pub counselor_id: Option<String>,
    #[serde(default)]
    pub weighting_mode: Option<String>,
    #[serde(default)]
    pub negative_enabled: bool,
    #[serde(default)]
    pub negative_criteria: String,
    #[serde(default)]
    pub max_negative: Option<i64>,
}

fn default_max_choices() -> i64 {
    3
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SociometryChoiceInput {
    pub chooser_student_id: i64,
    #[serde(default)]
    pub positive_chosen_ids: Vec<i64>,
    #[serde(default)]
    pub negative_chosen_ids: Vec<i64>,
    #[serde(default)]
    pub positive_reason: String,
    #[serde(default)]
    pub negative_reason: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSociometryChoicesV2Input {
    pub session_id: i64,
    pub entries: Vec<SociometryChoiceInput>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SociometryStudentScore {
    pub student_id: i64,
    pub full_name: String,
    pub nisn: String,
    pub class_name: String,
    pub positive_received: usize,
    pub negative_received: usize,
    pub weighted_score: i64,
    pub choice_status_index: f64,
    pub category: String,
    pub outgoing_positive_ids: Vec<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SociometryMutualPair {
    pub student_a_id: i64,
    pub student_a_name: String,
    pub student_b_id: i64,
    pub student_b_name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SociometryAnalysisResult {
    pub session_id: i64,
    pub academic_year: String,
    pub class_name: String,
    pub title: String,
    pub criterion: String,
    pub session_date: String,
    pub max_choices: i64,
    pub total_students: usize,
    pub respondents_count: usize,
    pub has_negative_choices: bool,
    pub stars: Vec<SociometryStudentScore>,
    pub isolates: Vec<SociometryStudentScore>,
    pub mutual_pairs: Vec<SociometryMutualPair>,
    pub student_scores: Vec<SociometryStudentScore>,
}

pub fn create_sociometry_session_v2_on_conn(
    conn: &Connection,
    input: CreateSociometrySessionV2Input,
) -> Result<i64, String> {
    let acad = input.academic_year.trim();
    let cls = input.class_name.trim();
    let crit = input.criterion.trim();
    if acad.is_empty() || cls.is_empty() || crit.is_empty() {
        return Err("Tahun pelajaran, rombel kelas, dan kriteria sosiometri wajib diisi.".to_string());
    }
    let title = if input.title.trim().is_empty() {
        format!("Sosiometri Kelas {cls}")
    } else {
        input.title.trim().to_string()
    };
    let sdate = if input.session_date.trim().is_empty() {
        today_ymd_utc()
    } else {
        input.session_date.trim().to_string()
    };
    let max_c = input.max_choices.clamp(1, 5);
    let weight_mode = if input
        .weighting_mode
        .as_deref()
        .is_some_and(|w| w.eq_ignore_ascii_case("rank"))
    {
        "rank"
    } else {
        "equal"
    };
    let neg_en = if input.negative_enabled { 1i64 } else { 0i64 };
    let max_neg = input.max_negative.unwrap_or(1).clamp(1, 3);
    let counselor_id = opt_trimmed(input.counselor_id);

    conn.execute(
        "INSERT INTO sociometry_sessions (
            academic_year, class_name, title, criterion, criteria_question,
            max_choices, session_date, counselor_id, weighting_mode,
            negative_enabled, negative_criteria, max_negative, choices_json
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'[]');",
        params![
            acad,
            cls,
            title,
            crit,
            crit,
            max_c,
            sdate,
            counselor_id,
            weight_mode,
            neg_en,
            input.negative_criteria.trim(),
            max_neg,
        ],
    )
    .map_err(|err| format!("Gagal membuat sesi sosiometri: {err}"))?;
    Ok(conn.last_insert_rowid())
}

pub fn create_sociometry_session_v2(
    db_state: &DbState,
    input: CreateSociometrySessionV2Input,
) -> Result<i64, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    create_sociometry_session_v2_on_conn(conn, input)
}

pub fn save_sociometry_choices_v2_on_conn(
    conn: &Connection,
    input: SaveSociometryChoicesV2Input,
) -> Result<(), String> {
    if input.session_id <= 0 {
        return Err("ID sesi sosiometri tidak valid.".to_string());
    }
    let (max_choices, neg_enabled, max_neg): (i64, i64, i64) = conn
        .query_row(
            "SELECT max_choices, negative_enabled, max_negative FROM sociometry_sessions WHERE id = $1;",
            [input.session_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|_| format!("Sesi sosiometri #{} tidak ditemukan.", input.session_id))?;

    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|err| format!("Gagal memulai transaksi sosiometri: {err}"))?;

    let tx_res = (|| -> Result<(), String> {
        let mut json_entries: Vec<JsonValue> = Vec::with_capacity(input.entries.len());
        conn.execute(
            "DELETE FROM sociometry_choices WHERE session_id = $1;",
            [input.session_id],
        )
        .map_err(|err| format!("Gagal membersihkan pilihan sosiometri sebelumnya: {err}"))?;

        for entry in &input.entries {
            if entry.chooser_student_id <= 0 {
                continue;
            }
            let mut seen_pos: HashSet<i64> = HashSet::new();
            let mut clean_pos: Vec<i64> = Vec::new();
            for &cid in &entry.positive_chosen_ids {
                if cid > 0 && cid != entry.chooser_student_id && seen_pos.insert(cid) {
                    clean_pos.push(cid);
                    if clean_pos.len() >= max_choices.max(1) as usize {
                        break;
                    }
                }
            }
            for (idx, &cid) in clean_pos.iter().enumerate() {
                conn.execute(
                    "INSERT OR IGNORE INTO sociometry_choices (
                        session_id, chooser_student_id, chosen_student_id, choice_rank, choice_type
                     ) VALUES ($1, $2, $3, $4, 'positive');",
                    params![input.session_id, entry.chooser_student_id, cid, (idx + 1) as i64],
                )
                .map_err(|err| format!("Gagal menyimpan pilihan positif sosiometri: {err}"))?;
            }

            let mut clean_neg: Vec<i64> = Vec::new();
            if neg_enabled != 0 {
                let mut seen_neg: HashSet<i64> = HashSet::new();
                for &cid in &entry.negative_chosen_ids {
                    if cid > 0
                        && cid != entry.chooser_student_id
                        && !seen_pos.contains(&cid)
                        && seen_neg.insert(cid)
                    {
                        clean_neg.push(cid);
                        if clean_neg.len() >= max_neg.max(1) as usize {
                            break;
                        }
                    }
                }
                for (idx, &cid) in clean_neg.iter().enumerate() {
                    conn.execute(
                        "INSERT OR IGNORE INTO sociometry_choices (
                            session_id, chooser_student_id, chosen_student_id, choice_rank, choice_type
                         ) VALUES ($1, $2, $3, $4, 'negative');",
                        params![input.session_id, entry.chooser_student_id, cid, (idx + 1) as i64],
                    )
                    .map_err(|err| format!("Gagal menyimpan pilihan negatif sosiometri: {err}"))?;
                }
            }

            json_entries.push(json!({
                "studentId": entry.chooser_student_id,
                "chosenIds": clean_pos,
                "rejectedIds": clean_neg,
                "positiveReason": entry.positive_reason.trim(),
                "negativeReason": entry.negative_reason.trim(),
            }));
        }

        let choices_json = serde_json::to_string(&json_entries).unwrap_or_else(|_| "[]".to_string());
        conn.execute(
            "UPDATE sociometry_sessions SET choices_json = $1 WHERE id = $2;",
            params![choices_json, input.session_id],
        )
        .map_err(|err| format!("Gagal menyinkronkan JSON pilihan sosiometri: {err}"))?;
        Ok(())
    })();

    match tx_res {
        Ok(()) => conn
            .execute_batch("COMMIT;")
            .map_err(|err| format!("Gagal menyelesaikan transaksi sosiometri: {err}")),
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(err)
        }
    }
}

pub fn save_sociometry_choices_v2(
    db_state: &DbState,
    input: SaveSociometryChoicesV2Input,
) -> Result<(), String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    save_sociometry_choices_v2_on_conn(conn, input)
}

pub fn get_sociometry_analysis_on_conn(
    conn: &Connection,
    session_id: i64,
) -> Result<SociometryAnalysisResult, String> {
    let (acad, class_name, title_raw, crit_raw, legacy_crit, max_choices, sdate, weight_mode, choices_json): (
        String,
        String,
        String,
        String,
        String,
        i64,
        String,
        String,
        String,
    ) = conn
        .query_row(
            "SELECT academic_year, class_name, COALESCE(title, ''), COALESCE(criterion, ''),
                    COALESCE(criteria_question, ''), max_choices, COALESCE(session_date, ''),
                    COALESCE(weighting_mode, 'equal'), COALESCE(choices_json, '[]')
             FROM sociometry_sessions
             WHERE deleted_at IS NULL AND id = $1;",
            [session_id],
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
                    r.get(8)?,
                ))
            },
        )
        .map_err(|_| format!("Sesi sosiometri #{session_id} tidak ditemukan."))?;

    let criterion = if !crit_raw.trim().is_empty() {
        crit_raw
    } else {
        legacy_crit
    };
    let title = if !title_raw.trim().is_empty() {
        title_raw
    } else {
        format!("Sosiometri Kelas {class_name}")
    };

    struct ClassStudent {
        id: i64,
        full_name: String,
        nisn: String,
        class_name: String,
    }
    let mut class_students: Vec<ClassStudent> = Vec::new();
    let target_key = normalize_class_key(&class_name);
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, full_name, COALESCE(nisn, ''), class_name
                 FROM students
                 WHERE deleted_at IS NULL AND lower(trim(status)) IN ('active', 'aktif')
                 ORDER BY full_name ASC;",
            )
            .map_err(|err| format!("Gagal membaca daftar siswa kelas sosiometri: {err}"))?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let cls: String = r.get(3).unwrap_or_default();
            if normalize_class_key(&cls) == target_key {
                class_students.push(ClassStudent {
                    id: r.get(0).map_err(|err| err.to_string())?,
                    full_name: r.get(1).unwrap_or_default(),
                    nisn: r.get(2).unwrap_or_default(),
                    class_name: cls,
                });
            }
        }
    }

    let mut pos_choices: Vec<(i64, i64, i64)> = Vec::new();
    let mut neg_choices: Vec<(i64, i64)> = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT chooser_student_id, chosen_student_id, choice_rank, choice_type
                 FROM sociometry_choices
                 WHERE session_id = $1
                 ORDER BY chooser_student_id ASC, choice_rank ASC;",
            )
            .map_err(|err| format!("Gagal membaca data pilihan sosiometri: {err}"))?;
        let mut rows = stmt.query([session_id]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let chooser: i64 = r.get(0).map_err(|err| err.to_string())?;
            let chosen: i64 = r.get(1).map_err(|err| err.to_string())?;
            let rank: i64 = r.get(2).unwrap_or(1);
            let ctype: String = r.get(3).unwrap_or_else(|_| "positive".to_string());
            if ctype == "negative" {
                neg_choices.push((chooser, chosen));
            } else {
                pos_choices.push((chooser, chosen, rank));
            }
        }
    }

    // Fallback untuk sesi lama yang belum tersinkron ke sociometry_choices
    if pos_choices.is_empty()
        && neg_choices.is_empty()
        && let Ok(JsonValue::Array(arr)) = serde_json::from_str::<JsonValue>(&choices_json)
    {
        for entry in arr {
            let chooser = entry.get("studentId").and_then(JsonValue::as_i64).unwrap_or(0);
            if chooser <= 0 {
                continue;
            }
            if let Some(chosen_arr) = entry.get("chosenIds").and_then(JsonValue::as_array) {
                for (idx, val) in chosen_arr.iter().enumerate() {
                    if let Some(chosen) = val.as_i64()
                        && chosen > 0
                        && chosen != chooser
                    {
                        pos_choices.push((chooser, chosen, (idx + 1) as i64));
                    }
                }
            }
            if let Some(rej_arr) = entry.get("rejectedIds").and_then(JsonValue::as_array) {
                for val in rej_arr {
                    if let Some(chosen) = val.as_i64()
                        && chosen > 0
                        && chosen != chooser
                    {
                        neg_choices.push((chooser, chosen));
                    }
                }
            }
        }
    }

    let mut respondents: HashSet<i64> = HashSet::new();
    let mut pos_in: HashMap<i64, usize> = HashMap::new();
    let mut neg_in: HashMap<i64, usize> = HashMap::new();
    let mut weight_sum: HashMap<i64, i64> = HashMap::new();
    let mut outgoing_pos: HashMap<i64, Vec<i64>> = HashMap::new();
    let mut directed_pos_set: HashSet<(i64, i64)> = HashSet::new();

    for (chooser, chosen, rank) in &pos_choices {
        respondents.insert(*chooser);
        *pos_in.entry(*chosen).or_default() += 1;
        let pts = if weight_mode.eq_ignore_ascii_case("rank") {
            (max_choices.max(1) + 1 - *rank).max(1)
        } else {
            1
        };
        *weight_sum.entry(*chosen).or_default() += pts;
        outgoing_pos.entry(*chooser).or_default().push(*chosen);
        directed_pos_set.insert((*chooser, *chosen));
    }
    for (chooser, chosen) in &neg_choices {
        respondents.insert(*chooser);
        *neg_in.entry(*chosen).or_default() += 1;
    }

    let n = class_students.len();
    let denom = n.saturating_sub(1);
    let max_pos_received = class_students
        .iter()
        .map(|s| pos_in.get(&s.id).copied().unwrap_or(0))
        .max()
        .unwrap_or(0);
    let star_threshold = if max_pos_received >= 2 {
        (max_pos_received * 2).div_ceil(3).max(2)
    } else {
        usize::MAX
    };

    let mut student_scores: Vec<SociometryStudentScore> = class_students
        .iter()
        .map(|s| {
            let pos = pos_in.get(&s.id).copied().unwrap_or(0);
            let neg = neg_in.get(&s.id).copied().unwrap_or(0);
            let weighted = weight_sum.get(&s.id).copied().unwrap_or(0);
            let idx = if denom > 0 {
                ((pos as f64 / denom as f64) * 1000.0).round() / 1000.0
            } else {
                0.0
            };
            let cat = if neg > 0 && pos == 0 {
                "Rejected"
            } else if pos == 0 {
                "Isolated"
            } else if pos >= star_threshold || (max_pos_received > 0 && pos == max_pos_received) {
                "Star"
            } else if pos == 1 && n >= 6 {
                "Neglected"
            } else {
                "Average"
            };
            SociometryStudentScore {
                student_id: s.id,
                full_name: s.full_name.clone(),
                nisn: s.nisn.clone(),
                class_name: s.class_name.clone(),
                positive_received: pos,
                negative_received: neg,
                weighted_score: weighted,
                choice_status_index: idx,
                category: cat.to_string(),
                outgoing_positive_ids: outgoing_pos.get(&s.id).cloned().unwrap_or_default(),
            }
        })
        .collect();
    student_scores.sort_by(|a, b| {
        b.positive_received
            .cmp(&a.positive_received)
            .then_with(|| b.weighted_score.cmp(&a.weighted_score))
            .then_with(|| a.full_name.cmp(&b.full_name))
    });

    let stars: Vec<SociometryStudentScore> = student_scores
        .iter()
        .filter(|s| s.category == "Star")
        .cloned()
        .collect();
    let isolates: Vec<SociometryStudentScore> = student_scores
        .iter()
        .filter(|s| s.positive_received == 0)
        .cloned()
        .collect();

    let name_by_id: HashMap<i64, &str> = class_students
        .iter()
        .map(|s| (s.id, s.full_name.as_str()))
        .collect();
    let mut mutual_pairs: Vec<SociometryMutualPair> = Vec::new();
    let mut seen_pairs: HashSet<(i64, i64)> = HashSet::new();
    for &(a, b) in &directed_pos_set {
        if a < b && directed_pos_set.contains(&(b, a)) && seen_pairs.insert((a, b)) {
            mutual_pairs.push(SociometryMutualPair {
                student_a_id: a,
                student_a_name: name_by_id.get(&a).copied().unwrap_or("Siswa").to_string(),
                student_b_id: b,
                student_b_name: name_by_id.get(&b).copied().unwrap_or("Siswa").to_string(),
            });
        }
    }
    mutual_pairs.sort_by(|x, y| x.student_a_name.cmp(&y.student_a_name));

    Ok(SociometryAnalysisResult {
        session_id,
        academic_year: acad,
        class_name,
        title,
        criterion,
        session_date: sdate,
        max_choices,
        total_students: n,
        respondents_count: respondents.len(),
        has_negative_choices: !neg_choices.is_empty(),
        stars,
        isolates,
        mutual_pairs,
        student_scores,
    })
}

pub fn get_sociometry_analysis(
    db_state: &DbState,
    session_id: i64,
) -> Result<SociometryAnalysisResult, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    get_sociometry_analysis_on_conn(conn, session_id)
}

// --- Tracer Study Lulusan (alumni_tracer) ---

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AlumniTracerRow {
    pub student_id: String,
    pub full_name: String,
    pub nisn: String,
    pub class_name: String,
    pub graduation_year: String,
    pub status: String,
    pub institution_name: String,
    pub major_or_role: String,
    pub city: String,
    pub relevance: String,
    pub notes: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAlumniTracerInput {
    pub student_id: String,
    pub status: String,
    #[serde(default)]
    pub institution_name: String,
    #[serde(default)]
    pub major_or_role: String,
    #[serde(default)]
    pub city: String,
    #[serde(default)]
    pub relevance: String,
    #[serde(default)]
    pub notes: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlumniTracerSummary {
    pub graduation_year: String,
    pub total_alumni: usize,
    pub tracked_count: usize,
    pub kuliah_count: usize,
    pub bekerja_count: usize,
    pub wirausaha_count: usize,
    pub kursus_count: usize,
    pub belum_terdata_count: usize,
    pub kuliah_pct: f64,
    pub bekerja_pct: f64,
    pub wirausaha_pct: f64,
    pub kursus_pct: f64,
    pub belum_terdata_pct: f64,
}

fn normalize_tracer_status(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "kuliah" => Ok("kuliah"),
        "bekerja" => Ok("bekerja"),
        "wirausaha" => Ok("wirausaha"),
        "kursus" => Ok("kursus"),
        "belum_terdata" | "" => Ok("belum_terdata"),
        other => Err(format!("Status Tracer Study tidak valid: '{other}'.")),
    }
}

fn normalize_tracer_relevance(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "sesuai" | "" => Ok("sesuai"),
        "cukup" => Ok("cukup"),
        "tidak_sesuai" => Ok("tidak_sesuai"),
        other => Err(format!("Status relevansi Tracer Study tidak valid: '{other}'.")),
    }
}

pub fn list_alumni_tracer_on_conn(
    conn: &Connection,
    graduation_year: Option<&str>,
) -> Result<Vec<AlumniTracerRow>, String> {
    let year_filter = graduation_year
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("ALL"))
        .unwrap_or("");
    let mut stmt = conn
        .prepare(
            "SELECT CAST(s.id AS TEXT) AS sid, s.full_name, COALESCE(s.nisn, ''), s.class_name,
                    COALESCE(NULLIF(trim(s.graduation_year), ''), NULLIF(trim(s.cohort_year), ''), ''),
                    COALESCE(t.status, 'belum_terdata'),
                    COALESCE(t.institution_name, ''),
                    COALESCE(t.major_or_role, ''),
                    COALESCE(t.city, ''),
                    COALESCE(t.relevance, 'sesuai'),
                    COALESCE(t.notes, ''),
                    COALESCE(t.updated_at, '')
             FROM students s
             LEFT JOIN alumni_tracer t ON t.student_id = CAST(s.id AS TEXT) AND t.deleted_at IS NULL
             WHERE s.deleted_at IS NULL AND lower(trim(s.status)) IN ('alumni', 'lulus', 'pindah')
               AND ($1 = '' OR COALESCE(NULLIF(trim(s.graduation_year), ''), NULLIF(trim(s.cohort_year), ''), '') = $1)
             ORDER BY COALESCE(s.graduation_year, '') DESC, s.full_name ASC;",
        )
        .map_err(|err| format!("Gagal menyiapkan daftar Tracer Study alumni: {err}"))?;
    let rows = stmt
        .query_map([year_filter], |r| {
            Ok(AlumniTracerRow {
                student_id: r.get(0)?,
                full_name: r.get(1)?,
                nisn: r.get(2)?,
                class_name: r.get(3)?,
                graduation_year: r.get(4)?,
                status: r.get(5)?,
                institution_name: r.get(6)?,
                major_or_role: r.get(7)?,
                city: r.get(8)?,
                relevance: r.get(9)?,
                notes: r.get(10)?,
                updated_at: r.get(11)?,
            })
        })
        .map_err(|err| format!("Gagal membaca daftar Tracer Study alumni: {err}"))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|err| format!("Gagal memindai baris Tracer Study: {err}"))?);
    }
    Ok(out)
}

pub fn list_alumni_tracer(
    db_state: &DbState,
    graduation_year: Option<String>,
) -> Result<Vec<AlumniTracerRow>, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    list_alumni_tracer_on_conn(conn, graduation_year.as_deref())
}

pub fn get_alumni_tracer_summary_on_conn(
    conn: &Connection,
    graduation_year: Option<&str>,
) -> Result<AlumniTracerSummary, String> {
    let rows = list_alumni_tracer_on_conn(conn, graduation_year)?;
    let total = rows.len();
    let mut kuliah = 0usize;
    let mut bekerja = 0usize;
    let mut wirausaha = 0usize;
    let mut kursus = 0usize;
    let mut belum = 0usize;
    for r in &rows {
        match r.status.as_str() {
            "kuliah" => kuliah += 1,
            "bekerja" => bekerja += 1,
            "wirausaha" => wirausaha += 1,
            "kursus" => kursus += 1,
            _ => belum += 1,
        }
    }
    let label_year = graduation_year
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("ALL"))
        .unwrap_or("Semua Tahun")
        .to_string();
    Ok(AlumniTracerSummary {
        graduation_year: label_year,
        total_alumni: total,
        tracked_count: total.saturating_sub(belum),
        kuliah_count: kuliah,
        bekerja_count: bekerja,
        wirausaha_count: wirausaha,
        kursus_count: kursus,
        belum_terdata_count: belum,
        kuliah_pct: round_one_decimal(kuliah, total),
        bekerja_pct: round_one_decimal(bekerja, total),
        wirausaha_pct: round_one_decimal(wirausaha, total),
        kursus_pct: round_one_decimal(kursus, total),
        belum_terdata_pct: round_one_decimal(belum, total),
    })
}

pub fn get_alumni_tracer_summary(
    db_state: &DbState,
    graduation_year: Option<String>,
) -> Result<AlumniTracerSummary, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    get_alumni_tracer_summary_on_conn(conn, graduation_year.as_deref())
}

pub fn save_alumni_tracer_on_conn(
    conn: &Connection,
    input: SaveAlumniTracerInput,
) -> Result<AlumniTracerRow, String> {
    let sid = input.student_id.trim();
    if sid.is_empty() {
        return Err("ID alumni wajib diisi.".to_string());
    }
    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM students WHERE CAST(id AS TEXT) = $1;",
            [sid],
            |r| r.get(0),
        )
        .unwrap_or(false);
    if !exists {
        return Err(format!("Data siswa/alumni #{sid} tidak ditemukan."));
    }
    let status = normalize_tracer_status(&input.status)?;
    let relevance = normalize_tracer_relevance(&input.relevance)?;

    conn.execute(
        "INSERT INTO alumni_tracer (
            student_id, status, institution_name, major_or_role, city, relevance, notes, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, datetime('now'))
         ON CONFLICT(student_id) DO UPDATE SET
            status = excluded.status,
            institution_name = excluded.institution_name,
            major_or_role = excluded.major_or_role,
            city = excluded.city,
            relevance = excluded.relevance,
            notes = excluded.notes,
            updated_at = datetime('now');",
        params![
            sid,
            status,
            input.institution_name.trim(),
            input.major_or_role.trim(),
            input.city.trim(),
            relevance,
            input.notes.trim(),
        ],
    )
    .map_err(|err| format!("Gagal menyimpan data Tracer Study alumni: {err}"))?;

    let all = list_alumni_tracer_on_conn(conn, None)?;
    all.into_iter()
        .find(|r| r.student_id == sid)
        .ok_or_else(|| "Siswa belum berstatus alumni untuk Tracer Study.".to_string())
}

pub fn save_alumni_tracer(
    db_state: &DbState,
    input: SaveAlumniTracerInput,
) -> Result<AlumniTracerRow, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    save_alumni_tracer_on_conn(conn, input)
}

// --- Generator Dokumen SPJ BOS & Konversi Terbilang Bahasa Indonesia ---

pub const MAX_SPJ_AMOUNT_IDR: i64 = 999_999_999_999_999;

fn terbilang_under_thousand(n: u64) -> Vec<String> {
    const UNITS: [&str; 12] = [
        "", "Satu", "Dua", "Tiga", "Empat", "Lima", "Enam", "Tujuh", "Delapan", "Sembilan",
        "Sepuluh", "Sebelas",
    ];
    let n = n % 1000;
    let mut parts = Vec::new();
    let hundreds = n / 100;
    let rem = n % 100;
    if hundreds > 0 {
        if hundreds == 1 {
            parts.push("Seratus".to_string());
        } else if let Some(word) = UNITS.get(hundreds as usize).copied().filter(|w| !w.is_empty()) {
            parts.push(format!("{word} Ratus"));
        }
    }
    if rem > 0 {
        if rem < 12 {
            if let Some(word) = UNITS.get(rem as usize).copied().filter(|w| !w.is_empty()) {
                parts.push(word.to_string());
            }
        } else if rem < 20 {
            if let Some(word) = UNITS.get((rem - 10) as usize).copied().filter(|w| !w.is_empty()) {
                parts.push(format!("{word} Belas"));
            }
        } else {
            let tens = rem / 10;
            let ones = rem % 10;
            if let Some(word) = UNITS.get(tens as usize).copied().filter(|w| !w.is_empty()) {
                parts.push(format!("{word} Puluh"));
            }
            if ones > 0
                && let Some(word) = UNITS.get(ones as usize).copied().filter(|w| !w.is_empty())
            {
                parts.push(word.to_string());
            }
        }
    }
    parts
}

pub fn number_to_terbilang_id(amount: i64) -> String {
    if amount <= 0 {
        return "Nol Rupiah".to_string();
    }
    if amount > MAX_SPJ_AMOUNT_IDR {
        return format!("{amount} Rupiah");
    }
    let n = amount as u64;
    let scales: [(u64, &str); 5] = [
        (1_000_000_000_000, "Triliun"),
        (1_000_000_000, "Miliar"),
        (1_000_000, "Juta"),
        (1_000, "Ribu"),
        (1, ""),
    ];
    let mut rem = n;
    let mut words: Vec<String> = Vec::new();
    for (div, label) in scales {
        let group = rem / div;
        rem %= div;
        if group == 0 {
            continue;
        }
        if div == 1_000 && group == 1 {
            words.push("Seribu".to_string());
        } else {
            words.extend(terbilang_under_thousand(group));
            if !label.is_empty() {
                words.push(label.to_string());
            }
        }
    }
    words.push("Rupiah".to_string());
    words.join(" ")
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SpjDocument {
    pub id: i64,
    pub doc_type: String,
    pub doc_number: String,
    pub doc_date: String,
    pub school_name: String,
    pub treasurer_name: String,
    pub treasurer_nip: String,
    pub principal_name: String,
    pub principal_nip: String,
    pub package_description: String,
    pub amount_idr: i64,
    pub amount_words: String,
    pub vendor_name: String,
    pub notes: String,
    pub created_at: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSpjDocumentInput {
    pub id: Option<i64>,
    pub doc_type: String,
    #[serde(default)]
    pub doc_number: String,
    pub doc_date: String,
    pub school_name: String,
    #[serde(default)]
    pub treasurer_name: String,
    #[serde(default)]
    pub treasurer_nip: String,
    #[serde(default)]
    pub principal_name: String,
    #[serde(default)]
    pub principal_nip: String,
    pub package_description: String,
    pub amount_idr: i64,
    #[serde(default)]
    pub amount_words: String,
    #[serde(default)]
    pub vendor_name: String,
    #[serde(default)]
    pub notes: String,
}

pub fn list_spj_documents_on_conn(conn: &Connection) -> Result<Vec<SpjDocument>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, doc_type, doc_number, doc_date, school_name, treasurer_name,
                    treasurer_nip, principal_name, principal_nip, package_description,
                    amount_idr, amount_words, vendor_name, notes, created_at
             FROM spj_documents
             WHERE deleted_at IS NULL
             ORDER BY doc_date DESC, id DESC;",
        )
        .map_err(|err| format!("Gagal menyiapkan daftar dokumen SPJ BOS: {err}"))?;
    let rows = stmt
        .query_map([], |r| {
            Ok(SpjDocument {
                id: r.get(0)?,
                doc_type: r.get(1)?,
                doc_number: r.get(2)?,
                doc_date: r.get(3)?,
                school_name: r.get(4)?,
                treasurer_name: r.get(5)?,
                treasurer_nip: r.get(6)?,
                principal_name: r.get(7)?,
                principal_nip: r.get(8)?,
                package_description: r.get(9)?,
                amount_idr: r.get(10)?,
                amount_words: r.get(11)?,
                vendor_name: r.get(12)?,
                notes: r.get(13)?,
                created_at: r.get(14)?,
            })
        })
        .map_err(|err| format!("Gagal membaca daftar dokumen SPJ BOS: {err}"))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|err| format!("Gagal memindai baris SPJ BOS: {err}"))?);
    }
    Ok(out)
}

pub fn list_spj_documents(db_state: &DbState) -> Result<Vec<SpjDocument>, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    list_spj_documents_on_conn(conn)
}

pub fn save_spj_document_on_conn(
    conn: &Connection,
    input: SaveSpjDocumentInput,
) -> Result<SpjDocument, String> {
    let doc_type = match input.doc_type.trim().to_ascii_lowercase().as_str() {
        "invoice" => "invoice",
        "kuitansi" => "kuitansi",
        other => return Err(format!("Jenis dokumen SPJ tidak dikenal: '{other}'.")),
    };
    if input.amount_idr <= 0 || input.amount_idr > MAX_SPJ_AMOUNT_IDR {
        return Err(format!(
            "Nominal Rupiah harus antara 1 hingga {MAX_SPJ_AMOUNT_IDR}."
        ));
    }
    if input.package_description.trim().is_empty() || input.school_name.trim().is_empty() {
        return Err("Nama sekolah dan deskripsi paket layanan wajib diisi.".to_string());
    }
    let doc_date = if input.doc_date.trim().is_empty() {
        today_ymd_utc()
    } else {
        input.doc_date.trim().to_string()
    };
    let doc_number = if input.doc_number.trim().is_empty() {
        let year = &doc_date[..4.min(doc_date.len())];
        let code = if doc_type == "invoice" { "INV-BOS" } else { "KWT-BOS" };
        let mut count: u32 = 0;
        let mut max_seq: u32 = 0;
        let mut existing_nums: HashSet<String> = HashSet::new();
        if let Ok(mut stmt) =
            conn.prepare("SELECT doc_number FROM spj_documents WHERE doc_type = $1;")
            && let Ok(mut rows) = stmt.query([doc_type])
        {
            while let Ok(Some(row)) = rows.next() {
                count += 1;
                let num_str: String = row.get(0).unwrap_or_default();
                if let Some(first_seg) = num_str.trim().split('/').next()
                    && let Ok(parsed) = first_seg.trim().parse::<u32>()
                {
                    max_seq = max_seq.max(parsed);
                }
                existing_nums.insert(num_str);
            }
        }
        let mut seq = max_seq.max(count) + 1;
        loop {
            let candidate = format!("{seq:03}/{code}/{year}");
            if !existing_nums.contains(&candidate) {
                break candidate;
            }
            seq += 1;
        }
    } else {
        input.doc_number.trim().to_string()
    };
    let amount_words = if input.amount_words.trim().is_empty() {
        number_to_terbilang_id(input.amount_idr)
    } else {
        input.amount_words.trim().to_string()
    };

    let target_id = if let Some(existing_id) = input.id.filter(|&id| id > 0) {
        let affected = conn
            .execute(
                "UPDATE spj_documents
                 SET doc_type = $1, doc_number = $2, doc_date = $3, school_name = $4,
                     treasurer_name = $5, treasurer_nip = $6, principal_name = $7, principal_nip = $8,
                     package_description = $9, amount_idr = $10, amount_words = $11,
                     vendor_name = $12, notes = $13
                 WHERE id = $14;",
                params![
                    doc_type,
                    doc_number,
                    doc_date,
                    input.school_name.trim(),
                    input.treasurer_name.trim(),
                    input.treasurer_nip.trim(),
                    input.principal_name.trim(),
                    input.principal_nip.trim(),
                    input.package_description.trim(),
                    input.amount_idr,
                    amount_words,
                    input.vendor_name.trim(),
                    input.notes.trim(),
                    existing_id,
                ],
            )
            .map_err(|err| format!("Gagal memperbarui dokumen SPJ BOS: {err}"))?;
        if affected == 0 {
            return Err(format!("Dokumen SPJ BOS #{existing_id} tidak ditemukan."));
        }
        existing_id
    } else {
        conn.execute(
            "INSERT INTO spj_documents (
                doc_type, doc_number, doc_date, school_name, treasurer_name, treasurer_nip,
                principal_name, principal_nip, package_description, amount_idr,
                amount_words, vendor_name, notes
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13);",
            params![
                doc_type,
                doc_number,
                doc_date,
                input.school_name.trim(),
                input.treasurer_name.trim(),
                input.treasurer_nip.trim(),
                input.principal_name.trim(),
                input.principal_nip.trim(),
                input.package_description.trim(),
                input.amount_idr,
                amount_words,
                input.vendor_name.trim(),
                input.notes.trim(),
            ],
        )
        .map_err(|err| format!("Gagal menyimpan dokumen SPJ BOS: {err}"))?;
        conn.last_insert_rowid()
    };

    list_spj_documents_on_conn(conn)?
        .into_iter()
        .find(|d| d.id == target_id)
        .ok_or_else(|| "Gagal membaca kembali dokumen SPJ BOS.".to_string())
}

pub fn save_spj_document(
    db_state: &DbState,
    input: SaveSpjDocumentInput,
) -> Result<SpjDocument, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    save_spj_document_on_conn(conn, input)
}

pub fn delete_spj_document_on_conn(conn: &Connection, id: i64) -> Result<(), String> {
    if id <= 0 {
        return Err("ID dokumen SPJ tidak valid.".to_string());
    }
    soft_delete_row(conn, "spj_documents", "id", &id.to_string())?;
    Ok(())
}

pub fn delete_spj_document(db_state: &DbState, id: i64) -> Result<(), String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    delete_spj_document_on_conn(conn, id)
}

// ==================== ABSENSI QR & POIN KEDISIPLINAN / PRESTASI ====================

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttendanceEntryInput {
    pub student_id: Option<i64>,
    pub student_uuid: Option<String>,
    pub academic_year: Option<String>,
    pub log_date: String,
    pub check_in_time: Option<String>,
    pub status: String,
    pub recorded_by_counselor_id: Option<String>,
    pub recorded_by_device: Option<String>,
    pub notes: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttendanceLogRow {
    pub id: String,
    pub student_id: i64,
    pub student_uuid: String,
    pub student_name: String,
    pub nisn: String,
    pub class_name: String,
    pub academic_year: String,
    pub log_date: String,
    pub check_in_time: Option<String>,
    pub status: String,
    pub recorded_by_counselor_id: Option<String>,
    pub recorded_by_device: String,
    pub notes: Option<String>,
    pub updated_at: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListAttendanceFilter {
    pub academic_year: Option<String>,
    pub log_date: Option<String>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub class_name: Option<String>,
    pub counselor_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddBehaviorPointInput {
    pub student_id: Option<i64>,
    pub student_uuid: Option<String>,
    pub academic_year: Option<String>,
    pub occurred_at: Option<String>,
    pub category: String,
    pub title: String,
    pub points: i64,
    pub notes: Option<String>,
    pub recorded_by_counselor_id: Option<String>,
    pub recorded_by_device: Option<String>,
    pub share_with_parent: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BehaviorPointRow {
    pub id: String,
    pub student_id: i64,
    pub student_uuid: String,
    pub student_name: String,
    pub nisn: String,
    pub class_name: String,
    pub academic_year: String,
    pub occurred_at: String,
    pub category: String,
    pub title: String,
    pub points: i64,
    pub notes: Option<String>,
    pub recorded_by_counselor_id: Option<String>,
    pub recorded_by_device: String,
    pub share_with_parent: bool,
    pub updated_at: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListBehaviorPointsFilter {
    pub academic_year: Option<String>,
    pub student_id: Option<i64>,
    pub class_name: Option<String>,
    pub category: Option<String>,
    pub counselor_id: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttendancePointsSummaryFilter {
    pub academic_year: Option<String>,
    pub class_name: Option<String>,
    pub counselor_id: Option<String>,
    pub reference_date: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudentAttendancePointSummary {
    pub student_id: i64,
    pub student_uuid: String,
    pub student_name: String,
    pub class_name: String,
    pub hadir_count: usize,
    pub terlambat_count: usize,
    pub izin_count: usize,
    pub sakit_count: usize,
    pub alpa_count: usize,
    pub recent_30d_late_or_alpa: usize,
    pub achievement_points: i64,
    pub violation_points: i64,
    pub net_points: i64,
    pub is_early_warning: bool,
    pub warning_reasons: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassAttendancePointSummary {
    pub class_name: String,
    pub student_count: usize,
    pub hadir_count: usize,
    pub terlambat_count: usize,
    pub izin_count: usize,
    pub sakit_count: usize,
    pub alpa_count: usize,
    pub achievement_points: i64,
    pub violation_points: i64,
    pub early_warning_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttendancePointsSummary {
    pub academic_year: String,
    pub reference_date: String,
    pub total_students: usize,
    pub early_warning_count: usize,
    pub student_summaries: Vec<StudentAttendancePointSummary>,
    pub class_summaries: Vec<ClassAttendancePointSummary>,
    pub early_warning_students: Vec<StudentAttendancePointSummary>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudentQrCard {
    pub student_id: i64,
    pub student_uuid: String,
    pub nisn: String,
    pub full_name: String,
    pub class_name: String,
    pub qr_payload: String,
}

fn active_academic_year_on_conn(conn: &Connection) -> String {
    conn.query_row(
        "SELECT COALESCE(NULLIF(trim(active_academic_year), ''), '2025/2026')
         FROM school_settings WHERE id = 1;",
        [],
        |r| r.get::<_, String>(0),
    )
    .unwrap_or_else(|_| "2025/2026".to_string())
}

fn validate_ymd_date(raw: &str, field: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !bytes[..4].iter().all(u8::is_ascii_digit)
        || !bytes[5..7].iter().all(u8::is_ascii_digit)
        || !bytes[8..10].iter().all(u8::is_ascii_digit)
    {
        return Err(format!("{field} harus berformat YYYY-MM-DD."));
    }
    Ok(trimmed.to_string())
}

fn normalize_attendance_status(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "hadir" => Ok("hadir"),
        "terlambat" => Ok("terlambat"),
        "izin" => Ok("izin"),
        "sakit" => Ok("sakit"),
        "alpa" | "alpha" => Ok("alpa"),
        other => Err(format!("Status kehadiran '{other}' tidak valid.")),
    }
}

fn normalize_behavior_category(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "pelanggaran" => Ok("pelanggaran"),
        "prestasi" => Ok("prestasi"),
        other => Err(format!("Kategori poin '{other}' harus 'pelanggaran' atau 'prestasi'.")),
    }
}

fn resolve_student_for_sync_record(
    conn: &Connection,
    student_id: Option<i64>,
    student_uuid: Option<&str>,
) -> Result<(i64, String, String, String, String, String), String> {
    let clean_uuid = student_uuid.map(str::trim).filter(|s| !s.is_empty());
    let row = if let Some(uuid) = clean_uuid {
        conn.query_row(
            "SELECT id, COALESCE(sync_uuid, ''), full_name, COALESCE(nisn, ''), class_name, COALESCE(status, 'active')
             FROM students
             WHERE sync_uuid = $1 AND deleted_at IS NULL
             LIMIT 1;",
            [uuid],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
    } else if let Some(sid) = student_id.filter(|&id| id > 0) {
        conn.query_row(
            "SELECT id, COALESCE(sync_uuid, ''), full_name, COALESCE(nisn, ''), class_name, COALESCE(status, 'active')
             FROM students
             WHERE id = $1 AND deleted_at IS NULL
             LIMIT 1;",
            [sid],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
    } else {
        return Err("studentId atau studentUuid wajib diisi.".to_string());
    };

    let (id, mut suuid, full_name, nisn, class_name, status): (
        i64,
        String,
        String,
        String,
        String,
        String,
    ) = row.map_err(|_| "Data siswa tidak ditemukan atau sudah dihapus.".to_string())?;
    if suuid.trim().is_empty() {
        suuid = generate_uuid_v4()?;
        conn.execute(
            "UPDATE students SET sync_uuid = $1, updated_at = $2 WHERE id = $3;",
            params![suuid, now_utc_iso(), id],
        )
        .map_err(|err| format!("Gagal melengkapi sync_uuid siswa: {err}"))?;
    }
    Ok((id, suuid, full_name, nisn, class_name, status))
}

pub fn counselor_assigned_class_keys(
    conn: &Connection,
    counselor_id: Option<&str>,
    academic_year: Option<&str>,
) -> Result<Option<HashSet<String>>, String> {
    let Some(cid) = counselor_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let year = academic_year.map(str::trim).unwrap_or("");
    let mut stmt = conn
        .prepare(
            "SELECT class_name FROM bk_class_assignments
             WHERE deleted_at IS NULL AND counselor_id = $1 AND ($2 = '' OR academic_year = $2);",
        )
        .map_err(|err| format!("Gagal membaca cakupan rombel Guru BK: {err}"))?;
    let keys: HashSet<String> = stmt
        .query_map(params![cid, year], |r| r.get::<_, String>(0))
        .map_err(|err| err.to_string())?
        .filter_map(Result::ok)
        .map(|cls| normalize_class_key(&cls))
        .filter(|k| !k.is_empty())
        .collect();
    Ok(Some(keys))
}

pub fn bk_record_attendance_on_conn(
    conn: &Connection,
    items: Vec<AttendanceEntryInput>,
) -> Result<Vec<AttendanceLogRow>, String> {
    if items.is_empty() {
        return Err("Daftar absensi tidak boleh kosong.".to_string());
    }
    let default_year = active_academic_year_on_conn(conn);
    let now = now_utc_iso();

    conn.execute_batch("SAVEPOINT sp_record_attendance;")
        .map_err(|err| format!("Gagal memulai transaksi absensi: {err}"))?;

    let res = (|| -> Result<Vec<AttendanceLogRow>, String> {
        let mut out = Vec::with_capacity(items.len());
        for item in items {
            let log_date = validate_ymd_date(&item.log_date, "Tanggal absensi")?;
            let status = normalize_attendance_status(&item.status)?;
            let (sid, suuid, full_name, nisn, class_name, st_status) = resolve_student_for_sync_record(
                conn,
                item.student_id,
                item.student_uuid.as_deref(),
            )?;
            if !is_student_active_status(&st_status) {
                return Err(format!(
                    "Siswa '{full_name}' berstatus alumni/nonaktif dan tidak dapat dicatat absensinya."
                ));
            }
            let year = opt_trimmed(item.academic_year).unwrap_or_else(|| default_year.clone());
            let check_in_time = opt_trimmed(item.check_in_time);
            let counselor_id = opt_trimmed(item.recorded_by_counselor_id);
            let device = opt_trimmed(item.recorded_by_device).unwrap_or_else(|| "desktop".to_string());
            let notes = opt_trimmed(item.notes);
            let new_id = generate_uuid_v4()?;

            conn.execute(
                "UPDATE attendance_logs SET student_uuid = $1 WHERE student_id = $2 AND log_date = $3 AND student_uuid <> $1;",
                params![suuid, sid, log_date],
            )
            .map_err(|err| format!("Gagal menyelaraskan UUID absensi '{full_name}': {err}"))?;

            conn.execute(
                "INSERT INTO attendance_logs (
                    id, student_id, student_uuid, academic_year, log_date, check_in_time,
                    status, recorded_by_counselor_id, recorded_by_device, notes, updated_at, deleted_at
                 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULL)
                 ON CONFLICT(student_uuid, log_date) DO UPDATE SET
                    student_id = excluded.student_id,
                    academic_year = excluded.academic_year,
                    check_in_time = excluded.check_in_time,
                    status = excluded.status,
                    recorded_by_counselor_id = excluded.recorded_by_counselor_id,
                    recorded_by_device = excluded.recorded_by_device,
                    notes = excluded.notes,
                    updated_at = excluded.updated_at,
                    deleted_at = NULL;",
                params![
                    new_id,
                    sid,
                    suuid,
                    year,
                    log_date,
                    check_in_time,
                    status,
                    counselor_id,
                    device,
                    notes,
                    now
                ],
            )
            .map_err(|err| format!("Gagal menyimpan absensi '{full_name}': {err}"))?;

            let actual_id: String = conn
                .query_row(
                    "SELECT id FROM attendance_logs WHERE student_uuid = $1 AND log_date = $2;",
                    params![suuid, log_date],
                    |r| r.get(0),
                )
                .map_err(|err| format!("Gagal membaca ID absensi tersimpan: {err}"))?;

            out.push(AttendanceLogRow {
                id: actual_id,
                student_id: sid,
                student_uuid: suuid,
                student_name: full_name,
                nisn,
                class_name,
                academic_year: year,
                log_date,
                check_in_time,
                status: status.to_string(),
                recorded_by_counselor_id: counselor_id,
                recorded_by_device: device,
                notes,
                updated_at: now.clone(),
            });
        }
        Ok(out)
    })();

    match res {
        Ok(rows) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_record_attendance;")
                .map_err(|err| format!("Gagal menyelesaikan transaksi absensi: {err}"))?;
            Ok(rows)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_record_attendance; RELEASE SAVEPOINT sp_record_attendance;");
            Err(err)
        }
    }
}

pub fn bk_record_attendance(
    db_state: &DbState,
    items: Vec<AttendanceEntryInput>,
) -> Result<Vec<AttendanceLogRow>, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_record_attendance_on_conn(conn, items)
}

pub fn bk_list_attendance_on_conn(
    conn: &Connection,
    filter: ListAttendanceFilter,
) -> Result<Vec<AttendanceLogRow>, String> {
    let year = opt_trimmed(filter.academic_year);
    let log_date = opt_trimmed(filter.log_date);
    let start_date = opt_trimmed(filter.start_date);
    let end_date = opt_trimmed(filter.end_date);
    let class_key = opt_trimmed(filter.class_name).map(|c| normalize_class_key(&c));
    let allowed_classes = counselor_assigned_class_keys(
        conn,
        filter.counselor_id.as_deref(),
        year.as_deref(),
    )?;

    let mut stmt = conn
        .prepare(
            "SELECT a.id, a.student_id, a.student_uuid, s.full_name, COALESCE(s.nisn, ''),
                    s.class_name, a.academic_year, a.log_date, a.check_in_time, a.status,
                    a.recorded_by_counselor_id, a.recorded_by_device, a.notes, a.updated_at
             FROM attendance_logs a
             JOIN students s ON s.id = a.student_id
             WHERE a.deleted_at IS NULL
               AND s.deleted_at IS NULL
               AND ($1 IS NULL OR a.academic_year = $1)
               AND ($2 IS NULL OR a.log_date = $2)
               AND ($3 IS NULL OR a.log_date >= $3)
               AND ($4 IS NULL OR a.log_date <= $4)
             ORDER BY a.log_date DESC, s.class_name ASC, s.full_name ASC;",
        )
        .map_err(|err| format!("Gagal menyiapkan daftar absensi: {err}"))?;

    let rows = stmt
        .query_map(params![year, log_date, start_date, end_date], |r| {
            Ok(AttendanceLogRow {
                id: r.get(0)?,
                student_id: r.get(1)?,
                student_uuid: r.get(2)?,
                student_name: r.get(3)?,
                nisn: r.get(4)?,
                class_name: r.get(5)?,
                academic_year: r.get(6)?,
                log_date: r.get(7)?,
                check_in_time: r.get(8)?,
                status: r.get(9)?,
                recorded_by_counselor_id: r.get(10)?,
                recorded_by_device: r.get(11)?,
                notes: r.get(12)?,
                updated_at: r.get(13)?,
            })
        })
        .map_err(|err| format!("Gagal membaca daftar absensi: {err}"))?;

    let mut out = Vec::new();
    for r in rows {
        let row = r.map_err(|err| format!("Gagal memindai baris absensi: {err}"))?;
        let rkey = normalize_class_key(&row.class_name);
        if let Some(ref ck) = class_key
            && &rkey != ck
        {
            continue;
        }
        if let Some(ref allowed) = allowed_classes
            && !allowed.contains(&rkey)
        {
            continue;
        }
        out.push(row);
    }
    Ok(out)
}

pub fn bk_list_attendance(
    db_state: &DbState,
    filter: ListAttendanceFilter,
) -> Result<Vec<AttendanceLogRow>, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_list_attendance_on_conn(conn, filter)
}

pub fn bk_delete_attendance_on_conn(conn: &Connection, id: &str) -> Result<(), String> {
    let clean = id.trim();
    if clean.is_empty() {
        return Err("ID absensi tidak valid.".to_string());
    }
    soft_delete_row(conn, "attendance_logs", "id", clean)?;
    Ok(())
}

pub fn bk_delete_attendance(db_state: &DbState, id: String) -> Result<(), String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_delete_attendance_on_conn(conn, &id)
}

pub fn bk_add_behavior_point_on_conn(
    conn: &Connection,
    input: AddBehaviorPointInput,
) -> Result<BehaviorPointRow, String> {
    let category = normalize_behavior_category(&input.category)?;
    let title = input.title.trim().to_string();
    if title.is_empty() {
        return Err("Judul pelanggaran atau prestasi wajib diisi.".to_string());
    }
    if input.points == 0 {
        return Err("Nilai poin tidak boleh nol.".to_string());
    }
    let normalized_points = if category == "prestasi" {
        input.points.abs()
    } else {
        -input.points.abs()
    };

    let (sid, suuid, full_name, nisn, class_name, _) =
        resolve_student_for_sync_record(conn, input.student_id, input.student_uuid.as_deref())?;
    let year = opt_trimmed(input.academic_year).unwrap_or_else(|| active_academic_year_on_conn(conn));
    let now = now_utc_iso();
    let occurred_at = opt_trimmed(input.occurred_at).unwrap_or_else(|| now[..16].replace('T', " "));
    let notes = opt_trimmed(input.notes);
    let counselor_id = opt_trimmed(input.recorded_by_counselor_id);
    let device = opt_trimmed(input.recorded_by_device).unwrap_or_else(|| "desktop".to_string());
    let share_with_parent = input.share_with_parent.unwrap_or(true);
    let id = generate_uuid_v4()?;

    conn.execute(
        "INSERT INTO behavior_points (
            id, student_id, student_uuid, academic_year, occurred_at, category, title, points,
            notes, recorded_by_counselor_id, recorded_by_device, share_with_parent, updated_at, deleted_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NULL);",
        params![
            id,
            sid,
            suuid,
            year,
            occurred_at,
            category,
            title,
            normalized_points,
            notes,
            counselor_id,
            device,
            if share_with_parent { 1i64 } else { 0i64 },
            now
        ],
    )
    .map_err(|err| format!("Gagal menyimpan poin perilaku siswa: {err}"))?;

    Ok(BehaviorPointRow {
        id,
        student_id: sid,
        student_uuid: suuid,
        student_name: full_name,
        nisn,
        class_name,
        academic_year: year,
        occurred_at,
        category: category.to_string(),
        title,
        points: normalized_points,
        notes,
        recorded_by_counselor_id: counselor_id,
        recorded_by_device: device,
        share_with_parent,
        updated_at: now,
    })
}

pub fn bk_add_behavior_point(
    db_state: &DbState,
    input: AddBehaviorPointInput,
) -> Result<BehaviorPointRow, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_add_behavior_point_on_conn(conn, input)
}

pub fn bk_list_behavior_points_on_conn(
    conn: &Connection,
    filter: ListBehaviorPointsFilter,
) -> Result<Vec<BehaviorPointRow>, String> {
    let year = opt_trimmed(filter.academic_year);
    let category = match opt_trimmed(filter.category) {
        Some(c) => Some(normalize_behavior_category(&c)?.to_string()),
        None => None,
    };
    let class_key = opt_trimmed(filter.class_name).map(|c| normalize_class_key(&c));
    let allowed_classes = counselor_assigned_class_keys(
        conn,
        filter.counselor_id.as_deref(),
        year.as_deref(),
    )?;

    let mut stmt = conn
        .prepare(
            "SELECT b.id, b.student_id, b.student_uuid, s.full_name, COALESCE(s.nisn, ''),
                    s.class_name, b.academic_year, b.occurred_at, b.category, b.title, b.points,
                    b.notes, b.recorded_by_counselor_id, b.recorded_by_device,
                    b.share_with_parent, b.updated_at
             FROM behavior_points b
             JOIN students s ON s.id = b.student_id
             WHERE b.deleted_at IS NULL
               AND s.deleted_at IS NULL
               AND ($1 IS NULL OR b.academic_year = $1)
               AND ($2 IS NULL OR b.student_id = $2)
               AND ($3 IS NULL OR b.category = $3)
             ORDER BY b.occurred_at DESC, b.rowid DESC;",
        )
        .map_err(|err| format!("Gagal menyiapkan daftar poin perilaku: {err}"))?;

    let rows = stmt
        .query_map(params![year, filter.student_id, category], |r| {
            Ok(BehaviorPointRow {
                id: r.get(0)?,
                student_id: r.get(1)?,
                student_uuid: r.get(2)?,
                student_name: r.get(3)?,
                nisn: r.get(4)?,
                class_name: r.get(5)?,
                academic_year: r.get(6)?,
                occurred_at: r.get(7)?,
                category: r.get(8)?,
                title: r.get(9)?,
                points: r.get(10)?,
                notes: r.get(11)?,
                recorded_by_counselor_id: r.get(12)?,
                recorded_by_device: r.get(13)?,
                share_with_parent: r.get::<_, i64>(14).unwrap_or(1) != 0,
                updated_at: r.get(15)?,
            })
        })
        .map_err(|err| format!("Gagal membaca daftar poin perilaku: {err}"))?;

    let mut out = Vec::new();
    for r in rows {
        let row = r.map_err(|err| format!("Gagal memindai baris poin perilaku: {err}"))?;
        let rkey = normalize_class_key(&row.class_name);
        if let Some(ref ck) = class_key
            && &rkey != ck
        {
            continue;
        }
        if let Some(ref allowed) = allowed_classes
            && !allowed.contains(&rkey)
        {
            continue;
        }
        out.push(row);
    }
    Ok(out)
}

pub fn bk_list_behavior_points(
    db_state: &DbState,
    filter: ListBehaviorPointsFilter,
) -> Result<Vec<BehaviorPointRow>, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_list_behavior_points_on_conn(conn, filter)
}

pub fn bk_delete_behavior_point_on_conn(conn: &Connection, id: &str) -> Result<(), String> {
    let clean = id.trim();
    if clean.is_empty() {
        return Err("ID poin perilaku tidak valid.".to_string());
    }
    soft_delete_row(conn, "behavior_points", "id", clean)?;
    Ok(())
}

pub fn bk_delete_behavior_point(db_state: &DbState, id: String) -> Result<(), String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_delete_behavior_point_on_conn(conn, &id)
}

fn compute_early_warning_students_on_conn(
    conn: &Connection,
    academic_year: Option<&str>,
    class_name: Option<&str>,
    counselor_id: Option<&str>,
    reference_date: &str,
) -> Result<Vec<StudentAttendancePointSummary>, String> {
    let summary = bk_get_attendance_points_summary_on_conn(
        conn,
        AttendancePointsSummaryFilter {
            academic_year: academic_year.map(ToOwned::to_owned),
            class_name: class_name.map(ToOwned::to_owned),
            counselor_id: counselor_id.map(ToOwned::to_owned),
            reference_date: Some(reference_date.to_string()),
        },
    )?;
    Ok(summary.early_warning_students)
}

pub fn bk_get_attendance_points_summary_on_conn(
    conn: &Connection,
    filter: AttendancePointsSummaryFilter,
) -> Result<AttendancePointsSummary, String> {
    let acad_year = opt_trimmed(filter.academic_year).unwrap_or_else(|| active_academic_year_on_conn(conn));
    let ref_date = match opt_trimmed(filter.reference_date) {
        Some(d) => validate_ymd_date(&d, "Tanggal referensi")?,
        None => today_ymd_utc(),
    };
    let class_key_filter = opt_trimmed(filter.class_name).map(|c| normalize_class_key(&c));
    let allowed_classes = counselor_assigned_class_keys(
        conn,
        filter.counselor_id.as_deref(),
        Some(&acad_year),
    )?;

    let mut students_map: HashMap<i64, StudentAttendancePointSummary> = HashMap::new();
    let mut ordered_ids: Vec<i64> = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, COALESCE(sync_uuid, ''), full_name, class_name
                 FROM students
                 WHERE deleted_at IS NULL AND lower(trim(status)) IN ('active', 'aktif')
                 ORDER BY class_name ASC, full_name ASC;",
            )
            .map_err(|err| format!("Gagal membaca daftar siswa untuk rekap absensi: {err}"))?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let sid: i64 = r.get(0).unwrap_or(0);
            let suuid: String = r.get(1).unwrap_or_default();
            let full_name: String = r.get(2).unwrap_or_default();
            let class_name: String = r.get(3).unwrap_or_default();
            let rkey = normalize_class_key(&class_name);
            if let Some(ref ck) = class_key_filter
                && &rkey != ck
            {
                continue;
            }
            if let Some(ref allowed) = allowed_classes
                && !allowed.contains(&rkey)
            {
                continue;
            }
            ordered_ids.push(sid);
            students_map.insert(
                sid,
                StudentAttendancePointSummary {
                    student_id: sid,
                    student_uuid: suuid,
                    student_name: full_name,
                    class_name,
                    hadir_count: 0,
                    terlambat_count: 0,
                    izin_count: 0,
                    sakit_count: 0,
                    alpa_count: 0,
                    recent_30d_late_or_alpa: 0,
                    achievement_points: 0,
                    violation_points: 0,
                    net_points: 0,
                    is_early_warning: false,
                    warning_reasons: Vec::new(),
                },
            );
        }
    }

    {
        let cutoff_30d: String = conn
            .query_row("SELECT date($1, '-30 days');", [&ref_date], |r| r.get(0))
            .unwrap_or_else(|_| ref_date.clone());
        let mut stmt = conn
            .prepare(
                "SELECT student_id, status, log_date
                 FROM attendance_logs
                 WHERE deleted_at IS NULL AND academic_year = $1;",
            )
            .map_err(|err| format!("Gagal membaca rekap absensi siswa: {err}"))?;
        let mut rows = stmt.query([&acad_year]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let sid: i64 = r.get(0).unwrap_or(0);
            let status: String = r.get(1).unwrap_or_default();
            let log_date: String = r.get(2).unwrap_or_default();
            let in_30d = log_date >= cutoff_30d && log_date <= ref_date;
            let Some(st) = students_map.get_mut(&sid) else {
                continue;
            };
            match status.as_str() {
                "hadir" => st.hadir_count += 1,
                "terlambat" => {
                    st.terlambat_count += 1;
                    if in_30d {
                        st.recent_30d_late_or_alpa += 1;
                    }
                }
                "izin" => st.izin_count += 1,
                "sakit" => st.sakit_count += 1,
                "alpa" => {
                    st.alpa_count += 1;
                    if in_30d {
                        st.recent_30d_late_or_alpa += 1;
                    }
                }
                _ => {}
            }
        }
    }

    {
        let mut stmt = conn
            .prepare(
                "SELECT student_id, category, points
                 FROM behavior_points
                 WHERE deleted_at IS NULL AND academic_year = $1;",
            )
            .map_err(|err| format!("Gagal membaca rekap poin perilaku siswa: {err}"))?;
        let mut rows = stmt.query([&acad_year]).map_err(|err| err.to_string())?;
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let sid: i64 = r.get(0).unwrap_or(0);
            let category: String = r.get(1).unwrap_or_default();
            let pts: i64 = r.get(2).unwrap_or(0);
            let Some(st) = students_map.get_mut(&sid) else {
                continue;
            };
            if category == "prestasi" {
                st.achievement_points += pts.abs();
            } else {
                st.violation_points += -pts.abs();
            }
            st.net_points = st.achievement_points + st.violation_points;
        }
    }

    let mut class_map: HashMap<String, ClassAttendancePointSummary> = HashMap::new();
    let mut student_summaries = Vec::with_capacity(ordered_ids.len());
    let mut early_warning_students = Vec::new();

    for sid in ordered_ids {
        let Some(mut st) = students_map.remove(&sid) else {
            continue;
        };
        if st.recent_30d_late_or_alpa >= 3 {
            st.warning_reasons.push(format!(
                "Terlambat/Alpa {}x dalam 30 hari terakhir",
                st.recent_30d_late_or_alpa
            ));
        }
        if st.violation_points <= -30 {
            st.warning_reasons.push(format!(
                "Akumulasi poin pelanggaran {} poin",
                st.violation_points
            ));
        }
        st.is_early_warning = !st.warning_reasons.is_empty();

        let cls_entry = class_map
            .entry(st.class_name.clone())
            .or_insert_with(|| ClassAttendancePointSummary {
                class_name: st.class_name.clone(),
                student_count: 0,
                hadir_count: 0,
                terlambat_count: 0,
                izin_count: 0,
                sakit_count: 0,
                alpa_count: 0,
                achievement_points: 0,
                violation_points: 0,
                early_warning_count: 0,
            });
        cls_entry.student_count += 1;
        cls_entry.hadir_count += st.hadir_count;
        cls_entry.terlambat_count += st.terlambat_count;
        cls_entry.izin_count += st.izin_count;
        cls_entry.sakit_count += st.sakit_count;
        cls_entry.alpa_count += st.alpa_count;
        cls_entry.achievement_points += st.achievement_points;
        cls_entry.violation_points += st.violation_points;
        if st.is_early_warning {
            cls_entry.early_warning_count += 1;
            early_warning_students.push(st.clone());
        }
        student_summaries.push(st);
    }

    let mut class_summaries: Vec<ClassAttendancePointSummary> = class_map.into_values().collect();
    class_summaries.sort_by(|a, b| a.class_name.cmp(&b.class_name));
    early_warning_students.sort_by(|a, b| {
        a.violation_points
            .cmp(&b.violation_points)
            .then_with(|| b.recent_30d_late_or_alpa.cmp(&a.recent_30d_late_or_alpa))
    });

    Ok(AttendancePointsSummary {
        academic_year: acad_year,
        reference_date: ref_date,
        total_students: student_summaries.len(),
        early_warning_count: early_warning_students.len(),
        student_summaries,
        class_summaries,
        early_warning_students,
    })
}

pub fn bk_get_attendance_points_summary(
    db_state: &DbState,
    filter: AttendancePointsSummaryFilter,
) -> Result<AttendancePointsSummary, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_get_attendance_points_summary_on_conn(conn, filter)
}

pub fn bk_list_student_qr_cards_on_conn(
    conn: &Connection,
    class_name: Option<&str>,
    counselor_id: Option<&str>,
    academic_year: Option<&str>,
) -> Result<Vec<StudentQrCard>, String> {
    let class_key_filter = class_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(normalize_class_key);
    let allowed_classes = counselor_assigned_class_keys(conn, counselor_id, academic_year)?;

    let mut stmt = conn
        .prepare(
            "SELECT id, COALESCE(sync_uuid, ''), COALESCE(nisn, ''), full_name, class_name
             FROM students
             WHERE deleted_at IS NULL
               AND lower(trim(COALESCE(status, 'active'))) IN ('active', 'aktif', '')
             ORDER BY class_name ASC, full_name ASC;",
        )
        .map_err(|err| format!("Gagal menyiapkan kartu QR siswa: {err}"))?;

    let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().map_err(|err| err.to_string())? {
        let sid: i64 = r.get(0).unwrap_or(0);
        let mut suuid: String = r.get(1).unwrap_or_default();
        let nisn: String = r.get(2).unwrap_or_default();
        let full_name: String = r.get(3).unwrap_or_default();
        let cls: String = r.get(4).unwrap_or_default();
        let rkey = normalize_class_key(&cls);
        if let Some(ref ck) = class_key_filter
            && &rkey != ck
        {
            continue;
        }
        if let Some(ref allowed) = allowed_classes
            && !allowed.contains(&rkey)
        {
            continue;
        }
        if suuid.trim().is_empty() {
            suuid = generate_uuid_v4()?;
            conn.execute(
                "UPDATE students SET sync_uuid = $1, updated_at = $2 WHERE id = $3;",
                params![suuid, now_utc_iso(), sid],
            )
            .map_err(|err| format!("Gagal melengkapi sync_uuid kartu QR siswa: {err}"))?;
        }
        out.push(StudentQrCard {
            student_id: sid,
            qr_payload: format!("SBKQR:v1:{suuid}"),
            student_uuid: suuid,
            nisn,
            full_name,
            class_name: cls,
        });
    }
    Ok(out)
}

pub fn bk_list_student_qr_cards(
    db_state: &DbState,
    class_name: Option<String>,
    counselor_id: Option<String>,
    academic_year: Option<String>,
) -> Result<Vec<StudentQrCard>, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_list_student_qr_cards_on_conn(
        conn,
        class_name.as_deref(),
        counselor_id.as_deref(),
        academic_year.as_deref(),
    )
}

// --- Tahap C.3: RBAC Perangkat LAN & Portal Wali Murid Lokal ---

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedDeviceRow {
    pub device_id: String,
    pub device_name: String,
    pub device_type: String,
    pub role: String,
    pub counselor_id: Option<String>,
    pub counselor_name: Option<String>,
    pub is_revoked: bool,
    pub last_sync_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

pub fn bk_list_paired_devices_on_conn(conn: &Connection) -> Result<Vec<PairedDeviceRow>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT d.device_id, d.device_name, d.device_type, d.role, d.counselor_id,
                    c.name, d.is_revoked, d.last_sync_at, d.created_at, d.updated_at
             FROM paired_devices d
             LEFT JOIN bk_counselors c ON c.id = d.counselor_id AND c.deleted_at IS NULL
             ORDER BY d.is_revoked ASC, d.updated_at DESC, d.device_name ASC;",
        )
        .map_err(|err| format!("Gagal menyiapkan daftar perangkat LAN: {err}"))?;
    let rows = stmt
        .query_map([], |r| {
            Ok(PairedDeviceRow {
                device_id: r.get(0)?,
                device_name: r.get(1)?,
                device_type: r.get(2)?,
                role: r.get(3)?,
                counselor_id: r.get(4)?,
                counselor_name: r.get(5)?,
                is_revoked: r.get::<_, i64>(6).unwrap_or(0) != 0,
                last_sync_at: r.get(7)?,
                created_at: r.get(8)?,
                updated_at: r.get(9)?,
            })
        })
        .map_err(|err| format!("Gagal membaca daftar perangkat LAN: {err}"))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|err| format!("Gagal memindai perangkat LAN: {err}"))?);
    }
    Ok(out)
}

pub fn bk_list_paired_devices(db_state: &DbState) -> Result<Vec<PairedDeviceRow>, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_list_paired_devices_on_conn(conn)
}

pub fn bk_rename_paired_device_on_conn(
    conn: &Connection,
    device_id: &str,
    device_name: &str,
) -> Result<(), String> {
    let clean_id = device_id.trim();
    let clean_name = device_name.trim();
    if clean_id.is_empty() {
        return Err("ID perangkat tidak boleh kosong.".to_string());
    }
    if clean_name.is_empty() {
        return Err("Nama perangkat tidak boleh kosong.".to_string());
    }
    let updated = conn
        .execute(
            "UPDATE paired_devices SET device_name = $1, updated_at = $2 WHERE device_id = $3;",
            params![clean_name, now_utc_iso(), clean_id],
        )
        .map_err(|err| format!("Gagal mengubah nama perangkat: {err}"))?;
    if updated == 0 {
        return Err(format!("Perangkat '{clean_id}' tidak ditemukan."));
    }
    Ok(())
}

pub fn bk_rename_paired_device(
    db_state: &DbState,
    device_id: String,
    device_name: String,
) -> Result<(), String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_rename_paired_device_on_conn(conn, &device_id, &device_name)
}

pub fn bk_revoke_paired_device_on_conn(conn: &Connection, device_id: &str) -> Result<(), String> {
    let clean_id = device_id.trim();
    if clean_id.is_empty() {
        return Err("ID perangkat tidak boleh kosong.".to_string());
    }
    let updated = conn
        .execute(
            "UPDATE paired_devices SET is_revoked = 1, updated_at = $1 WHERE device_id = $2;",
            params![now_utc_iso(), clean_id],
        )
        .map_err(|err| format!("Gagal mencabut akses perangkat: {err}"))?;
    if updated == 0 {
        return Err(format!("Perangkat '{clean_id}' tidak ditemukan."));
    }
    Ok(())
}

pub fn bk_revoke_paired_device(db_state: &DbState, device_id: String) -> Result<(), String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_revoke_paired_device_on_conn(conn, &device_id)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParentPortalCard {
    pub school_name: String,
    pub school_npsn: String,
    pub school_code: String,
    pub student_id: i64,
    pub student_uuid: String,
    pub nisn: String,
    pub full_name: String,
    pub class_name: String,
    pub parent_phone: Option<String>,
    pub portal_token: Option<String>,
    pub access_pin: Option<String>,
    pub portal_url: Option<String>,
    pub token_version: i64,
    pub is_active: bool,
    pub shared_parent_note: Option<String>,
    pub share_parent_note: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateParentPortalBatchInput {
    pub class_name: Option<String>,
    pub student_ids: Option<Vec<i64>>,
    pub counselor_id: Option<String>,
    pub academic_year: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateParentPortalBatchResult {
    pub created_count: usize,
    pub skipped_existing_count: usize,
    pub skipped_alumni_count: usize,
    pub cards: Vec<ParentPortalCard>,
}

struct SchoolPortalProfile {
    school_name: String,
    school_npsn: String,
    school_code: String,
    school_phone: String,
    school_address: String,
}

fn read_school_portal_profile(conn: &Connection) -> SchoolPortalProfile {
    let (school_name, npsn, phone, address): (String, String, String, String) = conn
        .query_row(
            "SELECT COALESCE(school_name, ''), COALESCE(npsn, ''),
                    CASE WHEN trim(COALESCE(school_phone, '')) <> '' THEN school_phone ELSE COALESCE(phone_email, '') END,
                    COALESCE(address, '')
             FROM school_settings WHERE id = 1 LIMIT 1;",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap_or_default();

    let clean_npsn = npsn.trim().to_string();
    let school_code = if !clean_npsn.is_empty() {
        clean_npsn
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .to_ascii_uppercase()
    } else {
        let derived: String = school_name
            .split_whitespace()
            .filter_map(|w| w.chars().find(|c| c.is_ascii_alphanumeric()))
            .take(8)
            .collect::<String>()
            .to_ascii_uppercase();
        if derived.is_empty() {
            "SIGURUBK".to_string()
        } else {
            derived
        }
    };

    SchoolPortalProfile {
        school_name,
        school_npsn: clean_npsn,
        school_code,
        school_phone: phone.trim().to_string(),
        school_address: address.trim().to_string(),
    }
}

pub(crate) fn is_student_active_status(status: &str) -> bool {
    matches!(
        status.trim().to_ascii_lowercase().as_str(),
        "active" | "aktif" | ""
    )
}

fn generate_portal_token_32() -> Result<String, String> {
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).map_err(|_| "Gagal membuat token portal acak.".to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn generate_access_pin_6() -> Result<String, String> {
    const LIMIT: u32 = (u32::MAX / 1_000_000) * 1_000_000;
    loop {
        let mut buf = [0u8; 4];
        getrandom::fill(&mut buf).map_err(|_| "Gagal membuat PIN akses acak.".to_string())?;
        let val = u32::from_le_bytes(buf);
        if val < LIMIT {
            return Ok(format!("{:06}", val % 1_000_000));
        }
    }
}

fn generate_pin_salt_hex() -> Result<String, String> {
    let mut buf = [0u8; 16];
    getrandom::fill(&mut buf).map_err(|_| "Gagal membuat salt PIN acak.".to_string())?;
    let mut hex = String::with_capacity(32);
    for b in buf {
        let _ = write!(&mut hex, "{b:02x}");
    }
    Ok(hex)
}

fn build_portal_credentials() -> Result<(String, String, String, String, String, String), String> {
    let token = generate_portal_token_32()?;
    let token_hash = sha256_hex_str(&token);
    let token_prefix: String = token.chars().take(8).collect();
    let pin = generate_access_pin_6()?;
    let salt = generate_pin_salt_hex()?;
    let pin_hash = sha256_hex_str(&format!("{salt}:{pin}"));
    Ok((token, token_hash, token_prefix, pin, salt, pin_hash))
}

fn ensure_student_uuid_on_conn(
    conn: &Connection,
    student_id: i64,
    existing_uuid: &str,
    now: &str,
) -> Result<String, String> {
    let trimmed = existing_uuid.trim();
    if !trimmed.is_empty() {
        return Ok(trimmed.to_string());
    }
    let uuid = generate_uuid_v4()?;
    conn.execute(
        "UPDATE students SET sync_uuid = $1, updated_at = $2 WHERE id = $3;",
        params![uuid, now, student_id],
    )
    .map_err(|err| format!("Gagal melengkapi UUID siswa #{student_id}: {err}"))?;
    Ok(uuid)
}

fn read_parent_portal_card_by_student(
    conn: &Connection,
    student_id: i64,
) -> Result<ParentPortalCard, String> {
    let school = read_school_portal_profile(conn);
    conn.query_row(
        "SELECT s.id, COALESCE(p.student_uuid, s.sync_uuid, ''), COALESCE(s.nisn, ''),
                s.full_name, s.class_name, NULLIF(trim(COALESCE(s.parent_phone, '')), ''),
                p.portal_token, p.access_pin, COALESCE(p.token_version, 0),
                COALESCE(p.is_active, 0), p.shared_parent_note, COALESCE(p.share_parent_note, 0)
         FROM students s
         LEFT JOIN parent_portal_access p ON p.student_id = s.id
         WHERE s.id = $1 AND s.deleted_at IS NULL;",
        [student_id],
        |r| {
            let token: Option<String> = r.get(6)?;
            let portal_url = token
                .as_ref()
                .map(|t| format!("https://sigurubk-portal.pages.dev/a/{t}"));
            Ok(ParentPortalCard {
                school_name: school.school_name.clone(),
                school_npsn: school.school_npsn.clone(),
                school_code: school.school_code.clone(),
                student_id: r.get(0)?,
                student_uuid: r.get(1)?,
                nisn: r.get(2)?,
                full_name: r.get(3)?,
                class_name: r.get(4)?,
                parent_phone: r.get(5)?,
                portal_token: token,
                access_pin: r.get(7)?,
                portal_url,
                token_version: r.get(8)?,
                is_active: r.get::<_, i64>(9)? != 0,
                shared_parent_note: r.get(10)?,
                share_parent_note: r.get::<_, i64>(11)? != 0,
            })
        },
    )
    .map_err(|err| format!("Kartu akses portal siswa #{student_id} tidak ditemukan: {err}"))
}

pub fn bk_generate_parent_portal_access_batch_on_conn(
    conn: &Connection,
    input: GenerateParentPortalBatchInput,
) -> Result<GenerateParentPortalBatchResult, String> {
    let class_key_filter = input
        .class_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(normalize_class_key);
    let id_filter: Option<HashSet<i64>> = input
        .student_ids
        .filter(|v| !v.is_empty())
        .map(|v| v.into_iter().collect());
    let allowed_classes = counselor_assigned_class_keys(
        conn,
        input.counselor_id.as_deref(),
        input.academic_year.as_deref(),
    )?;

    let mut stmt = conn
        .prepare(
            "SELECT s.id, COALESCE(s.sync_uuid, ''), s.class_name, COALESCE(s.status, 'active'),
                    p.student_id IS NOT NULL
             FROM students s
             LEFT JOIN parent_portal_access p ON p.student_id = s.id
             WHERE s.deleted_at IS NULL
             ORDER BY s.class_name ASC, s.full_name ASC;",
        )
        .map_err(|err| format!("Gagal memindai siswa untuk akses portal wali: {err}"))?;
    let candidates: Vec<(i64, String, String, String, bool)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
        .map_err(|err| err.to_string())?
        .filter_map(Result::ok)
        .collect();
    drop(stmt);

    let now = now_utc_iso();
    conn.execute_batch("SAVEPOINT sp_gen_parent_portal;")
        .map_err(|err| format!("Gagal memulai transaksi pembuatan akses portal: {err}"))?;

    let work = (|| -> Result<GenerateParentPortalBatchResult, String> {
        let mut created_ids = Vec::new();
        let mut skipped_existing_count = 0usize;
        let mut skipped_alumni_count = 0usize;

        for (sid, raw_uuid, cls, status, already_exists) in candidates {
            if let Some(ref ids) = id_filter
                && !ids.contains(&sid)
            {
                continue;
            }
            let rkey = normalize_class_key(&cls);
            if let Some(ref ck) = class_key_filter
                && &rkey != ck
            {
                continue;
            }
            if let Some(ref allowed) = allowed_classes
                && !allowed.contains(&rkey)
            {
                continue;
            }
            if !is_student_active_status(&status) {
                skipped_alumni_count += 1;
                continue;
            }
            if already_exists {
                skipped_existing_count += 1;
                continue;
            }

            let suuid = ensure_student_uuid_on_conn(conn, sid, &raw_uuid, &now)?;
            let (token, token_hash, token_prefix, pin, salt, pin_hash) = build_portal_credentials()?;
            conn.execute(
                "INSERT INTO parent_portal_access (
                    student_id, student_uuid, portal_token, portal_token_hash, token_prefix,
                    access_pin, access_pin_salt, access_pin_hash, token_version,
                    is_active, shared_parent_note, share_parent_note, created_at, updated_at
                 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, 1, NULL, 0, $9, $9);",
                params![
                    sid,
                    suuid,
                    token,
                    token_hash,
                    token_prefix,
                    pin,
                    salt,
                    pin_hash,
                    now
                ],
            )
            .map_err(|err| format!("Gagal membuat akses portal untuk siswa #{sid}: {err}"))?;
            created_ids.push(sid);
        }

        let mut cards = Vec::with_capacity(created_ids.len());
        for sid in &created_ids {
            cards.push(read_parent_portal_card_by_student(conn, *sid)?);
        }

        Ok(GenerateParentPortalBatchResult {
            created_count: created_ids.len(),
            skipped_existing_count,
            skipped_alumni_count,
            cards,
        })
    })();

    match work {
        Ok(res) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_gen_parent_portal;")
                .map_err(|err| format!("Gagal mengkomit akses portal wali: {err}"))?;
            Ok(res)
        }
        Err(err) => {
            let _ = conn.execute_batch(
                "ROLLBACK TO SAVEPOINT sp_gen_parent_portal; RELEASE SAVEPOINT sp_gen_parent_portal;",
            );
            Err(err)
        }
    }
}

pub fn bk_generate_parent_portal_access_batch(
    db_state: &DbState,
    input: GenerateParentPortalBatchInput,
) -> Result<GenerateParentPortalBatchResult, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_generate_parent_portal_access_batch_on_conn(conn, input)
}

pub fn bk_reset_parent_portal_access_on_conn(
    conn: &Connection,
    student_id: i64,
) -> Result<ParentPortalCard, String> {
    let (raw_uuid, status, full_name): (String, String, String) = conn
        .query_row(
            "SELECT COALESCE(sync_uuid, ''), COALESCE(status, 'active'), full_name
             FROM students
             WHERE id = $1 AND deleted_at IS NULL;",
            [student_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|_| format!("Siswa #{student_id} tidak ditemukan."))?;
    if !is_student_active_status(&status) {
        return Err(format!(
            "Akses portal untuk '{full_name}' ditolak karena berstatus '{status}' (bukan siswa aktif)."
        ));
    }
    let now = now_utc_iso();
    let suuid = ensure_student_uuid_on_conn(conn, student_id, &raw_uuid, &now)?;
    let (token, token_hash, token_prefix, pin, salt, pin_hash) = build_portal_credentials()?;

    let updated = conn
        .execute(
            "UPDATE parent_portal_access
             SET student_uuid = $1,
                 portal_token = $2,
                 portal_token_hash = $3,
                 token_prefix = $4,
                 access_pin = $5,
                 access_pin_salt = $6,
                 access_pin_hash = $7,
                 token_version = token_version + 1,
                 is_active = 1,
                 updated_at = $8
             WHERE student_id = $9;",
            params![
                suuid,
                token,
                token_hash,
                token_prefix,
                pin,
                salt,
                pin_hash,
                now,
                student_id
            ],
        )
        .map_err(|err| format!("Gagal mereset akses portal wali: {err}"))?;
    if updated == 0 {
        conn.execute(
            "INSERT INTO parent_portal_access (
                student_id, student_uuid, portal_token, portal_token_hash, token_prefix,
                access_pin, access_pin_salt, access_pin_hash, token_version,
                is_active, shared_parent_note, share_parent_note, created_at, updated_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, 1, NULL, 0, $9, $9);",
            params![
                student_id,
                suuid,
                token,
                token_hash,
                token_prefix,
                pin,
                salt,
                pin_hash,
                now
            ],
        )
        .map_err(|err| format!("Gagal membuat akses portal wali baru: {err}"))?;
    }
    read_parent_portal_card_by_student(conn, student_id)
}

pub fn bk_reset_parent_portal_access(
    db_state: &DbState,
    student_id: i64,
) -> Result<ParentPortalCard, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_reset_parent_portal_access_on_conn(conn, student_id)
}

pub fn bk_set_parent_portal_active_on_conn(
    conn: &Connection,
    student_id: i64,
    is_active: bool,
) -> Result<ParentPortalCard, String> {
    if is_active {
        let status: String = conn
            .query_row(
                "SELECT COALESCE(status, 'active') FROM students WHERE id = $1 AND deleted_at IS NULL;",
                [student_id],
                |r| r.get(0),
            )
            .map_err(|_| format!("Siswa #{student_id} tidak ditemukan."))?;
        if !is_student_active_status(&status) {
            return Err(format!(
                "Tidak dapat mengaktifkan akses portal untuk siswa berstatus '{status}'."
            ));
        }
    }
    let now = now_utc_iso();
    let updated = if is_active {
        conn.execute(
            "UPDATE parent_portal_access SET is_active = 1, updated_at = $1 WHERE student_id = $2;",
            params![now, student_id],
        )
    } else {
        conn.execute(
            "UPDATE parent_portal_access
             SET is_active = 0, token_version = token_version + 1, updated_at = $1
             WHERE student_id = $2;",
            params![now, student_id],
        )
    }
    .map_err(|err| format!("Gagal mengubah status aktif portal wali: {err}"))?;
    if updated == 0 {
        return Err(format!(
            "Akses portal untuk siswa #{student_id} belum dibuat."
        ));
    }
    read_parent_portal_card_by_student(conn, student_id)
}

pub fn bk_set_parent_portal_active(
    db_state: &DbState,
    student_id: i64,
    is_active: bool,
) -> Result<ParentPortalCard, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_set_parent_portal_active_on_conn(conn, student_id, is_active)
}

pub fn bk_update_parent_portal_sharing_on_conn(
    conn: &Connection,
    student_id: i64,
    shared_parent_note: Option<&str>,
    share_parent_note: bool,
) -> Result<ParentPortalCard, String> {
    let clean_note = shared_parent_note
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let updated = conn
        .execute(
            "UPDATE parent_portal_access
             SET shared_parent_note = $1, share_parent_note = $2, updated_at = $3
             WHERE student_id = $4;",
            params![
                clean_note,
                if share_parent_note { 1i64 } else { 0i64 },
                now_utc_iso(),
                student_id
            ],
        )
        .map_err(|err| format!("Gagal memperbarui catatan berbagi portal wali: {err}"))?;
    if updated == 0 {
        return Err(format!(
            "Akses portal untuk siswa #{student_id} belum dibuat."
        ));
    }
    read_parent_portal_card_by_student(conn, student_id)
}

pub fn bk_update_parent_portal_sharing(
    db_state: &DbState,
    student_id: i64,
    shared_parent_note: Option<String>,
    share_parent_note: bool,
) -> Result<ParentPortalCard, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_update_parent_portal_sharing_on_conn(
        conn,
        student_id,
        shared_parent_note.as_deref(),
        share_parent_note,
    )
}

pub fn bk_list_parent_portal_cards_on_conn(
    conn: &Connection,
    class_name: Option<&str>,
    academic_year: Option<&str>,
    counselor_id: Option<&str>,
) -> Result<Vec<ParentPortalCard>, String> {
    let school = read_school_portal_profile(conn);
    let class_key_filter = class_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(normalize_class_key);
    let allowed_classes = counselor_assigned_class_keys(conn, counselor_id, academic_year)?;

    let mut stmt = conn
        .prepare(
            "SELECT s.id, COALESCE(p.student_uuid, s.sync_uuid, ''), COALESCE(s.nisn, ''),
                    s.full_name, s.class_name, NULLIF(trim(COALESCE(s.parent_phone, '')), ''),
                    p.portal_token, p.access_pin, COALESCE(p.token_version, 0),
                    COALESCE(p.is_active, 0), p.shared_parent_note, COALESCE(p.share_parent_note, 0)
             FROM students s
             LEFT JOIN parent_portal_access p ON p.student_id = s.id
             WHERE s.deleted_at IS NULL
               AND lower(trim(COALESCE(s.status, 'active'))) IN ('active', 'aktif', '')
             ORDER BY s.class_name ASC, s.full_name ASC;",
        )
        .map_err(|err| format!("Gagal menyiapkan daftar kartu portal wali: {err}"))?;
    let rows = stmt
        .query_map([], |r| {
            let token: Option<String> = r.get(6)?;
            let portal_url = token
                .as_ref()
                .map(|t| format!("https://sigurubk-portal.pages.dev/a/{t}"));
            Ok(ParentPortalCard {
                school_name: school.school_name.clone(),
                school_npsn: school.school_npsn.clone(),
                school_code: school.school_code.clone(),
                student_id: r.get(0)?,
                student_uuid: r.get(1)?,
                nisn: r.get(2)?,
                full_name: r.get(3)?,
                class_name: r.get(4)?,
                parent_phone: r.get(5)?,
                portal_token: token,
                access_pin: r.get(7)?,
                portal_url,
                token_version: r.get(8)?,
                is_active: r.get::<_, i64>(9)? != 0,
                shared_parent_note: r.get(10)?,
                share_parent_note: r.get::<_, i64>(11)? != 0,
            })
        })
        .map_err(|err| format!("Gagal membaca daftar kartu portal wali: {err}"))?;

    let now = now_utc_iso();
    let mut out = Vec::new();
    for r in rows {
        let mut card = r.map_err(|err| format!("Gagal memindai kartu portal wali: {err}"))?;
        let rkey = normalize_class_key(&card.class_name);
        if let Some(ref ck) = class_key_filter
            && &rkey != ck
        {
            continue;
        }
        if let Some(ref allowed) = allowed_classes
            && !allowed.contains(&rkey)
        {
            continue;
        }
        if card.student_uuid.trim().is_empty() {
            card.student_uuid = ensure_student_uuid_on_conn(conn, card.student_id, "", &now)?;
        }
        out.push(card);
    }
    Ok(out)
}

pub fn bk_list_parent_portal_cards(
    db_state: &DbState,
    class_name: Option<String>,
    academic_year: Option<String>,
    counselor_id: Option<String>,
) -> Result<Vec<ParentPortalCard>, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_list_parent_portal_cards_on_conn(
        conn,
        class_name.as_deref(),
        academic_year.as_deref(),
        counselor_id.as_deref(),
    )
}

pub fn bk_build_parent_portal_payload_preview_on_conn(
    conn: &Connection,
    student_id: i64,
) -> Result<JsonValue, String> {
    let school = read_school_portal_profile(conn);
    let (student_uuid, nisn, full_name, class_name, status): (
        String,
        String,
        String,
        String,
        String,
    ) = conn
        .query_row(
            "SELECT COALESCE(sync_uuid, ''), COALESCE(nisn, ''), full_name, class_name, COALESCE(status, 'active')
             FROM students
             WHERE id = $1 AND deleted_at IS NULL;",
            [student_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .map_err(|_| format!("Siswa #{student_id} tidak ditemukan."))?;
    if !is_student_active_status(&status) {
        return Err(format!(
            "Pratinjau portal wali tidak tersedia untuk siswa berstatus '{status}'."
        ));
    }

    let portal_meta: Option<(bool, i64, Option<String>, bool)> = conn
        .query_row(
            "SELECT is_active, token_version, shared_parent_note, share_parent_note
             FROM parent_portal_access
             WHERE student_id = $1;",
            [student_id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)? != 0,
                    r.get(1)?,
                    r.get(2)?,
                    r.get::<_, i64>(3)? != 0,
                ))
            },
        )
        .ok();
    let (is_active, token_version, shared_parent_note) = match portal_meta {
        Some((active, ver, note, share_flag)) => (
            active,
            ver,
            if share_flag {
                note.filter(|s| !s.trim().is_empty())
            } else {
                None
            },
        ),
        None => (false, 0, None),
    };

    // 2. Rekap absensi siswa (hanya attendance_logs deleted_at IS NULL)
    let mut hadir = 0i64;
    let mut terlambat = 0i64;
    let mut izin = 0i64;
    let mut sakit = 0i64;
    let mut alpa = 0i64;
    let mut attendance_logs = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT log_date, check_in_time, status, academic_year
                 FROM attendance_logs
                 WHERE student_id = $1 AND deleted_at IS NULL
                 ORDER BY log_date DESC;",
            )
            .map_err(|err| format!("Gagal membaca absensi portal wali: {err}"))?;
        let rows = stmt
            .query_map([student_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })
            .map_err(|err| err.to_string())?;
        for row in rows {
            let (log_date, check_in_time, st, ay) = row.map_err(|err| err.to_string())?;
            match st.as_str() {
                "hadir" => hadir += 1,
                "terlambat" => terlambat += 1,
                "izin" => izin += 1,
                "sakit" => sakit += 1,
                "alpa" => alpa += 1,
                _ => {}
            }
            attendance_logs.push(json!({
                "logDate": log_date,
                "checkInTime": check_in_time,
                "status": st,
                "academicYear": ay,
            }));
        }
    }

    // 3. Poin perilaku yang secara eksplisit diizinkan share_with_parent = 1
    let mut behavior_points = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, occurred_at, category, title, points, academic_year
                 FROM behavior_points
                 WHERE student_id = $1 AND deleted_at IS NULL AND share_with_parent = 1
                 ORDER BY occurred_at DESC;",
            )
            .map_err(|err| format!("Gagal membaca poin perilaku portal wali: {err}"))?;
        let rows = stmt
            .query_map([student_id], |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    "occurredAt": r.get::<_, String>(1)?,
                    "category": r.get::<_, String>(2)?,
                    "title": r.get::<_, String>(3)?,
                    "points": r.get::<_, i64>(4)?,
                    "academicYear": r.get::<_, String>(5)?,
                }))
            })
            .map_err(|err| err.to_string())?;
        for row in rows {
            behavior_points.push(row.map_err(|err| err.to_string())?);
        }
    }

    // 4. Daftar judul/tanggal surat resmi opt-in (tanpa catatan rahasia/verbatim, tanpa konferensi kasus/referral)
    let mut official_documents = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, doc_type, document_number, summary, event_date, event_time, location
                 FROM bk_case_documents
                 WHERE student_id = $1
                   AND deleted_at IS NULL
                   AND share_with_parent = 1
                   AND lower(trim(doc_type)) NOT IN ('case_conference', 'konferensi_kasus', 'referral')
                 ORDER BY event_date DESC, id DESC;",
            )
            .map_err(|err| format!("Gagal membaca dokumen resmi portal wali: {err}"))?;
        let rows = stmt
            .query_map([student_id], |r| {
                let doc_type: String = r.get(1)?;
                let raw_summary: String = r.get(3)?;
                let title = if raw_summary.trim().is_empty() {
                    case_doc_label(&doc_type).to_string()
                } else {
                    raw_summary
                };
                Ok(json!({
                    "id": r.get::<_, i64>(0)?,
                    "docType": doc_type,
                    "documentNumber": r.get::<_, String>(2)?,
                    "title": title,
                    "eventDate": r.get::<_, String>(4)?,
                    "eventTime": r.get::<_, String>(5)?,
                    "location": r.get::<_, String>(6)?,
                }))
            })
            .map_err(|err| err.to_string())?;
        for row in rows {
            official_documents.push(row.map_err(|err| err.to_string())?);
        }
    }

    Ok(json!({
        "school": {
            "schoolName": school.school_name,
            "schoolNpsn": school.school_npsn,
            "schoolCode": school.school_code,
            "schoolPhone": school.school_phone,
            "schoolAddress": school.school_address,
        },
        "student": {
            "studentUuid": student_uuid,
            "fullName": full_name,
            "nisn": nisn,
            "className": class_name,
        },
        "attendance": {
            "summary": {
                "hadir": hadir,
                "terlambat": terlambat,
                "izin": izin,
                "sakit": sakit,
                "alpa": alpa,
                "total": attendance_logs.len(),
            },
            "logs": attendance_logs,
        },
        "behaviorPoints": behavior_points,
        "officialDocuments": official_documents,
        "sharedParentNote": shared_parent_note,
        "portalMeta": {
            "isActive": is_active,
            "tokenVersion": token_version,
        },
    }))
}

pub fn bk_build_parent_portal_payload_preview(
    db_state: &DbState,
    student_id: i64,
) -> Result<JsonValue, String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    bk_build_parent_portal_payload_preview_on_conn(conn, student_id)
}

// --- Mode Data Demo Terisolasi (demo_sandbox.db) ---

pub fn seed_demo_sandbox_on_conn(conn: &Connection, reset_existing: bool) -> Result<(), String> {
    if reset_existing {
        for tbl in [
            "parent_portal_access",
            "paired_devices",
            "attendance_logs",
            "behavior_points",
            "sociometry_choices",
            "sociometry_sessions",
            "alumni_tracer",
            "spj_documents",
            "bk_case_documents",
            "bk_evaluations",
            "bk_journals",
            "rpl_documents",
            "counseling_records",
            "behavior_logs",
            "home_visits",
            "student_inbox",
            "akpd_responses",
            "bk_class_assignments",
            "bk_counselors",
            "students",
        ] {
            conn.execute(&format!("DELETE FROM {tbl};"), [])
                .map_err(|err| format!("Gagal mengosongkan tabel demo {tbl}: {err}"))?;
        }
    } else {
        let existing_students: i64 = conn
            .query_row("SELECT COUNT(*) FROM students;", [], |r| r.get(0))
            .unwrap_or(0);
        if existing_students > 0 {
            return Ok(());
        }
    }

    conn.execute(
        "INSERT INTO school_settings (
            id, department_name, school_name, npsn, education_level, address, phone_email,
            institution_header_line1, institution_header_line2, school_phone, school_email,
            school_website, principal_name, principal_nip, coordinator_name,
            counselor_name, counselor_nip, pin_hash, auto_lock_minutes, active_academic_year
         ) VALUES (
            1, 'DINAS PENDIDIKAN', 'SMA Negeri 1 Harapan Bangsa (Demo)', '20534567', 'SMA',
            'Jl. Pendidikan Nusantara No. 12, Surabaya', '(031) 555-0192 • bk@sman1harapan.sch.id',
            'PEMERINTAH PROVINSI JAWA TIMUR', 'DINAS PENDIDIKAN', '(031) 555-0192',
            'bk@sman1harapan.sch.id', 'https://sman1harapan.sch.id',
            'Drs. H. Ahmad Fauzi, M.Pd', '196804121994031005', 'Dra. Siti Aminah, M.Pd',
            'Dra. Siti Aminah, M.Pd', '197805142005012004', '', 0, '2026/2027'
         )
         ON CONFLICT(id) DO UPDATE SET
            department_name = excluded.department_name,
            school_name = excluded.school_name,
            npsn = excluded.npsn,
            education_level = excluded.education_level,
            address = excluded.address,
            phone_email = excluded.phone_email,
            institution_header_line1 = excluded.institution_header_line1,
            institution_header_line2 = excluded.institution_header_line2,
            school_phone = excluded.school_phone,
            school_email = excluded.school_email,
            school_website = excluded.school_website,
            principal_name = excluded.principal_name,
            principal_nip = excluded.principal_nip,
            coordinator_name = excluded.coordinator_name,
            counselor_name = excluded.counselor_name,
            counselor_nip = excluded.counselor_nip,
            active_academic_year = excluded.active_academic_year;",
        [],
    )
    .map_err(|err| format!("Gagal menyetel profil sekolah demo: {err}"))?;

    // 2 Guru BK + pembagian 3 rombel aktif
    conn.execute(
        "INSERT INTO bk_counselors (id, name, nip, role, phone, is_active)
         VALUES
            ('demo-cns-1', 'Dra. Siti Aminah, M.Pd', '197805142005012004', 'koordinator', '081234560001', 1),
            ('demo-cns-2', 'Bagus Pratama, S.Pd', '199103152019031008', 'guru_bk', '081234560002', 1);",
        [],
    )
    .map_err(|err| format!("Gagal mengisi tim Guru BK demo: {err}"))?;

    for (id, cid, cls) in [
        ("demo-asg-1", "demo-cns-1", "X-A"),
        ("demo-asg-2", "demo-cns-1", "XI-IPA-1"),
        ("demo-asg-3", "demo-cns-2", "XII-IPS-1"),
    ] {
        conn.execute(
            "INSERT INTO bk_class_assignments (id, counselor_id, academic_year, class_name)
             VALUES ($1, $2, '2026/2027', $3);",
            params![id, cid, cls],
        )
        .map_err(|err| format!("Gagal memetakan rombel demo: {err}"))?;
    }

    // 10 siswa aktif (3 rombel) + 4 alumni
    let demo_active = [
        ("00910001", "Alya Putri Rahmawati", "P", "X-A", "X", "2026", 0),
        ("00910002", "Bima Sakti Nugroho", "L", "X-A", "X", "2026", 0),
        ("00910003", "Citra Kirana Dewi", "P", "X-A", "X", "2026", 0),
        ("00910004", "Dimas Aditya Pratama", "L", "X-A", "X", "2026", 1),
        ("00910005", "Eka Lestari Wulandari", "P", "X-A", "X", "2026", 0),
        ("00910006", "Fajar Ramadhan", "L", "XI-IPA-1", "XI", "2025", 0),
        ("00910007", "Gita Permata Sari", "P", "XI-IPA-1", "XI", "2025", 1),
        ("00910008", "Hendra Wijaya", "L", "XI-IPA-1", "XI", "2025", 0),
        ("00910009", "Indah Kusuma Wardani", "P", "XII-IPS-1", "XII", "2024", 0),
        ("00910010", "Joko Santoso", "L", "XII-IPS-1", "XII", "2024", 0),
    ];
    let mut xa_ids: Vec<i64> = Vec::new();
    for (nisn, full_name, gender, cls, grade, cohort, risk) in demo_active {
        conn.execute(
            "INSERT INTO students (nisn, full_name, gender, class_name, grade_level, cohort_year, risk_flag, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'active');",
            params![nisn, full_name, gender, cls, grade, cohort, risk],
        )
        .map_err(|err| format!("Gagal menambah siswa aktif demo: {err}"))?;
        let sid = conn.last_insert_rowid();
        if cls == "X-A" {
            xa_ids.push(sid);
        }
    }

    let demo_alumni = [
        ("00710001", "Kartika Sari", "P", "XII-IPA-1", "2025", "kuliah", "Institut Teknologi Sepuluh Nopember", "Teknik Informatika", "Surabaya", "sesuai"),
        ("00710002", "Lukman Hakim", "L", "XII-IPS-1", "2025", "bekerja", "PT Telekomunikasi Indonesia", "Staff Operasional", "Sidoarjo", "sesuai"),
        ("00710003", "Maya Anggraini", "P", "XII-IPS-1", "2025", "wirausaha", "Kopi Nusantara Studio", "Pemilik Usaha Kuliner", "Malang", "cukup"),
        ("00710004", "Naufal Rizky", "L", "XII-IPA-2", "2025", "kursus", "Balai Latihan Kerja Surabaya", "Desain Grafis & UI", "Surabaya", "sesuai"),
    ];
    for (nisn, name, gender, cls, grad_yr, st, inst, major, city, rel) in demo_alumni {
        conn.execute(
            "INSERT INTO students (nisn, full_name, gender, class_name, grade_level, cohort_year, graduation_year, status)
             VALUES ($1, $2, $3, $4, 'XII', '2022', $5, 'alumni');",
            params![nisn, name, gender, cls, grad_yr],
        )
        .map_err(|err| format!("Gagal menambah alumni demo: {err}"))?;
        let sid = conn.last_insert_rowid().to_string();
        save_alumni_tracer_on_conn(
            conn,
            SaveAlumniTracerInput {
                student_id: sid,
                status: st.to_string(),
                institution_name: inst.to_string(),
                major_or_role: major.to_string(),
                city: city.to_string(),
                relevance: rel.to_string(),
                notes: "Data simulasi tracer study lulusan.".to_string(),
            },
        )?;
    }

    // 1 Sesi Sosiometri Kelas X-A dengan Star (xa_ids[0]), Mutual Pair (0 <-> 1), & Isolate (xa_ids[4])
    let soc_id = create_sociometry_session_v2_on_conn(
        conn,
        CreateSociometrySessionV2Input {
            academic_year: "2026/2027".to_string(),
            class_name: "X-A".to_string(),
            title: "Pemetaan Kelompok Belajar Kelas X-A".to_string(),
            criterion: "Siapa teman sekelas yang paling nyaman diajak belajar kelompok?".to_string(),
            max_choices: 3,
            session_date: "2026-09-05".to_string(),
            counselor_id: Some("demo-cns-1".to_string()),
            weighting_mode: Some("rank".to_string()),
            negative_enabled: false,
            negative_criteria: String::new(),
            max_negative: Some(1),
        },
    )?;
    if xa_ids.len() >= 5 {
        save_sociometry_choices_v2_on_conn(
            conn,
            SaveSociometryChoicesV2Input {
                session_id: soc_id,
                entries: vec![
                    SociometryChoiceInput {
                        chooser_student_id: xa_ids[0],
                        positive_chosen_ids: vec![xa_ids[1], xa_ids[2]],
                        negative_chosen_ids: vec![],
                        positive_reason: "Kompak dan aktif berdiskusi".to_string(),
                        negative_reason: String::new(),
                    },
                    SociometryChoiceInput {
                        chooser_student_id: xa_ids[1],
                        positive_chosen_ids: vec![xa_ids[0], xa_ids[2]],
                        negative_chosen_ids: vec![],
                        positive_reason: "Membantu memahami materi".to_string(),
                        negative_reason: String::new(),
                    },
                    SociometryChoiceInput {
                        chooser_student_id: xa_ids[2],
                        positive_chosen_ids: vec![xa_ids[0], xa_ids[3]],
                        negative_chosen_ids: vec![],
                        positive_reason: "Ramah".to_string(),
                        negative_reason: String::new(),
                    },
                    SociometryChoiceInput {
                        chooser_student_id: xa_ids[3],
                        positive_chosen_ids: vec![xa_ids[0], xa_ids[1]],
                        negative_chosen_ids: vec![],
                        positive_reason: "Sabar menjelaskan".to_string(),
                        negative_reason: String::new(),
                    },
                ],
            },
        )?;
    }

    // 3 RPL Deep Learning + Jurnal BK + Konseling + Dokumen Kasus + SPJ
    for (cls, comp, dom, topic, status, cid) in [
        ("X-A", "Layanan Dasar", "Belajar", "Strategi Manajemen Waktu & Gaya Belajar", "terlaksana", "demo-cns-1"),
        ("XI-IPA-1", "Peminatan & Perencanaan Individual", "Karier", "Eksplorasi Jurusan Kuliah & Prospek Karier", "terjadwal", "demo-cns-1"),
        ("XII-IPS-1", "Layanan Dasar", "Sosial", "Komunikasi Asertif & Anti-Perundungan", "draft", "demo-cns-2"),
    ] {
        conn.execute(
            "INSERT INTO rpl_documents (
                academic_year, semester, target_class, service_component, komponen_pop,
                service_domain, topic, skkpd_goal, method, media, status,
                tanggal_rencana, tanggal_realisasi, counselor_id
             ) VALUES ('2026/2027', 'Ganjil', $1, $2, $2, $3, $4, 'Pengembangan Diri', 'Diskusi Kelompok', 'Slide & LKPD', $5, '2026-09-12', CASE WHEN $5 = 'terlaksana' THEN '2026-09-12' ELSE NULL END, $6);",
            params![cls, comp, dom, topic, status, cid],
        )
        .map_err(|err| format!("Gagal mengisi RPL demo: {err}"))?;
    }

    conn.execute(
        "INSERT INTO bk_journals (
            tanggal, waktu_jp, bidang_layanan, komponen_layanan, jenis_kegiatan,
            sasaran, jumlah_peserta, jumlah_laki, jumlah_perempuan,
            uraian_kegiatan, hasil_tindak_lanjut, source_type, counselor_id
         ) VALUES
            ('2026-09-12', '2 JP x @ 45 Menit', 'Belajar', 'Layanan Dasar', 'Bimbingan Klasikal: Strategi Manajemen Waktu', 'X-A', 5, 2, 3, 'Diskusi pengisian jadwal belajar harian.', 'Siswa menyusun target belajar mingguan.', 'manual', 'demo-cns-1'),
            ('2026-09-18', '1 JP (45 Menit)', 'Karier', 'Perencanaan Individual', 'Konsultasi Peminatan Studi Lanjut', 'XII-IPS-1', 2, 1, 1, 'Pemetaan minat kampus dan jalur SNBP.', 'Terpetakan 2 pilihan prodi utama.', 'manual', 'demo-cns-2');",
        [],
    )
    .map_err(|err| format!("Gagal mengisi jurnal demo: {err}"))?;

    if let Some(&st_risk) = xa_ids.get(3) {
        conn.execute(
            "INSERT INTO counseling_records (
                student_id, session_date, session_number, service_type,
                referral_source, symptoms, diagnosis, counseling_approach,
                summary, follow_up_plan, next_session_date, counselor_id
             ) VALUES (
                $1, '2026-09-14', 1, 'Individu', 'Wali Kelas',
                'Kesulitan fokus saat jam pelajaran pertama', 'Kelelahan jadwal aktivitas malam',
                'Solution-Focused Brief Counseling (SFBC)',
                'Konseli menyepakati penjadwalan ulang waktu tidur dan istirahat.',
                'Evaluasi rutin setelah 2 pekan.', '2026-09-28', 'demo-cns-1'
             );",
            [st_risk],
        )
        .map_err(|err| format!("Gagal mengisi konseling demo: {err}"))?;

        save_bk_case_document_on_conn(
            conn,
            SaveBkCaseDocumentInput {
                id: None,
                doc_type: "home_visit".to_string(),
                document_number: None,
                student_id: Some(st_risk),
                event_date: "2026-09-16".to_string(),
                event_time: "10.00 WIB".to_string(),
                location: "Surabaya".to_string(),
                payload_json: r#"{"studentName":"Dimas Aditya Pratama","studentClass":"X-A","purpose":"Koordinasi pendampingan kedisiplinan belajar bersama orang tua","agreementPlan":"Pendampingan jam belajar malam di rumah"}"#.to_string(),
                summary: "Home Visit X-A".to_string(),
                counselor_id: Some("demo-cns-1".to_string()),
                sync_to_journal: true,
                share_with_parent: None,
            },
        )?;
    }

    conn.execute(
        "INSERT INTO student_inbox (student_name, class_name, category, message, urgency, status)
         VALUES ('Eka Lestari Wulandari', 'X-A', 'Sosial', 'Ingin berkonsultasi mengenai adaptasi kelompok belajar di kelas baru.', 'Sedang', 'Baru');",
        [],
    )
    .map_err(|err| format!("Gagal mengisi kotak masalah demo: {err}"))?;

    save_spj_document_on_conn(
        conn,
        SaveSpjDocumentInput {
            id: None,
            doc_type: "kuitansi".to_string(),
            doc_number: "001/KWT-BOS/2026".to_string(),
            doc_date: "2026-09-20".to_string(),
            school_name: "SMA Negeri 1 Harapan Bangsa (Demo)".to_string(),
            treasurer_name: "Rina Kusumawati, S.E".to_string(),
            treasurer_nip: "198407122010012011".to_string(),
            principal_name: "Drs. H. Ahmad Fauzi, M.Pd".to_string(),
            principal_nip: "196804121994031005".to_string(),
            package_description: "Lisensi & Dukungan SI Guru BK Pro Sync Sekolah — 1 Tahun".to_string(),
            amount_idr: 1_500_000,
            amount_words: String::new(),
            vendor_name: "Tim Pengembang SI Guru BK".to_string(),
            notes: "Contoh kuitansi SPJ BOS/RKAS pada Mode Demo.".to_string(),
        },
    )?;

    // Isi sync_uuid siswa demo agar absensi & poin demo konsisten.
    let demo_students: Vec<(i64, String, String)> = {
        let mut stmt = conn
            .prepare(
                "SELECT id, full_name, COALESCE(sync_uuid, '')
                 FROM students
                 WHERE deleted_at IS NULL AND lower(trim(status)) IN ('active', 'aktif')
                 ORDER BY id ASC;",
            )
            .map_err(|err| err.to_string())?;
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|err| err.to_string())?
            .filter_map(Result::ok)
            .collect()
    };
    for (sid, _, suuid) in &demo_students {
        if suuid.trim().is_empty() {
            let uuid = generate_uuid_v4()?;
            conn.execute(
                "UPDATE students SET sync_uuid = $1, updated_at = $2 WHERE id = $3;",
                params![uuid, now_utc_iso(), sid],
            )
            .map_err(|err| err.to_string())?;
        }
    }

    let today = today_ymd_utc();
    let d_minus_1: String = conn
        .query_row("SELECT date($1, '-1 days');", [&today], |r| r.get(0))
        .unwrap_or_else(|_| today.clone());
    let d_minus_2: String = conn
        .query_row("SELECT date($1, '-2 days');", [&today], |r| r.get(0))
        .unwrap_or_else(|_| today.clone());
    let d_minus_3: String = conn
        .query_row("SELECT date($1, '-3 days');", [&today], |r| r.get(0))
        .unwrap_or_else(|_| today.clone());

    if let Some((sid_ew1, _, _)) = demo_students.iter().find(|(_, n, _)| n.contains("Dimas")) {
        let _ = bk_record_attendance_on_conn(
            conn,
            vec![
                AttendanceEntryInput {
                    student_id: Some(*sid_ew1),
                    student_uuid: None,
                    academic_year: Some("2026/2027".to_string()),
                    log_date: d_minus_3.clone(),
                    check_in_time: Some("07:25:00".to_string()),
                    status: "terlambat".to_string(),
                    recorded_by_counselor_id: Some("demo-cns-1".to_string()),
                    recorded_by_device: Some("desktop".to_string()),
                    notes: Some("Terlambat masuk jam pertama (Demo)".to_string()),
                },
                AttendanceEntryInput {
                    student_id: Some(*sid_ew1),
                    student_uuid: None,
                    academic_year: Some("2026/2027".to_string()),
                    log_date: d_minus_2.clone(),
                    check_in_time: Some("07:32:00".to_string()),
                    status: "terlambat".to_string(),
                    recorded_by_counselor_id: Some("demo-cns-1".to_string()),
                    recorded_by_device: Some("desktop".to_string()),
                    notes: Some("Terlambat apel pagi (Demo)".to_string()),
                },
                AttendanceEntryInput {
                    student_id: Some(*sid_ew1),
                    student_uuid: None,
                    academic_year: Some("2026/2027".to_string()),
                    log_date: d_minus_1.clone(),
                    check_in_time: None,
                    status: "alpa".to_string(),
                    recorded_by_counselor_id: Some("demo-cns-1".to_string()),
                    recorded_by_device: Some("desktop".to_string()),
                    notes: Some("Tanpa keterangan (Demo)".to_string()),
                },
            ],
        )?;
        let _ = bk_add_behavior_point_on_conn(
            conn,
            AddBehaviorPointInput {
                student_id: Some(*sid_ew1),
                student_uuid: None,
                academic_year: Some("2026/2027".to_string()),
                occurred_at: Some(format!("{d_minus_2} 08:00")),
                category: "pelanggaran".to_string(),
                title: "Terlambat berulang & tidak membawa tugas".to_string(),
                points: 20,
                notes: Some("Perlu tindak lanjut pembinaan disiplin".to_string()),
                recorded_by_counselor_id: Some("demo-cns-1".to_string()),
                recorded_by_device: Some("desktop".to_string()),
                share_with_parent: Some(true),
            },
        )?;
        let _ = bk_add_behavior_point_on_conn(
            conn,
            AddBehaviorPointInput {
                student_id: Some(*sid_ew1),
                student_uuid: None,
                academic_year: Some("2026/2027".to_string()),
                occurred_at: Some(format!("{d_minus_1} 09:30")),
                category: "pelanggaran".to_string(),
                title: "Alpa tanpa keterangan wali".to_string(),
                points: 15,
                notes: Some("Memicu ambang Early Warning poin".to_string()),
                recorded_by_counselor_id: Some("demo-cns-1".to_string()),
                recorded_by_device: Some("desktop".to_string()),
                share_with_parent: Some(true),
            },
        )?;
    }

    if let Some((sid_ew2, _, _)) = demo_students.iter().find(|(_, n, _)| !n.contains("Dimas")) {
        let _ = bk_record_attendance_on_conn(
            conn,
            vec![AttendanceEntryInput {
                student_id: Some(*sid_ew2),
                student_uuid: None,
                academic_year: Some("2026/2027".to_string()),
                log_date: today.clone(),
                check_in_time: Some("06:50:00".to_string()),
                status: "hadir".to_string(),
                recorded_by_counselor_id: Some("demo-cns-1".to_string()),
                recorded_by_device: Some("desktop".to_string()),
                notes: Some("Scan QR tepat waktu (Demo)".to_string()),
            }],
        )?;
        let _ = bk_add_behavior_point_on_conn(
            conn,
            AddBehaviorPointInput {
                student_id: Some(*sid_ew2),
                student_uuid: None,
                academic_year: Some("2026/2027".to_string()),
                occurred_at: Some(format!("{today} 10:00")),
                category: "prestasi".to_string(),
                title: "Juara Lomba Karya Ilmiah Remaja Tingkat Kota".to_string(),
                points: 25,
                notes: Some("Apresiasi prestasi akademik siswa".to_string()),
                recorded_by_counselor_id: Some("demo-cns-1".to_string()),
                recorded_by_device: Some("desktop".to_string()),
                share_with_parent: Some(true),
            },
        )?;
    }
    if let Some((sid_ew3, _, _)) = demo_students.get(2) {
        let _ = bk_add_behavior_point_on_conn(
            conn,
            AddBehaviorPointInput {
                student_id: Some(*sid_ew3),
                student_uuid: None,
                academic_year: Some("2026/2027".to_string()),
                occurred_at: Some(format!("{d_minus_1} 11:00")),
                category: "pelanggaran".to_string(),
                title: "Pelanggaran tata tertib seragam berulang".to_string(),
                points: 30,
                notes: Some("Sampel Early Warning kedua pada Mode Demo".to_string()),
                recorded_by_counselor_id: Some("demo-cns-1".to_string()),
                recorded_by_device: Some("desktop".to_string()),
                share_with_parent: Some(true),
            },
        )?;
    }

    // 2 sampel paired_devices (1 Guru BK, 1 Guru Piket) + 3 sampel parent_portal_access
    let demo_now = now_utc_iso();
    for (dev_name, dev_type, dev_role, dev_cid, secret_seed) in [
        (
            "Tablet BK — Dra. Siti Aminah",
            "mobile",
            "counselor",
            Some("demo-cns-1"),
            "demo-secret-bk-1",
        ),
        (
            "HP Guru Piket Gerbang",
            "mobile",
            "piket",
            None,
            "demo-secret-piket-1",
        ),
    ] {
        let dev_id = generate_uuid_v4()?;
        let secret_hash = sha256_hex_str(secret_seed);
        conn.execute(
            "INSERT INTO paired_devices (
                device_id, device_name, device_type, role, counselor_id,
                device_secret_hash, is_revoked, last_sync_at, created_at, updated_at
             ) VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $7, $7);",
            params![dev_id, dev_name, dev_type, dev_role, dev_cid, secret_hash, demo_now],
        )
        .map_err(|err| format!("Gagal mengisi sampel perangkat LAN demo: {err}"))?;
    }

    let portal_sample_ids: Vec<i64> = demo_students.iter().take(3).map(|(sid, _, _)| *sid).collect();
    if !portal_sample_ids.is_empty() {
        bk_generate_parent_portal_access_batch_on_conn(
            conn,
            GenerateParentPortalBatchInput {
                class_name: None,
                student_ids: Some(portal_sample_ids),
                counselor_id: None,
                academic_year: None,
            },
        )?;
    }
    if let Some((sid_dimas, _, _)) = demo_students.iter().find(|(_, n, _)| n.contains("Dimas")) {
        let _ = bk_update_parent_portal_sharing_on_conn(
            conn,
            *sid_dimas,
            Some("Ananda menunjukkan perkembangan positif saat sesi konseling adaptasi jadwal belajar."),
            true,
        );
        let _ = conn.execute(
            "UPDATE bk_case_documents SET share_with_parent = 1 WHERE student_id = $1 AND doc_type = 'home_visit';",
            [*sid_dimas],
        );
    }

    Ok(())
}

pub fn enter_demo_mode(
    app_dir: &Path,
    db_state: &DbState,
    lan_state: &LanServerState,
) -> Result<(), String> {
    lan_state.stop_sync();
    let conn = open_demo_sandbox_conn(app_dir)?;
    seed_demo_sandbox_on_conn(&conn, false)?;
    let mut guard = db_state.lock_conn()?;
    lock_slot(&mut guard);
    *guard = Some(conn);
    db_state.set_demo_mode(true);
    Ok(())
}

pub fn reset_demo_mode(db_state: &DbState) -> Result<(), String> {
    if !db_state.is_demo_mode() {
        return Err("Reset data demo hanya dapat dilakukan saat Mode Demo aktif.".to_string());
    }
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database Mode Demo belum terbuka.".to_string())?;
    seed_demo_sandbox_on_conn(conn, true)
}

pub fn exit_demo_mode(db_state: &DbState, lan_state: &LanServerState) -> Result<(), String> {
    lan_state.stop_sync();
    let mut guard = db_state.lock_conn()?;
    lock_slot(&mut guard);
    db_state.set_demo_mode(false);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{DbPaths, lock_slot, setup_pin_with_paths, unlock_with_paths};
    use std::path::PathBuf;

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let unique = format!(
                "sigurubk_admin_test_{label}_{}_{}",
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
    fn rejects_all_admin_commands_when_db_locked() {
        let locked = DbState::new();
        assert!(
            mark_rpl_realized_and_sync_journal(
                &locked,
                MarkRplRealizedInput {
                    rpl_id: 1,
                    tanggal_realisasi: None,
                    waktu_jp: None,
                    jumlah_peserta: None,
                    jumlah_laki: None,
                    jumlah_perempuan: None,
                    hasil_tindak_lanjut: None,
                }
            )
            .unwrap_err()
            .contains("terkunci")
        );
        assert!(
            sync_counseling_to_journal(&locked, 1)
                .unwrap_err()
                .contains("terkunci")
        );
        assert!(
            get_service_activity_report(&locked, "Bulanan", Some("2026-12"), None, None)
                .unwrap_err()
                .contains("terkunci")
        );
        assert!(
            save_bk_evaluation(
                &locked,
                SaveBkEvaluationInput {
                    id: None,
                    rpl_id: None,
                    judul_program: "Uji".to_string(),
                    periode: "2026-12".to_string(),
                    tanggal_evaluasi: "2026-12-07".to_string(),
                    bidang_layanan: "Pribadi".to_string(),
                    komponen_layanan: "Layanan Dasar".to_string(),
                    sasaran: "XII".to_string(),
                    proses_sintaks_json: "{}".to_string(),
                    proses_kesesuaian_waktu: 4,
                    proses_kesesuaian_media: 4,
                    proses_antusiasme_siswa: 4,
                    proses_catatan: String::new(),
                    hasil_understanding_pct: 80.0,
                    hasil_comfortable_pct: 85.0,
                    hasil_action_pct: 90.0,
                    hasil_catatan: String::new(),
                    analisis_hasil: String::new(),
                    rekomendasi_tindak_lanjut: String::new(),
                }
            )
            .unwrap_err()
            .contains("terkunci")
        );
    }

    #[test]
    fn migrates_legacy_rpl_to_deep_learning_schema_without_losing_data() {
        let dir = TempDirGuard::new("rpl_dl_mig");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot = None;
        setup_pin_with_paths(&mut slot, &paths, "246810".to_string()).unwrap();

        {
            let conn = slot.as_ref().unwrap();
            conn.execute(
                "INSERT INTO school_settings (id, school_name, pin_hash) VALUES (1, 'SMK Negeri 1 Talaga', 'encrypted:argon2id')
                 ON CONFLICT(id) DO UPDATE SET school_name = excluded.school_name;",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO rpl_documents (
                    academic_year, semester, target_class, service_component, komponen_pop,
                    service_domain, topic, skkpd_goal, purpose, method, media, steps_json, evaluation_json, status
                 ) VALUES (
                    '2025/2026', 'Ganjil', 'XII', 'Layanan Dasar', 'Layanan Dasar',
                    'Pribadi', 'Self Leadership', 'Kematangan Emosi', 'Mengembangkan kemandirian',
                    'Symbolic Modelling', 'Animal Symbolic Model',
                    '{\"durasi\":\"2 JP x @ 45 Menit\",\"apersepsi\":\"Salam dan ice breaking\",\"inti\":\"Analisis situasi\",\"penutup\":\"Refleksi dan doa\"}',
                    '{\"proses\":\"Observasi keaktifan\",\"hasil\":\"Angket G-form\",\"status\":\"Terlaksana\",\"revisionNote\":\"Lanjut konseling\"}',
                    'terlaksana'
                 );",
                [],
            )
            .unwrap();
            conn.execute_batch("PRAGMA user_version = 7;").unwrap();
        }
        lock_slot(&mut slot);
        unlock_with_paths(&mut slot, &paths, "246810".to_string()).unwrap();

        let conn = slot.as_ref().unwrap();
        let row: (String, String, String, String, String, String, String, String, String) = conn
            .query_row(
                "SELECT satuan_pendidikan, kelas_semester, status_pelaksanaan, capaian_layanan,
                        tujuan_umum, kegiatan_awal, inti_memahami, asesmen_proses, catatan_tindak_lanjut
                 FROM rpl_documents WHERE topic = 'Self Leadership';",
                [],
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
                        r.get(8)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(row.0, "SMK Negeri 1 Talaga");
        assert_eq!(row.1, "XII / Ganjil");
        assert_eq!(row.2, "Terlaksana");
        assert_eq!(row.3, "Kematangan Emosi");
        assert_eq!(row.4, "Mengembangkan kemandirian");
        assert_eq!(row.5, "Salam dan ice breaking");
        assert_eq!(row.6, "Analisis situasi");
        assert_eq!(row.7, "Observasi keaktifan");
        assert_eq!(row.8, "Lanjut konseling");
    }

    #[test]
    fn auto_sync_rpl_realized_to_journal_prevents_duplicates() {
        let (_dir, state) = setup_unlocked("rpl_journal_dedup");
        let rpl_id = {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO students (nisn, full_name, gender, class_name, status) VALUES
                 ('001', 'Andi', 'L', 'XII-A', 'Aktif'),
                 ('002', 'Budi', 'L', 'XII-A', 'Aktif'),
                 ('003', 'Citra', 'P', 'XII-A', 'Aktif');",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO rpl_documents (
                    academic_year, semester, target_class, service_component, komponen_pop,
                    service_domain, topic, skkpd_goal, method, media, jenis_layanan, alokasi_waktu
                 ) VALUES (
                    '2026/2027', 'Ganjil', 'XII-A', 'Layanan Dasar', 'Layanan Dasar',
                    'Pribadi', 'Self Leadership', 'Kematangan Emosi', 'Symbolic Modelling', 'PPT',
                    'Bimbingan Klasikal', '2 JP x @ 45 Menit'
                 );",
                [],
            )
            .unwrap();
            conn.last_insert_rowid()
        };

        let first = mark_rpl_realized_and_sync_journal(
            &state,
            MarkRplRealizedInput {
                rpl_id,
                tanggal_realisasi: Some("2026-12-07".to_string()),
                waktu_jp: None,
                jumlah_peserta: None,
                jumlah_laki: None,
                jumlah_perempuan: None,
                hasil_tindak_lanjut: Some("Siswa antusias".to_string()),
            },
        )
        .unwrap();
        assert_eq!(first.source_type, "rpl");
        assert_eq!(first.source_id, Some(rpl_id));
        assert_eq!(first.jumlah_laki, 2);
        assert_eq!(first.jumlah_perempuan, 1);
        assert_eq!(first.jumlah_peserta, 3);

        // Panggil ulang untuk RPL yang sama -> harus memperbarui baris yang sama, bukan duplikasi
        let second = mark_rpl_realized_and_sync_journal(
            &state,
            MarkRplRealizedInput {
                rpl_id,
                tanggal_realisasi: Some("2026-12-08".to_string()),
                waktu_jp: None,
                jumlah_peserta: None,
                jumlah_laki: None,
                jumlah_perempuan: None,
                hasil_tindak_lanjut: Some("Diperbarui".to_string()),
            },
        )
        .unwrap();
        assert_eq!(second.id, first.id);
        assert_eq!(second.tanggal, "2026-12-08");
        assert_eq!(second.hasil_tindak_lanjut, "Diperbarui");

        let guard = state.lock_conn().unwrap();
        let count: i64 = guard
            .as_ref()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM bk_journals WHERE source_type = 'rpl' AND source_id = $1;",
                [rpl_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn aggregates_service_activity_report_and_saves_evaluation() {
        let (_dir, state) = setup_unlocked("report_eval");
        let rpl_id = {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO students (nisn, full_name, gender, class_name, status) VALUES
                 ('101', 'Rina', 'P', 'X-A', 'Aktif'),
                 ('102', 'Doni', 'L', 'X-A', 'Aktif');",
                [],
            )
            .unwrap();
            let sid = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO rpl_documents (
                    academic_year, semester, target_class, service_component, komponen_pop,
                    service_domain, topic, skkpd_goal, method, media, status, tanggal_rencana
                 ) VALUES
                 ('2026/2027', 'Ganjil', 'X-A', 'Layanan Dasar', 'Layanan Dasar', 'Belajar', 'Fokus Belajar', 'Intelektual', 'Diskusi', 'PPT', 'draft', '2026-12-05'),
                 ('2026/2027', 'Ganjil', 'X-A', 'Layanan Dasar', 'Layanan Dasar', 'Karier', 'Kenali Jurusan', 'Karier', 'Diskusi', 'PPT', 'draft', '2026-12-10');",
                [],
            )
            .unwrap();
            let r_id = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO counseling_records (student_id, session_date, service_type, summary)
                 VALUES ($1, '2026-12-06', 'Individu', 'Konsultasi rencana belajar ujian');",
                [sid],
            )
            .unwrap();
            let c_id = conn.last_insert_rowid();
            sync_counseling_to_journal_on_conn(conn, c_id).unwrap();
            r_id
        };

        mark_rpl_realized_and_sync_journal(
            &state,
            MarkRplRealizedInput {
                rpl_id,
                tanggal_realisasi: Some("2026-12-10".to_string()),
                waktu_jp: None,
                jumlah_peserta: None,
                jumlah_laki: None,
                jumlah_perempuan: None,
                hasil_tindak_lanjut: None,
            },
        )
        .unwrap();

        let report = get_service_activity_report(&state, "Bulanan", Some("2026-12"), None, None).unwrap();
        assert_eq!(report.total_target, 2);
        assert_eq!(report.total_realisasi, 2); // 1 RPL + 1 counseling
        assert_eq!(report.total_siswa_laki, 2); // Doni (1) + Doni in X-A RPL (1)
        assert_eq!(report.total_siswa_perempuan, 1); // Rina in X-A RPL
        assert_eq!(report.total_siswa, 3);

        let eval = save_bk_evaluation(
            &state,
            SaveBkEvaluationInput {
                id: None,
                rpl_id: Some(rpl_id),
                judul_program: "Evaluasi Kenali Jurusan".to_string(),
                periode: "2026-12".to_string(),
                tanggal_evaluasi: "2026-12-10".to_string(),
                bidang_layanan: "Karier".to_string(),
                komponen_layanan: "Layanan Dasar".to_string(),
                sasaran: "X-A".to_string(),
                proses_sintaks_json: "{\"kegiatan_awal\":true,\"inti_memahami\":true,\"inti_mengaplikasi\":true,\"inti_merefleksi\":true,\"kegiatan_penutup\":true}".to_string(),
                proses_kesesuaian_waktu: 4,
                proses_kesesuaian_media: 4,
                proses_antusiasme_siswa: 4,
                proses_catatan: "Lancar".to_string(),
                hasil_understanding_pct: 90.0,
                hasil_comfortable_pct: 85.0,
                hasil_action_pct: 80.0,
                hasil_catatan: "Siswa paham".to_string(),
                analisis_hasil: "Mayoritas tuntas".to_string(),
                rekomendasi_tindak_lanjut: "Lanjutkan pendampingan jurusan".to_string(),
            },
        )
        .unwrap();
        assert_eq!(eval.rpl_id, Some(rpl_id));
        assert_eq!(eval.proses_persentase, 100.0);
        assert_eq!(eval.hasil_ketuntasan_pct, 85.0);
        assert_eq!(eval.hasil_kategori, "Sangat Baik");
    }

    #[test]
    fn migrates_students_v9_status_graduation_year_and_academic_year() {
        let dir = TempDirGuard::new("stu_v9_mig");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot = None;
        setup_pin_with_paths(&mut slot, &paths, "246810".to_string()).unwrap();

        {
            let conn = slot.as_ref().unwrap();
            conn.execute(
                "INSERT INTO school_settings (id, school_name, active_academic_year, pin_hash)
                 VALUES (1, 'SMA Harapan', '', 'encrypted:argon2id')
                 ON CONFLICT(id) DO UPDATE SET active_academic_year = '';",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO students (nisn, full_name, gender, class_name, grade_level, cohort_year, status, graduation_year)
                 VALUES
                 ('1001', 'Alya Aktif', 'P', 'X-A', 'X', '2026', 'Aktif', NULL),
                 ('1002', 'Bima Lulus', 'L', 'XII-A', 'XII', '2025', 'Lulus', NULL);",
                [],
            )
            .unwrap();
            conn.execute_batch("PRAGMA user_version = 8;").unwrap();
        }
        lock_slot(&mut slot);
        unlock_with_paths(&mut slot, &paths, "246810".to_string()).unwrap();

        let conn = slot.as_ref().unwrap();
        let active_yr: String = conn
            .query_row("SELECT active_academic_year FROM school_settings WHERE id = 1;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(active_yr, "2025/2026");

        let (st1, gy1): (String, Option<String>) = conn
            .query_row("SELECT status, graduation_year FROM students WHERE nisn = '1001';", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(st1, "active");
        assert_eq!(gy1, None);

        let (st2, gy2): (String, Option<String>) = conn
            .query_row("SELECT status, graduation_year FROM students WHERE nisn = '1002';", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(st2, "alumni");
        assert_eq!(gy2.as_deref(), Some("2025"));
    }

    #[test]
    fn atomic_promotion_with_exclusions_and_graduation_preserves_history() {
        let (_dir, state) = setup_unlocked("promo_grad");
        let (budi_id, dewi_id, counseling_id, akpd_id) = {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO students (nisn, full_name, gender, class_name, grade_level, status) VALUES
                 ('2001', 'Andi', 'L', 'X-A', 'X', 'active'),
                 ('2002', 'Budi Tinggal', 'L', 'X-A', 'X', 'active'),
                 ('2003', 'Citra', 'P', 'XI-A', 'XI', 'active'),
                 ('2004', 'Dewi Lulus', 'P', 'XII-A', 'XII', 'active'),
                 ('2005', 'Eko Tahan', 'L', 'XII-A', 'XII', 'active');",
                [],
            )
            .unwrap();
            let budi: i64 = conn
                .query_row("SELECT id FROM students WHERE nisn = '2002';", [], |r| r.get(0))
                .unwrap();
            let dewi: i64 = conn
                .query_row("SELECT id FROM students WHERE nisn = '2004';", [], |r| r.get(0))
                .unwrap();
            conn.execute(
                "INSERT INTO counseling_records (student_id, session_date, service_type, summary)
                 VALUES ($1, '2026-04-12', 'Individu', 'Konseling karier SNBP');",
                [dewi],
            )
            .unwrap();
            let c_id = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO akpd_responses (academic_year, student_id, answers_json, score_pribadi, score_sosial, score_belajar, score_karier)
                 VALUES ('2025/2026', $1, '[]', 2, 1, 3, 4);",
                [dewi],
            )
            .unwrap();
            let a_id = conn.last_insert_rowid();
            (budi, dewi, c_id, a_id)
        };

        let res = promote_and_graduate_students(
            &state,
            BulkPromotionInput {
                new_academic_year: Some("2026/2027".to_string()),
                plans: vec![
                    ClassPromotionPlan {
                        source_class: "X-A".to_string(),
                        action: "promote".to_string(),
                        target_class: Some("XI-A".to_string()),
                        target_grade_level: Some("XI".to_string()),
                        graduation_year: None,
                        excluded_student_ids: vec![budi_id],
                    },
                    ClassPromotionPlan {
                        source_class: "XI-A".to_string(),
                        action: "promote".to_string(),
                        target_class: Some("XII-A".to_string()),
                        target_grade_level: Some("XII".to_string()),
                        graduation_year: None,
                        excluded_student_ids: vec![],
                    },
                    ClassPromotionPlan {
                        source_class: "XII-A".to_string(),
                        action: "graduate".to_string(),
                        target_class: None,
                        target_grade_level: None,
                        graduation_year: Some("2026".to_string()),
                        excluded_student_ids: vec![],
                    },
                ],
            },
        )
        .unwrap();

        // Only Dewi and Eko were active in XII-A at start -> graduated_count = 2
        // Citra promoted XI-A -> XII-A (1), Andi promoted X-A -> XI-A (1), Budi retained (1)
        assert_eq!(res.promoted_count, 2);
        assert_eq!(res.graduated_count, 2);
        assert_eq!(res.retained_count, 1);
        assert_eq!(res.active_academic_year.as_deref(), Some("2026/2027"));

        let guard = state.lock_conn().unwrap();
        let conn = guard.as_ref().unwrap();
        let (andi_cls, andi_st): (String, String) = conn
            .query_row("SELECT class_name, status FROM students WHERE nisn = '2001';", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!((andi_cls.as_str(), andi_st.as_str()), ("XI-A", "active"));

        let budi_cls: String = conn
            .query_row("SELECT class_name FROM students WHERE id = $1;", [budi_id], |r| r.get(0))
            .unwrap();
        assert_eq!(budi_cls, "X-A");

        let citra_cls: String = conn
            .query_row("SELECT class_name FROM students WHERE nisn = '2003';", [], |r| r.get(0))
            .unwrap();
        assert_eq!(citra_cls, "XII-A");

        let (dewi_st, dewi_gy): (String, Option<String>) = conn
            .query_row("SELECT status, graduation_year FROM students WHERE id = $1;", [dewi_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(dewi_st, "alumni");
        assert_eq!(dewi_gy.as_deref(), Some("2026"));

        let linked_c: i64 = conn
            .query_row("SELECT student_id FROM counseling_records WHERE id = $1;", [counseling_id], |r| r.get(0))
            .unwrap();
        let linked_a: i64 = conn
            .query_row("SELECT student_id FROM akpd_responses WHERE id = $1;", [akpd_id], |r| r.get(0))
            .unwrap();
        assert_eq!(linked_c, dewi_id);
        assert_eq!(linked_a, dewi_id);
    }

    #[test]
    fn dapodik_upsert_prevents_duplicates_and_locked_db_rejects() {
        let locked = DbState::new();
        assert!(
            promote_and_graduate_students(
                &locked,
                BulkPromotionInput {
                    new_academic_year: None,
                    plans: vec![],
                }
            )
            .unwrap_err()
            .contains("terkunci")
        );
        assert!(
            smart_upsert_students_dapodik(&locked, vec![])
                .unwrap_err()
                .contains("terkunci")
        );

        let (_dir, state) = setup_unlocked("dapodik_upsert");
        {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO students (nisn, full_name, gender, class_name, grade_level, parent_phone, status)
                 VALUES ('0081111111', 'Nadia Lama', 'P', 'X-A', 'X', '08123456', 'active');",
                [],
            )
            .unwrap();
        }

        let res = smart_upsert_students_dapodik(
            &state,
            vec![
                DapodikStudentUpsertRow {
                    nisn: "0081111111".to_string(),
                    nis: "24001".to_string(),
                    full_name: "Nadia Diperbarui".to_string(),
                    gender: "P".to_string(),
                    class_name: "XI-A".to_string(),
                    grade_level: "XI".to_string(),
                    cohort_year: "2025".to_string(),
                    birth_place_date: "Sleman, 2009-05-01".to_string(),
                    address: "Jl. Magelang".to_string(),
                    parent_name: "Ibu Sari".to_string(),
                    parent_phone: "".to_string(), // Should preserve existing phone!
                    family_condition: "".to_string(),
                    is_kip: 1,
                    risk_flag: 0,
                    ..Default::default()
                },
                DapodikStudentUpsertRow {
                    nisn: "0082222222".to_string(),
                    nis: "24002".to_string(),
                    full_name: "Raka Baru".to_string(),
                    gender: "L".to_string(),
                    class_name: "X-B".to_string(),
                    grade_level: "X".to_string(),
                    cohort_year: "2026".to_string(),
                    birth_place_date: "".to_string(),
                    address: "".to_string(),
                    parent_name: "Pak Budi".to_string(),
                    parent_phone: "08999999".to_string(),
                    family_condition: "".to_string(),
                    is_kip: 0,
                    risk_flag: 0,
                    ..Default::default()
                },
            ],
        )
        .unwrap();

        assert_eq!(res.inserted_count, 1);
        assert_eq!(res.updated_count, 1);

        let guard = state.lock_conn().unwrap();
        let conn = guard.as_ref().unwrap();
        let total: i64 = conn.query_row("SELECT COUNT(*) FROM students;", [], |r| r.get(0)).unwrap();
        assert_eq!(total, 2);
        let (name, cls, phone): (String, String, String) = conn
            .query_row("SELECT full_name, class_name, parent_phone FROM students WHERE nisn = '0081111111';", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap();
        assert_eq!(name, "Nadia Diperbarui");
        assert_eq!(cls, "XI-A");
        assert_eq!(phone, "08123456");
    }

    #[test]
    fn case_documents_crud_auto_numbering_anti_collision_and_journal_sync() {
        let (_dir, state) = setup_unlocked("case_docs_pop");
        let student_id = {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO school_settings (id, school_name, counselor_name, principal_name)
                 VALUES (1, 'SMA Negeri 1 Merdeka', 'Ibu Ratna, S.Pd', 'Drs. Hendra')
                 ON CONFLICT(id) DO UPDATE SET school_name = excluded.school_name;",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO students (nisn, full_name, gender, class_name, address, parent_name, status)
                 VALUES ('0091234567', 'Budi Santoso', 'L', 'XI-B', 'Jl. Melati No. 12', 'Bapak Agus', 'active');",
                [],
            )
            .unwrap();
            conn.last_insert_rowid()
        };

        // a) Pembuatan ke-4 jenis dokumen POP BK + penomoran otomatis berurutan anti-bentrok
        let hv1 = save_bk_case_document(
            &state,
            SaveBkCaseDocumentInput {
                id: None,
                doc_type: "home_visit".to_string(),
                document_number: None,
                student_id: Some(student_id),
                event_date: "2026-12-07".to_string(),
                event_time: "09.00 WIB".to_string(),
                location: "Jl. Melati No. 12".to_string(),
                payload_json: r#"{"studentName":"Budi Santoso","studentClass":"XI-B","purpose":"Konfirmasi ketidakhadiran 4 hari","familyEnvironmentFindings":"Orang tua bekerja shift malam","agreementPlan":"Pendampingan jadwal tidur & belajar"}"#.to_string(),
                summary: "".to_string(),
                counselor_id: None,
                sync_to_journal: true,
                share_with_parent: None,
            },
        )
        .unwrap();
        assert_eq!(hv1.document.document_number, "001/BK-HV/XII/2026");
        let j1 = hv1.journal_entry.expect("Home Visit harus tersinkron ke Jurnal BK");
        assert_eq!(j1.source_type, "home_visit");
        assert_eq!(j1.source_id, Some(hv1.document.id));
        assert_eq!(j1.jumlah_laki, 1);
        assert_eq!(j1.jumlah_perempuan, 0);

        // Simpan Home Visit ke-2 dengan nomor manual bentrok -> ditolak; dengan None -> 002
        let dup_err = save_bk_case_document(
            &state,
            SaveBkCaseDocumentInput {
                id: None,
                doc_type: "home_visit".to_string(),
                document_number: Some("001/BK-HV/XII/2026".to_string()),
                student_id: Some(student_id),
                event_date: "2026-12-08".to_string(),
                event_time: "10.00 WIB".to_string(),
                location: "Jl. Melati No. 12".to_string(),
                payload_json: r#"{"purpose":"Kunjungan lanjutan"}"#.to_string(),
                summary: "".to_string(),
                counselor_id: None,
                sync_to_journal: false,
                share_with_parent: None,
            },
        )
        .unwrap_err();
        assert!(dup_err.contains("sudah digunakan"));

        // Simulasikan nomor 002 sudah dipakai manual, maka next_case_document_number loncat ke 003
        let hv2_manual = save_bk_case_document(
            &state,
            SaveBkCaseDocumentInput {
                id: None,
                doc_type: "home_visit".to_string(),
                document_number: Some("002/BK-HV/XII/2026".to_string()),
                student_id: Some(student_id),
                event_date: "2026-12-08".to_string(),
                event_time: "10.00 WIB".to_string(),
                location: "Jl. Melati No. 12".to_string(),
                payload_json: r#"{"purpose":"Kunjungan lanjutan"}"#.to_string(),
                summary: "".to_string(),
                counselor_id: None,
                sync_to_journal: false,
                share_with_parent: None,
            },
        )
        .unwrap();
        assert_eq!(hv2_manual.document.document_number, "002/BK-HV/XII/2026");

        let next_hv = next_case_document_number(
            &state,
            "home_visit".to_string(),
            Some("2026-12-09".to_string()),
        )
        .unwrap();
        assert_eq!(next_hv, "003/BK-HV/XII/2026");

        let cc = save_bk_case_document(
            &state,
            SaveBkCaseDocumentInput {
                id: None,
                doc_type: "case_conference".to_string(),
                document_number: None,
                student_id: Some(student_id),
                event_date: "2026-12-07".to_string(),
                event_time: "13.00 WIB".to_string(),
                location: "Ruang BK".to_string(),
                payload_json: r#"{"studentName":"Budi Santoso","studentClass":"XI-B","chairperson":"Ibu Ratna, S.Pd","notetaker":"Pak Dimas","participants":[{"name":"Wali Kelas XI-B","role":"Wali Kelas"}],"problemDescription":"Penurunan kehadiran semester ganjil","participantInputs":"Perlu jadwal remedial","jointDecision":"Pendampingan terpadu wali kelas & orang tua"}"#.to_string(),
                summary: "".to_string(),
                counselor_id: None,
                sync_to_journal: true,
                share_with_parent: None,
            },
        )
        .unwrap();
        assert_eq!(cc.document.document_number, "001/BK-KK/XII/2026");
        assert_eq!(cc.journal_entry.as_ref().unwrap().source_type, "case_conference");

        let ic = save_bk_case_document(
            &state,
            SaveBkCaseDocumentInput {
                id: None,
                doc_type: "informed_consent".to_string(),
                document_number: None,
                student_id: Some(student_id),
                event_date: "2026-12-07".to_string(),
                event_time: "08.00 WIB".to_string(),
                location: "Ruang BK".to_string(),
                payload_json: r#"{"studentName":"Budi Santoso","parentName":"Bapak Agus","consentStatus":"Setuju"}"#.to_string(),
                summary: "".to_string(),
                counselor_id: None,
                sync_to_journal: false,
                share_with_parent: None,
            },
        )
        .unwrap();
        assert_eq!(ic.document.document_number, "001/BK-IC/XII/2026");
        assert!(ic.journal_entry.is_none());

        let rf = save_bk_case_document(
            &state,
            SaveBkCaseDocumentInput {
                id: None,
                doc_type: "referral".to_string(),
                document_number: None,
                student_id: Some(student_id),
                event_date: "2026-12-07".to_string(),
                event_time: "11.00 WIB".to_string(),
                location: "RSUD / Psikolog Klinis".to_string(),
                payload_json: r#"{"studentName":"Budi Santoso","targetAgency":"Psikolog Klinis","referralNeedDescription":"Asesmen psikologis lanjutan","parentConsentConfirmed":true}"#.to_string(),
                summary: "".to_string(),
                counselor_id: None,
                sync_to_journal: false,
                share_with_parent: None,
            },
        )
        .unwrap();
        assert_eq!(rf.document.document_number, "001/BK-ATK/XII/2026");

        // b) Pembaruan Home Visit + sinkronisasi ulang ke bk_journals TIDAK menduplikasi entri
        let hv1_updated = save_bk_case_document(
            &state,
            SaveBkCaseDocumentInput {
                id: Some(hv1.document.id),
                doc_type: "home_visit".to_string(),
                document_number: Some(hv1.document.document_number.clone()),
                student_id: Some(student_id),
                event_date: "2026-12-09".to_string(),
                event_time: "09.30 WIB".to_string(),
                location: "Jl. Melati No. 12".to_string(),
                payload_json: r#"{"studentName":"Budi Santoso","studentClass":"XI-B","purpose":"Tindak lanjut kehadiran","agreementPlan":"Kesepakatan diperbarui dengan orang tua"}"#.to_string(),
                summary: "".to_string(),
                counselor_id: None,
                sync_to_journal: true,
                share_with_parent: None,
            },
        )
        .unwrap();
        let j1_updated = hv1_updated.journal_entry.unwrap();
        assert_eq!(j1_updated.id, j1.id);
        assert_eq!(j1_updated.tanggal, "2026-12-09");
        assert_eq!(j1_updated.hasil_tindak_lanjut, "Kesepakatan diperbarui dengan orang tua");

        {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            let hv_journal_cnt: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM bk_journals WHERE source_type = 'home_visit' AND source_id = $1;",
                    [hv1.document.id],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(hv_journal_cnt, 1);
        }

        let all_docs = list_bk_case_documents(&state, None, Some(student_id)).unwrap();
        assert_eq!(all_docs.len(), 5);
    }

    #[test]
    fn rejects_case_document_commands_when_db_locked() {
        let locked = DbState::new();
        assert!(
            list_bk_case_documents(&locked, None, None)
                .unwrap_err()
                .contains("terkunci")
        );
        assert!(
            next_case_document_number(&locked, "home_visit".to_string(), None)
                .unwrap_err()
                .contains("terkunci")
        );
        assert!(
            save_bk_case_document(
                &locked,
                SaveBkCaseDocumentInput {
                    id: None,
                    doc_type: "home_visit".to_string(),
                    document_number: None,
                    student_id: None,
                    event_date: "2026-12-07".to_string(),
                    event_time: "".to_string(),
                    location: "".to_string(),
                    payload_json: "{}".to_string(),
                    summary: "".to_string(),
                    counselor_id: None,
                    sync_to_journal: false,
                    share_with_parent: None,
                },
            )
            .unwrap_err()
            .contains("terkunci")
        );
        assert!(
            delete_bk_case_document(&locked, 1)
                .unwrap_err()
                .contains("terkunci")
        );
    }

    #[test]
    fn class_assignment_and_reassignment_have_no_conflicts_same_academic_year() {
        let (_dir, state) = setup_unlocked("rombel_assign");
        {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO school_settings (id, school_name, counselor_name, counselor_nip, active_academic_year)
                 VALUES (1, 'SMA Uji Tim', 'Bu Koordinator', '198001012005012001', '2026/2027');",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO students (full_name, gender, class_name, grade_level, status)
                 VALUES ('Andi', 'L', 'X-A', 'X', 'active'), ('Sinta', 'P', 'X-A', 'X', 'active'), ('Raka', 'L', 'XI-B', 'XI', 'active');",
                [],
            )
            .unwrap();
        }

        let counselors = list_bk_counselors(&state, Some(true)).unwrap();
        assert_eq!(counselors.len(), 1);
        let coord = &counselors[0];
        assert_eq!(coord.role, "koordinator");

        let guru_b = save_bk_counselor(
            &state,
            SaveBkCounselorInput {
                id: None,
                name: "Pak Guru B".to_string(),
                nip: "199001012015011001".to_string(),
                role: "guru_bk".to_string(),
                phone: "08123456789".to_string(),
                is_active: Some(true),
            },
        )
        .unwrap();

        // Tetapkan X-A ke Koordinator, lalu pindahkan ke Guru B pada tahun pelajaran yang sama
        let a1 = assign_class_counselor(
            &state,
            AssignClassCounselorInput {
                academic_year: "2026/2027".to_string(),
                class_name: "X-A".to_string(),
                counselor_id: Some(coord.id.clone()),
            },
        )
        .unwrap()
        .unwrap();
        assert_eq!(a1.counselor_id, coord.id);

        let a2 = assign_class_counselor(
            &state,
            AssignClassCounselorInput {
                academic_year: "2026/2027".to_string(),
                class_name: "X-A".to_string(),
                counselor_id: Some(guru_b.id.clone()),
            },
        )
        .unwrap()
        .unwrap();
        assert_eq!(a2.counselor_id, guru_b.id);

        let assignments = list_bk_class_assignments(&state, "2026/2027".to_string()).unwrap();
        assert_eq!(assignments.len(), 1);
        assert_eq!(assignments[0].counselor_id, guru_b.id);

        let matrix = get_class_assignment_matrix(&state, "2026/2027".to_string()).unwrap();
        let row_xa = matrix.iter().find(|r| r.class_name == "X-A").unwrap();
        assert_eq!(row_xa.student_count, 2);
        assert_eq!(row_xa.counselor_id.as_deref(), Some(guru_b.id.as_str()));
        let row_xib = matrix.iter().find(|r| r.class_name == "XI-B").unwrap();
        assert_eq!(row_xib.counselor_id, None);

        // Menonaktifkan guru_b lalu mencoba menugaskannya harus ditolak
        set_bk_counselor_active(&state, guru_b.id.clone(), false).unwrap();
        let inactive_err = assign_class_counselor(
            &state,
            AssignClassCounselorInput {
                academic_year: "2026/2027".to_string(),
                class_name: "XI-B".to_string(),
                counselor_id: Some(guru_b.id),
            },
        )
        .unwrap_err();
        assert!(inactive_err.contains("nonaktif"));

        // Tidak boleh menonaktifkan satu-satunya Guru BK aktif
        let last_err = set_bk_counselor_active(&state, coord.id.clone(), false).unwrap_err();
        assert!(last_err.contains("Minimal harus ada satu Guru BK aktif"));
    }

    #[test]
    fn principal_dashboard_aggregates_accurately_without_exposing_confidential_notes() {
        let (_dir, state) = setup_unlocked("principal_dash");
        let secret_counseling = "RAHASIA_KONSELING_KONFLIK_KELUARGA_991";
        let secret_symptom = "GEJALA_RAHASIA_TRAUMA_882";
        let secret_inbox = "CURHAT_PRIBADI_SISWA_773";
        let secret_case_doc = "TEMUAN_RAHASIA_KUNJUNGAN_664";
        let secret_student_name = "Siswa Rahasia Eksekutif";

        let st_ids: Vec<i64> = {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO school_settings (
                    id, school_name, education_level, principal_name, principal_nip,
                    coordinator_name, counselor_name, counselor_nip, active_academic_year
                 ) VALUES (
                    1, 'SMAN Eksekutif', 'SMA', 'Drs. Kepala Sekolah', '196801011995011001',
                    'Bu Koordinator', 'Bu Koordinator', '197901012005012001', '2026/2027'
                 );",
                [],
            )
            .unwrap();

            conn.execute(
                "INSERT INTO students (nisn, full_name, gender, class_name, grade_level, risk_flag, status)
                 VALUES
                    ('001', $1, 'P', 'X-A', 'X', 1, 'active'),
                    ('002', 'Siswa Biasa', 'L', 'X-A', 'X', 0, 'active'),
                    ('003', 'Siswa Kelas Sebelas', 'P', 'XI-B', 'XI', 0, 'active');",
                [secret_student_name],
            )
            .unwrap();
            let s1: i64 = conn.query_row("SELECT id FROM students WHERE nisn = '001';", [], |r| r.get(0)).unwrap();
            let s2: i64 = conn.query_row("SELECT id FROM students WHERE nisn = '002';", [], |r| r.get(0)).unwrap();
            let s3: i64 = conn.query_row("SELECT id FROM students WHERE nisn = '003';", [], |r| r.get(0)).unwrap();

            conn.execute(
                "INSERT INTO akpd_questions (id, package_key, level, grade_level, domain, item_number, statement, skkpd_aspect, default_rpl_topic, recommended_component, is_critical)
                 VALUES
                    ('Q1', 'SMA_10', 'SMA', 'X', 'Belajar', 1, 'Kesulitan mengatur waktu belajar', 'Kematangan Intelektual', 'Manajemen Waktu Belajar', 'Layanan Dasar', 0),
                    ('Q2', 'SMA_10', 'SMA', 'X', 'Pribadi', 2, 'Stres akademik berat', 'Kematangan Emosi', 'Regulasi Emosi', 'Layanan Responsif', 1);",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO akpd_responses (academic_year, student_id, package_key, answers_json)
                 VALUES
                    ('2026/2027', $1, 'SMA_10', '[\"Q1\", \"Q2\"]'),
                    ('2026/2027', $2, 'SMA_10', '[\"Q1\"]');",
                params![s1, s2],
            )
            .unwrap();

            conn.execute(
                "INSERT INTO rpl_documents (
                    academic_year, semester, target_class, service_component, komponen_pop,
                    service_domain, topic, skkpd_goal, method, media, status, counselor_id
                 ) VALUES
                    ('2026/2027', 'Ganjil', 'X-A', 'Layanan Dasar', 'Layanan Dasar', 'Belajar', 'Manajemen Waktu', 'SKKPD', 'Diskusi', 'PPT', 'terlaksana', 'counselor-default'),
                    ('2026/2027', 'Ganjil', 'XI-B', 'Layanan Responsif', 'Layanan Responsif', 'Pribadi', 'Anti Perundungan', 'SKKPD', 'Roleplay', 'Video', 'terjadwal', 'counselor-default');",
                [],
            )
            .unwrap();

            conn.execute(
                "INSERT INTO counseling_records (
                    student_id, session_date, session_number, service_type,
                    symptoms, diagnosis, summary, follow_up_plan, counselor_id
                 ) VALUES ($1, '2026-09-10', 1, 'Individu', $2, 'Diagnosis Rahasia', $3, 'Tindak lanjut rahasia', 'counselor-default');",
                params![s1, secret_symptom, secret_counseling],
            )
            .unwrap();

            conn.execute(
                "INSERT INTO student_inbox (student_name, class_name, category, message, status)
                 VALUES ($1, 'X-A', 'Pribadi', $2, 'Baru');",
                params![secret_student_name, secret_inbox],
            )
            .unwrap();

            vec![s1, s2, s3]
        };

        let counselors = list_bk_counselors(&state, Some(false)).unwrap();
        assign_class_counselor(
            &state,
            AssignClassCounselorInput {
                academic_year: "2026/2027".to_string(),
                class_name: "X-A".to_string(),
                counselor_id: Some(counselors[0].id.clone()),
            },
        )
        .unwrap();

        save_bk_case_document(
            &state,
            SaveBkCaseDocumentInput {
                id: None,
                doc_type: "home_visit".to_string(),
                document_number: None,
                student_id: Some(st_ids[0]),
                event_date: "2026-09-15".to_string(),
                event_time: "09.00 WIB".to_string(),
                location: "Rumah".to_string(),
                payload_json: format!(r#"{{"studentName":"{secret_student_name}","purpose":"{secret_case_doc}"}}"#),
                summary: secret_case_doc.to_string(),
                counselor_id: Some(counselors[0].id.clone()),
                sync_to_journal: true,
                share_with_parent: None,
            },
        )
        .unwrap();

        save_bk_case_document(
            &state,
            SaveBkCaseDocumentInput {
                id: None,
                doc_type: "referral".to_string(),
                document_number: None,
                student_id: Some(st_ids[2]),
                event_date: "2026-09-20".to_string(),
                event_time: "10.00 WIB".to_string(),
                location: "RSUD".to_string(),
                payload_json: r#"{"targetAgency":"Psikolog"}"#.to_string(),
                summary: "Alih tangan".to_string(),
                counselor_id: Some(counselors[0].id.clone()),
                sync_to_journal: false,
                share_with_parent: None,
            },
        )
        .unwrap();

        let summary = get_principal_dashboard_summary(
            &state,
            PrincipalDashboardFilter {
                academic_year: "2026/2027".to_string(),
                semester: Some("Ganjil".to_string()),
            },
        )
        .unwrap();

        assert_eq!(summary.key_metrics.total_active_students, 3);
        assert_eq!(summary.key_metrics.total_classes, 2);
        assert_eq!(summary.key_metrics.active_counselors_count, 1);
        assert_eq!(summary.key_metrics.unassigned_classes_count, 1); // XI-B belum dibagi
        assert_eq!(summary.key_metrics.rpl_total, 2);
        assert_eq!(summary.key_metrics.rpl_terlaksana, 1);
        assert_eq!(summary.key_metrics.rpl_terjadwal, 1);
        assert_eq!(summary.key_metrics.early_warning_students_count, 1);
        // 1 home_visit journal + 1 RPL terlaksana (belum disinkron) + 1 konseling (belum disinkron) = 3 layanan terlaksana
        assert_eq!(summary.key_metrics.total_services_realized, 3);
        assert_eq!(summary.follow_up_summary.home_visit_count, 1);
        assert_eq!(summary.follow_up_summary.referral_count, 1);
        assert_eq!(summary.follow_up_summary.total_follow_ups, 2);
        assert_eq!(summary.top_assessment_trends[0].question_id, "Q1");
        assert_eq!(summary.top_assessment_trends[0].respondent_count, 2);

        // Verifikasi ketat asas kerahasiaan BK: TIDAK ADA catatan konseling, curhat, atau nama individu
        let serialized = serde_json::to_string(&summary).unwrap();
        assert!(!serialized.contains(secret_counseling));
        assert!(!serialized.contains(secret_symptom));
        assert!(!serialized.contains(secret_inbox));
        assert!(!serialized.contains(secret_case_doc));
        assert!(!serialized.contains(secret_student_name));
    }

    #[test]
    fn rejects_multi_counselor_and_principal_dashboard_commands_when_db_locked() {
        let locked = DbState::new();
        assert!(list_bk_counselors(&locked, None).unwrap_err().contains("terkunci"));
        assert!(
            save_bk_counselor(
                &locked,
                SaveBkCounselorInput {
                    id: None,
                    name: "Test".to_string(),
                    nip: "".to_string(),
                    role: "guru_bk".to_string(),
                    phone: "".to_string(),
                    is_active: Some(true),
                },
            )
            .unwrap_err()
            .contains("terkunci")
        );
        assert!(
            set_bk_counselor_active(&locked, "id".to_string(), false)
                .unwrap_err()
                .contains("terkunci")
        );
        assert!(
            list_bk_class_assignments(&locked, "2026/2027".to_string())
                .unwrap_err()
                .contains("terkunci")
        );
        assert!(
            get_class_assignment_matrix(&locked, "2026/2027".to_string())
                .unwrap_err()
                .contains("terkunci")
        );
        assert!(
            assign_class_counselor(
                &locked,
                AssignClassCounselorInput {
                    academic_year: "2026/2027".to_string(),
                    class_name: "X-A".to_string(),
                    counselor_id: None,
                },
            )
            .unwrap_err()
            .contains("terkunci")
        );
        assert!(
            get_principal_dashboard_summary(
                &locked,
                PrincipalDashboardFilter {
                    academic_year: "2026/2027".to_string(),
                    semester: None,
                },
            )
            .unwrap_err()
            .contains("terkunci")
        );
    }

    #[test]
    fn validates_school_letterhead_logos_and_saves_profile() {
        use crate::db::validate_logo_data_url;

        // PNG 1x1 valid
        let valid_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        assert!(validate_logo_data_url(valid_png).is_ok());
        assert!(validate_logo_data_url("").is_ok());

        // SVG & corrupt & >512KB rejected
        assert!(validate_logo_data_url("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=").is_err());
        assert!(validate_logo_data_url("data:image/png;base64,not_a_png").is_err());
        let huge = format!(
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg{}",
            "A".repeat(720_000)
        );
        assert!(validate_logo_data_url(&huge).is_err());

        let (_dir, state) = setup_unlocked("letterhead_save");
        save_school_letterhead(
            &state,
            SaveSchoolLetterheadInput {
                department_name: "DINAS PENDIDIKAN".to_string(),
                school_name: "SMAN 1 TEST".to_string(),
                npsn: "20500001".to_string(),
                education_level: "SMA".to_string(),
                address: "Jl. Merdeka No. 1".to_string(),
                phone_email: "031-123456".to_string(),
                logo_base64: String::new(),
                institution_header_line1: "PEMERINTAH PROVINSI JAWA TIMUR".to_string(),
                institution_header_line2: "DINAS PENDIDIKAN".to_string(),
                school_phone: "031-123456".to_string(),
                school_email: "bk@sman1.sch.id".to_string(),
                school_website: "https://sman1.sch.id".to_string(),
                logo_left_data_url: valid_png.to_string(),
                logo_right_data_url: String::new(),
                principal_name: "Drs. Kepala".to_string(),
                principal_nip: "196801011990011001".to_string(),
                coordinator_name: "Dra. Koordinator".to_string(),
                counselor_name: "Ani S.Pd".to_string(),
                counselor_nip: "199001012015012001".to_string(),
                auto_lock_minutes: Some(15),
                confirm_student_delete: Some(1),
                hide_sidebar_donation: Some(0),
                active_academic_year: Some("2026/2027".to_string()),
            },
        )
        .unwrap();

        let guard = state.lock_conn().unwrap();
        let conn = guard.as_ref().unwrap();
        let (h1, logo_l): (String, String) = conn
            .query_row(
                "SELECT institution_header_line1, logo_left_data_url FROM school_settings WHERE id = 1;",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(h1, "PEMERINTAH PROVINSI JAWA TIMUR");
        assert_eq!(logo_l, valid_png);
    }

    #[test]
    fn analyzes_sociometry_star_isolate_and_mutual_pairs() {
        let (_dir, state) = setup_unlocked("sociometry_v2");
        {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            for (id, nisn, name) in [
                (1_i64, "1001", "Aldi"),
                (2_i64, "1002", "Bela"),
                (3_i64, "1003", "Citra"),
                (4_i64, "1004", "Dodi"),
            ] {
                conn.execute(
                    "INSERT INTO students (id, nisn, full_name, gender, class_name, cohort_year, status)
                     VALUES (?1, ?2, ?3, 'L', 'X-A', '2026', 'aktif');",
                    params![id, nisn, name],
                )
                .unwrap();
            }
        }

        let session_id = create_sociometry_session_v2(
            &state,
            CreateSociometrySessionV2Input {
                academic_year: "2026/2027".to_string(),
                class_name: "X-A".to_string(),
                title: "Sosiometri Belajar".to_string(),
                criterion: "Teman Belajar Kelompok".to_string(),
                max_choices: 3,
                session_date: "2026-10-01".to_string(),
                counselor_id: None,
                weighting_mode: None,
                negative_enabled: true,
                negative_criteria: "Kurang cocok diskusi".to_string(),
                max_negative: Some(1),
            },
        )
        .unwrap();

        // Aldi(1) & Bela(2) saling pilih -> mutual pair; Citra(3) memilih Bela(2) & Aldi(1); Dodi(4) 0 pilihan positif -> Isolate
        save_sociometry_choices_v2(
            &state,
            SaveSociometryChoicesV2Input {
                session_id,
                entries: vec![
                    SociometryChoiceInput {
                        chooser_student_id: 1,
                        positive_chosen_ids: vec![2],
                        negative_chosen_ids: vec![],
                        positive_reason: "Kompak".to_string(),
                        negative_reason: String::new(),
                    },
                    SociometryChoiceInput {
                        chooser_student_id: 2,
                        positive_chosen_ids: vec![1, 3],
                        negative_chosen_ids: vec![],
                        positive_reason: "Rajin".to_string(),
                        negative_reason: String::new(),
                    },
                    SociometryChoiceInput {
                        chooser_student_id: 3,
                        positive_chosen_ids: vec![2, 1],
                        negative_chosen_ids: vec![4],
                        positive_reason: "Ramah".to_string(),
                        negative_reason: "Jarang hadir".to_string(),
                    },
                ],
            },
        )
        .unwrap();

        let analysis = get_sociometry_analysis(&state, session_id).unwrap();
        assert_eq!(analysis.total_students, 4);
        assert_eq!(analysis.respondents_count, 3);
        assert!(analysis.has_negative_choices);
        // Mutual pair Aldi-Bela & Bela-Citra harus terdeteksi tanpa duplikasi
        assert_eq!(analysis.mutual_pairs.len(), 2);
        assert!(analysis.stars.iter().any(|s| s.student_id == 1 || s.student_id == 2));
        assert_eq!(analysis.isolates.len(), 1);
        assert_eq!(analysis.isolates[0].student_id, 4);
        assert_eq!(analysis.isolates[0].positive_received, 0);
        assert_eq!(analysis.isolates[0].negative_received, 1);
        assert_eq!(analysis.isolates[0].category, "Rejected");
    }

    #[test]
    fn aggregates_alumni_tracer_study_by_graduation_year() {
        let (_dir, state) = setup_unlocked("alumni_tracer");
        {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO students (id, nisn, full_name, gender, class_name, cohort_year, status, graduation_year)
                 VALUES (1, '9001', 'Rina Alumni', 'P', 'XII-A', '2023', 'alumni', '2026'),
                        (2, '9002', 'Budi Alumni', 'L', 'XII-A', '2023', 'alumni', '2026'),
                        (3, '9003', 'Sari Lama', 'P', 'XII-B', '2022', 'alumni', '2025');",
                [],
            )
            .unwrap();
        }

        save_alumni_tracer(
            &state,
            SaveAlumniTracerInput {
                student_id: "1".to_string(),
                status: "kuliah".to_string(),
                institution_name: "ITS Surabaya".to_string(),
                major_or_role: "Informatika".to_string(),
                city: "Surabaya".to_string(),
                relevance: "sesuai".to_string(),
                notes: "Beasiswa KIP".to_string(),
            },
        )
        .unwrap();
        save_alumni_tracer(
            &state,
            SaveAlumniTracerInput {
                student_id: "2".to_string(),
                status: "bekerja".to_string(),
                institution_name: "PT Nusantara".to_string(),
                major_or_role: "Teknisi".to_string(),
                city: "Sidoarjo".to_string(),
                relevance: "cukup".to_string(),
                notes: String::new(),
            },
        )
        .unwrap();

        let summary_2026 = get_alumni_tracer_summary(&state, Some("2026".to_string())).unwrap();
        assert_eq!(summary_2026.total_alumni, 2);
        assert_eq!(summary_2026.tracked_count, 2);
        assert_eq!(summary_2026.kuliah_count, 1);
        assert_eq!(summary_2026.bekerja_count, 1);
        assert!((summary_2026.kuliah_pct - 50.0).abs() < 0.1);
        assert!((summary_2026.bekerja_pct - 50.0).abs() < 0.1);
    }

    #[test]
    fn isolates_demo_mode_sandbox_and_blocks_drive_lan_sync() {
        let dir = TempDirGuard::new("demo_sandbox");
        let paths = DbPaths::from_dir(&dir.0);
        let state = DbState::new();
        {
            let mut guard = state.lock_conn().unwrap();
            setup_pin_with_paths(&mut guard, &paths, "123456".to_string()).unwrap();
            guard
                .as_ref()
                .unwrap()
                .execute(
                    "INSERT OR REPLACE INTO school_settings (id, school_name) VALUES (1, 'SMA BRANKAS ASLI');",
                    [],
                )
                .unwrap();
            lock_slot(&mut guard);
        }

        let lan_state = LanServerState::new();
        enter_demo_mode(&dir.0, &state, &lan_state).unwrap();
        assert!(state.is_demo_mode());
        assert!(DbPaths::demo_db_path(&dir.0).exists());

        // Demo sandbox terpisah dari brankas asli
        {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            let demo_school: String = conn
                .query_row("SELECT school_name FROM school_settings WHERE id = 1;", [], |r| r.get(0))
                .unwrap();
            assert_ne!(demo_school, "SMA BRANKAS ASLI");
            let student_count: i64 = conn
                .query_row("SELECT COUNT(*) FROM students;", [], |r| r.get(0))
                .unwrap();
            assert!(student_count >= 12);

            // Ubah data demo lalu reset
            conn.execute("UPDATE school_settings SET school_name = 'UBAH SEMENTARA' WHERE id = 1;", [])
                .unwrap();
        }
        reset_demo_mode(&state).unwrap();
        {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            let reset_school: String = conn
                .query_row("SELECT school_name FROM school_settings WHERE id = 1;", [], |r| r.get(0))
                .unwrap();
            assert_ne!(reset_school, "UBAH SEMENTARA");
        }

        // Google Drive, Calendar, & AI Runtime wajib ditolak saat Mode Demo aktif
        let gdrive = crate::gdrive::GdriveState::new();
        assert!(
            gdrive
                .status_when_unlocked(&state, &dir.0)
                .err()
                .unwrap()
                .contains("Mode Demo")
        );
        assert!(
            gdrive
                .set_auto_backup_when_unlocked(&state, &dir.0, true)
                .err()
                .unwrap()
                .contains("Mode Demo")
        );
        assert!(
            tauri::async_runtime::block_on(crate::calendar::sync_ical_feed(
                &state, &dir.0, None, None
            ))
            .err()
            .unwrap()
            .contains("Mode Demo")
        );
        assert!(
            tauri::async_runtime::block_on(crate::calendar::sync_google_calendar_now(
                &state, &dir.0, None
            ))
            .err()
            .unwrap()
            .contains("Mode Demo")
        );
        let ai_proc = crate::local_ai_manager::AiManagedProcessState::new();
        assert!(
            tauri::async_runtime::block_on(crate::local_ai_manager::start_managed_runtime_in_dir(
                &state, &ai_proc, &dir.0
            ))
            .err()
            .unwrap()
            .contains("Mode Demo")
        );
        assert!(
            crate::local_ai_manager::cancel_managed_install_in_dir(&state, &ai_proc, &dir.0)
                .err()
                .unwrap()
                .contains("Mode Demo")
        );
        let lan_err = lan_state
            .start_session_when_unlocked(
                &state,
                crate::lan_server::StartLanSessionInput {
                    assessment_type: "akpd".to_string(),
                    academic_year: "2026/2027".to_string(),
                    title: "Sesi Demo".to_string(),
                    target_class: "X-A".to_string(),
                    school_name: "SMA Demo".to_string(),
                    package_key: String::new(),
                    instrument_mode: "package".to_string(),
                    scale_mode: String::new(),
                    open_questions: vec![],
                    sociometry: None,
                    questions: vec![],
                    vak_recommendations: Default::default(),
                    riasec_career_map: Default::default(),
                    role: None,
                    counselor_id: None,
                },
                None,
                None,
            )
            .err()
            .unwrap();
        assert!(lan_err.contains("Mode Demo"));

        exit_demo_mode(&state, &lan_state).unwrap();
        assert!(!state.is_demo_mode());

        // Buka kembali brankas asli & pastikan 100% utuh
        {
            let mut guard = state.lock_conn().unwrap();
            unlock_with_paths(&mut guard, &paths, "123456".to_string()).unwrap();
            let real_school: String = guard
                .as_ref()
                .unwrap()
                .query_row("SELECT school_name FROM school_settings WHERE id = 1;", [], |r| r.get(0))
                .unwrap();
            assert_eq!(real_school, "SMA BRANKAS ASLI");
        }
    }

    #[test]
    fn converts_terbilang_indonesian_correctly_and_persists_spj() {
        assert_eq!(number_to_terbilang_id(0), "Nol Rupiah");
        assert_eq!(number_to_terbilang_id(1000), "Seribu Rupiah");
        assert_eq!(
            number_to_terbilang_id(1_500_000),
            "Satu Juta Lima Ratus Ribu Rupiah"
        );
        assert_eq!(
            number_to_terbilang_id(2_750_250),
            "Dua Juta Tujuh Ratus Lima Puluh Ribu Dua Ratus Lima Puluh Rupiah"
        );
        assert_eq!(
            number_to_terbilang_id(1_000_000_000_000),
            "Satu Triliun Rupiah"
        );
        assert!(!number_to_terbilang_id(1_000_000_000_000_000).is_empty());

        let (_dir, state) = setup_unlocked("spj_bos");
        assert!(
            save_spj_document(
                &state,
                SaveSpjDocumentInput {
                    id: None,
                    doc_type: "kuitansi".to_string(),
                    doc_number: String::new(),
                    doc_date: "2026-10-12".to_string(),
                    school_name: "SMA Negeri 1 Contoh".to_string(),
                    treasurer_name: "Bendahara BOS".to_string(),
                    treasurer_nip: "1980".to_string(),
                    principal_name: "Kepala Sekolah".to_string(),
                    principal_nip: "1970".to_string(),
                    package_description: "Nominal berlebih".to_string(),
                    amount_idr: 1_000_000_000_000_000,
                    amount_words: String::new(),
                    vendor_name: "CV Mitra Edukasi".to_string(),
                    notes: String::new(),
                },
            )
            .is_err()
        );
        let saved = save_spj_document(
            &state,
            SaveSpjDocumentInput {
                id: None,
                doc_type: "kuitansi".to_string(),
                doc_number: String::new(),
                doc_date: "2026-10-12".to_string(),
                school_name: "SMA Negeri 1 Contoh".to_string(),
                treasurer_name: "Bendahara BOS".to_string(),
                treasurer_nip: "1980".to_string(),
                principal_name: "Kepala Sekolah".to_string(),
                principal_nip: "1970".to_string(),
                package_description: "Lisensi Tahunan SI Guru BK".to_string(),
                amount_idr: 1_500_000,
                amount_words: String::new(),
                vendor_name: "CV Mitra Edukasi".to_string(),
                notes: "Lunas".to_string(),
            },
        )
        .unwrap();
        assert_eq!(saved.doc_number, "001/KWT-BOS/2026");
        assert_eq!(saved.amount_words, "Satu Juta Lima Ratus Ribu Rupiah");
        let saved2 = save_spj_document(
            &state,
            SaveSpjDocumentInput {
                id: None,
                doc_type: "kuitansi".to_string(),
                doc_number: String::new(),
                doc_date: "2026-10-12".to_string(),
                school_name: "SMA Negeri 1 Contoh".to_string(),
                treasurer_name: "Bendahara BOS".to_string(),
                treasurer_nip: "1980".to_string(),
                principal_name: "Kepala Sekolah".to_string(),
                principal_nip: "1970".to_string(),
                package_description: "Paket Kedua".to_string(),
                amount_idr: 500_000,
                amount_words: String::new(),
                vendor_name: "CV Mitra Edukasi".to_string(),
                notes: String::new(),
            },
        )
        .unwrap();
        assert_eq!(saved2.doc_number, "002/KWT-BOS/2026");
        delete_spj_document(&state, saved.id).unwrap();
        let saved3 = save_spj_document(
            &state,
            SaveSpjDocumentInput {
                id: None,
                doc_type: "kuitansi".to_string(),
                doc_number: String::new(),
                doc_date: "2026-10-12".to_string(),
                school_name: "SMA Negeri 1 Contoh".to_string(),
                treasurer_name: "Bendahara BOS".to_string(),
                treasurer_nip: "1980".to_string(),
                principal_name: "Kepala Sekolah".to_string(),
                principal_nip: "1970".to_string(),
                package_description: "Paket Ketiga".to_string(),
                amount_idr: 250_000,
                amount_words: String::new(),
                vendor_name: "CV Mitra Edukasi".to_string(),
                notes: String::new(),
            },
        )
        .unwrap();
        assert_eq!(saved3.doc_number, "003/KWT-BOS/2026");
        assert_eq!(list_spj_documents(&state).unwrap().len(), 2);
        delete_spj_document(&state, saved2.id).unwrap();
        delete_spj_document(&state, saved3.id).unwrap();
        assert_eq!(list_spj_documents(&state).unwrap().len(), 0);
    }

    #[test]
    fn rolls_back_sociometry_v2_atomically_on_error() {
        let (_dir, state) = setup_unlocked("socio_rollback");
        {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute_batch(
                "INSERT INTO students (id, full_name, class_name, status) VALUES (1, 'Siswa A', 'X-A', 'active'), (2, 'Siswa B', 'X-A', 'active');",
            )
            .unwrap();
        }
        let sid = create_sociometry_session_v2(
            &state,
            CreateSociometrySessionV2Input {
                academic_year: "2026/2027".to_string(),
                class_name: "X-A".to_string(),
                title: String::new(),
                criterion: "Teman Belajar".to_string(),
                max_choices: 2,
                session_date: String::new(),
                counselor_id: None,
                weighting_mode: None,
                negative_enabled: false,
                negative_criteria: String::new(),
                max_negative: Some(0),
            },
        )
        .unwrap();
        save_sociometry_choices_v2(
            &state,
            SaveSociometryChoicesV2Input {
                session_id: sid,
                entries: vec![SociometryChoiceInput {
                    chooser_student_id: 1,
                    positive_chosen_ids: vec![2],
                    negative_chosen_ids: vec![],
                    positive_reason: "Rajin".to_string(),
                    negative_reason: String::new(),
                }],
            },
        )
        .unwrap();

        let err = save_sociometry_choices_v2(
            &state,
            SaveSociometryChoicesV2Input {
                session_id: sid,
                entries: vec![SociometryChoiceInput {
                    chooser_student_id: 1,
                    positive_chosen_ids: vec![999999],
                    negative_chosen_ids: vec![],
                    positive_reason: String::new(),
                    negative_reason: String::new(),
                }],
            },
        );
        assert!(err.is_err());
        let guard = state.lock_conn().unwrap();
        let conn = guard.as_ref().unwrap();
        let cnt: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sociometry_choices WHERE session_id = $1 AND chosen_student_id = 2;",
                [sid],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(cnt, 1);
    }

    #[test]
    fn rejects_stage4_commands_when_db_locked() {
        let locked = DbState::new();
        assert!(
            save_school_letterhead(
                &locked,
                SaveSchoolLetterheadInput {
                    department_name: String::new(),
                    school_name: "Test".to_string(),
                    npsn: String::new(),
                    education_level: String::new(),
                    address: String::new(),
                    phone_email: String::new(),
                    logo_base64: String::new(),
                    institution_header_line1: String::new(),
                    institution_header_line2: String::new(),
                    school_phone: String::new(),
                    school_email: String::new(),
                    school_website: String::new(),
                    logo_left_data_url: String::new(),
                    logo_right_data_url: String::new(),
                    principal_name: String::new(),
                    principal_nip: String::new(),
                    coordinator_name: String::new(),
                    counselor_name: String::new(),
                    counselor_nip: String::new(),
                    auto_lock_minutes: None,
                    confirm_student_delete: None,
                    hide_sidebar_donation: None,
                    active_academic_year: None,
                },
            )
            .unwrap_err()
            .contains("terkunci")
        );
        assert!(get_sociometry_analysis(&locked, 1).unwrap_err().contains("terkunci"));
        assert!(list_alumni_tracer(&locked, None).unwrap_err().contains("terkunci"));
        assert!(list_spj_documents(&locked).unwrap_err().contains("terkunci"));
        assert!(reset_demo_mode(&locked).unwrap_err().contains("Mode Demo"));
    }

    #[test]
    fn attendance_upsert_alumni_rejection_points_sign_soft_delete_and_early_warning() {
        let (_dir, state) = setup_unlocked("c1_att_points");
        let guard = state.lock_conn().unwrap();
        let conn = guard.as_ref().unwrap();

        conn.execute(
            "INSERT INTO students (nisn, full_name, class_name, status)
             VALUES ('3001', 'Andi Aktif', 'X-A', 'active'),
                    ('3002', 'Budi Alumni', 'XII-A', 'alumni'),
                    ('3003', 'Citra Poin', 'X-A', 'active');",
            [],
        )
        .unwrap();
        crate::db::ensure_schema_columns(conn).unwrap();

        let s_andi: i64 = conn
            .query_row("SELECT id FROM students WHERE nisn = '3001';", [], |r| r.get(0))
            .unwrap();
        let s_budi: i64 = conn
            .query_row("SELECT id FROM students WHERE nisn = '3002';", [], |r| r.get(0))
            .unwrap();
        let s_citra: i64 = conn
            .query_row("SELECT id FROM students WHERE nisn = '3003';", [], |r| r.get(0))
            .unwrap();

        // 1. Upsert absensi pada tanggal yang sama tidak menduplikasi baris
        let r1 = bk_record_attendance_on_conn(
            conn,
            vec![AttendanceEntryInput {
                student_id: Some(s_andi),
                student_uuid: None,
                academic_year: Some("2026/2027".to_string()),
                log_date: "2026-10-10".to_string(),
                check_in_time: Some("07:20:00".to_string()),
                status: "terlambat".to_string(),
                recorded_by_counselor_id: None,
                recorded_by_device: None,
                notes: None,
            }],
        )
        .unwrap();
        assert_eq!(r1.len(), 1);
        assert_eq!(r1[0].status, "terlambat");

        let r2 = bk_record_attendance_on_conn(
            conn,
            vec![AttendanceEntryInput {
                student_id: Some(s_andi),
                student_uuid: None,
                academic_year: Some("2026/2027".to_string()),
                log_date: "2026-10-10".to_string(),
                check_in_time: Some("06:55:00".to_string()),
                status: "hadir".to_string(),
                recorded_by_counselor_id: None,
                recorded_by_device: None,
                notes: Some("Koreksi scan".to_string()),
            }],
        )
        .unwrap();
        assert_eq!(r2[0].id, r1[0].id);
        assert_eq!(r2[0].status, "hadir");

        // 2. Tolak siswa alumni
        let err_alumni = bk_record_attendance_on_conn(
            conn,
            vec![AttendanceEntryInput {
                student_id: Some(s_budi),
                student_uuid: None,
                academic_year: Some("2026/2027".to_string()),
                log_date: "2026-10-10".to_string(),
                check_in_time: None,
                status: "hadir".to_string(),
                recorded_by_counselor_id: None,
                recorded_by_device: None,
                notes: None,
            }],
        )
        .unwrap_err();
        assert!(err_alumni.contains("alumni"));

        // 3. Rekam 3x terlambat/alpa dalam 30 hari untuk Andi -> Early Warning
        bk_record_attendance_on_conn(
            conn,
            vec![
                AttendanceEntryInput {
                    student_id: Some(s_andi),
                    student_uuid: None,
                    academic_year: Some("2026/2027".to_string()),
                    log_date: "2026-10-11".to_string(),
                    check_in_time: None,
                    status: "terlambat".to_string(),
                    recorded_by_counselor_id: None,
                    recorded_by_device: None,
                    notes: None,
                },
                AttendanceEntryInput {
                    student_id: Some(s_andi),
                    student_uuid: None,
                    academic_year: Some("2026/2027".to_string()),
                    log_date: "2026-10-12".to_string(),
                    check_in_time: None,
                    status: "alpa".to_string(),
                    recorded_by_counselor_id: None,
                    recorded_by_device: None,
                    notes: None,
                },
                AttendanceEntryInput {
                    student_id: Some(s_andi),
                    student_uuid: None,
                    academic_year: Some("2026/2027".to_string()),
                    log_date: "2026-10-13".to_string(),
                    check_in_time: None,
                    status: "terlambat".to_string(),
                    recorded_by_counselor_id: None,
                    recorded_by_device: None,
                    notes: None,
                },
            ],
        )
        .unwrap();

        // 4. Normalisasi tanda poin: prestasi selalu > 0, pelanggaran selalu < 0
        let ach = bk_add_behavior_point_on_conn(
            conn,
            AddBehaviorPointInput {
                student_id: Some(s_andi),
                student_uuid: None,
                academic_year: Some("2026/2027".to_string()),
                occurred_at: Some("2026-10-13 09:00".to_string()),
                category: "prestasi".to_string(),
                title: "Juara Kebersihan".to_string(),
                points: -15,
                notes: None,
                recorded_by_counselor_id: None,
                recorded_by_device: None,
                share_with_parent: Some(true),
            },
        )
        .unwrap();
        assert_eq!(ach.points, 15);

        let vio = bk_add_behavior_point_on_conn(
            conn,
            AddBehaviorPointInput {
                student_id: Some(s_citra),
                student_uuid: None,
                academic_year: Some("2026/2027".to_string()),
                occurred_at: Some("2026-10-13 10:00".to_string()),
                category: "pelanggaran".to_string(),
                title: "Pelanggaran Berat".to_string(),
                points: 35,
                notes: None,
                recorded_by_counselor_id: None,
                recorded_by_device: None,
                share_with_parent: Some(true),
            },
        )
        .unwrap();
        assert_eq!(vio.points, -35);

        // 5. Deteksi Early Warning
        let summary = bk_get_attendance_points_summary_on_conn(
            conn,
            AttendancePointsSummaryFilter {
                academic_year: Some("2026/2027".to_string()),
                class_name: None,
                counselor_id: None,
                reference_date: Some("2026-10-15".to_string()),
            },
        )
        .unwrap();
        assert_eq!(
            summary.early_warning_count, 2,
            "students={:?}",
            summary.student_summaries
        );

        // 6. Kartu QR siswa aktif hanya berisi siswa aktif (tidak termasuk alumni)
        let cards = bk_list_student_qr_cards_on_conn(conn, None, None, None).unwrap();
        assert_eq!(cards.len(), 2);
        assert!(cards.iter().all(|c| c.qr_payload == format!("SBKQR:v1:{}", c.student_uuid)));

        // 7. Soft-delete tombstone
        bk_delete_attendance_on_conn(conn, &r1[0].id).unwrap();
        bk_delete_behavior_point_on_conn(conn, &vio.id).unwrap();

        let att_list = bk_list_attendance_on_conn(conn, ListAttendanceFilter::default()).unwrap();
        assert!(att_list.iter().all(|a| a.id != r1[0].id));
        let pts_list = bk_list_behavior_points_on_conn(conn, ListBehaviorPointsFilter::default()).unwrap();
        assert!(pts_list.iter().all(|p| p.id != vio.id));

        let att_del: Option<String> = conn
            .query_row("SELECT deleted_at FROM attendance_logs WHERE id = $1;", [&r1[0].id], |r| r.get(0))
            .unwrap();
        assert!(att_del.is_some());
    }

    #[test]
    fn rejects_sync_c1_commands_when_locked_and_demo_mode_never_marks_dirty() {
        let locked = DbState::new();
        assert!(bk_record_attendance(&locked, vec![]).unwrap_err().contains("terkunci"));
        assert!(bk_list_attendance(&locked, ListAttendanceFilter::default()).unwrap_err().contains("terkunci"));
        assert!(bk_delete_attendance(&locked, "x".to_string()).unwrap_err().contains("terkunci"));
        assert!(
            bk_add_behavior_point(
                &locked,
                AddBehaviorPointInput {
                    student_id: Some(1),
                    student_uuid: None,
                    academic_year: None,
                    occurred_at: None,
                    category: "prestasi".to_string(),
                    title: "Test".to_string(),
                    points: 10,
                    notes: None,
                    recorded_by_counselor_id: None,
                    recorded_by_device: None,
                    share_with_parent: None,
                },
            )
            .unwrap_err()
            .contains("terkunci")
        );
        assert!(bk_list_behavior_points(&locked, ListBehaviorPointsFilter::default()).unwrap_err().contains("terkunci"));
        assert!(bk_delete_behavior_point(&locked, "x".to_string()).unwrap_err().contains("terkunci"));
        assert!(bk_get_attendance_points_summary(&locked, AttendancePointsSummaryFilter::default()).unwrap_err().contains("terkunci"));
        assert!(bk_list_student_qr_cards(&locked, None, None, None).unwrap_err().contains("terkunci"));

        // Mode Demo: enter_demo_mode mengisi absensi & poin demo, dan is_demo_mode() == true
        // sehingga wrapper Tauri tidak pernah memanggil gdrive_state.mark_dirty().
        let dir = TempDirGuard::new("c1_demo_dirty");
        let demo_state = DbState::new();
        let lan_state = LanServerState::new();
        let gdrive_state = crate::gdrive::GdriveState::new();
        enter_demo_mode(&dir.0, &demo_state, &lan_state).unwrap();
        assert!(demo_state.is_demo_mode());
        let summary = bk_get_attendance_points_summary(&demo_state, AttendancePointsSummaryFilter::default()).unwrap();
        assert!(summary.early_warning_count >= 1);

        let first_card = bk_list_student_qr_cards(&demo_state, None, None, None).unwrap().into_iter().next().unwrap();
        let _ = bk_record_attendance(
            &demo_state,
            vec![AttendanceEntryInput {
                student_id: Some(first_card.student_id),
                student_uuid: Some(first_card.student_uuid),
                academic_year: None,
                log_date: today_ymd_utc(),
                check_in_time: Some("07:00:00".to_string()),
                status: "hadir".to_string(),
                recorded_by_counselor_id: None,
                recorded_by_device: None,
                notes: None,
            }],
        )
        .unwrap();
        if !demo_state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        assert!(!gdrive_state.is_dirty());
    }

    #[test]
    fn parent_portal_batch_reset_graduation_revoke_and_data_minimization_work() {
        let dir = TempDirGuard::new("portal_c3");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "123456".to_string()).unwrap();
        let conn = slot.as_ref().unwrap();

        conn.execute(
            "INSERT INTO school_settings (id, school_name, npsn, address, school_phone, pin_hash)
             VALUES (1, 'SMA Negeri Harapan', '20512345', 'Jl. Merdeka 1', '031555123', 'encrypted:argon2id')
             ON CONFLICT(id) DO UPDATE SET school_name = excluded.school_name, npsn = excluded.npsn;",
            [],
        )
        .unwrap();

        conn.execute(
            "INSERT INTO students (nisn, full_name, class_name, parent_phone, status, sync_uuid)
             VALUES ('0011', 'Siswa Aktif Satu', 'XII-A', '0811111', 'active', 'uuid-s1');",
            [],
        )
        .unwrap();
        let s1 = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO students (nisn, full_name, class_name, parent_phone, status, sync_uuid)
             VALUES ('0012', 'Siswa Aktif Dua', 'XII-A', '0822222', 'active', 'uuid-s2');",
            [],
        )
        .unwrap();
        let s2 = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO students (nisn, full_name, class_name, status, sync_uuid)
             VALUES ('0099', 'Alumni Lama', 'XII-A', 'alumni', 'uuid-alumni');",
            [],
        )
        .unwrap();
        let s_alumni = conn.last_insert_rowid();

        // 1. Batch generate hanya membuat untuk siswa aktif (skip alumni)
        let batch1 = bk_generate_parent_portal_access_batch_on_conn(
            conn,
            GenerateParentPortalBatchInput {
                class_name: Some("XII-A".to_string()),
                student_ids: None,
                counselor_id: None,
                academic_year: None,
            },
        )
        .unwrap();
        assert_eq!(batch1.created_count, 2);
        assert_eq!(batch1.skipped_alumni_count, 1);
        let tok1 = batch1.cards[0].portal_token.clone().unwrap();
        let pin1 = batch1.cards[0].access_pin.clone().unwrap();
        assert_eq!(tok1.len(), 32);
        assert_eq!(pin1.len(), 6);
        assert!(pin1.chars().all(|c| c.is_ascii_digit()));
        assert_eq!(batch1.cards[0].school_code, "20512345");
        assert_eq!(
            batch1.cards[0].portal_url.as_deref(),
            Some(format!("https://sigurubk-portal.pages.dev/a/{tok1}").as_str())
        );

        // Batch ulang tidak menimpa siswa yang sudah aktif
        let batch2 = bk_generate_parent_portal_access_batch_on_conn(
            conn,
            GenerateParentPortalBatchInput::default(),
        )
        .unwrap();
        assert_eq!(batch2.created_count, 0);
        assert_eq!(batch2.skipped_existing_count, 2);
        assert_eq!(batch2.skipped_alumni_count, 1);

        // Reset PIN menaikkan token_version & ditolak untuk alumni
        let reset_s1 = bk_reset_parent_portal_access_on_conn(conn, s1).unwrap();
        assert_eq!(reset_s1.token_version, 2);
        assert_ne!(reset_s1.portal_token.as_deref(), Some(tok1.as_str()));
        assert!(bk_reset_parent_portal_access_on_conn(conn, s_alumni).is_err());

        // Set inactive menaikkan token_version
        let deact_s1 = bk_set_parent_portal_active_on_conn(conn, s1, false).unwrap();
        assert!(!deact_s1.is_active);
        assert_eq!(deact_s1.token_version, 3);
        let react_s1 = bk_set_parent_portal_active_on_conn(conn, s1, true).unwrap();
        assert!(react_s1.is_active);

        // 2. Uji ketat Data Minimization pada bk_build_parent_portal_payload_preview
        conn.execute(
            "INSERT INTO counseling_records (student_id, session_date, session_number, service_type, symptoms, diagnosis, summary)
             VALUES (?1, '2026-10-01', 1, 'Individu', 'GEJALA_RAHASIA', 'DIAGNOSIS_RAHASIA', 'VERBATIM_KONSELING_RAHASIA');",
            [s1],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO akpd_responses (academic_year, student_id, answers_json, score_pribadi)
             VALUES ('2026/2027', ?1, '[\"AKPD_JAWABAN_RAHASIA\"]', 99);",
            [s1],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO sociometry_sessions (academic_year, class_name, criteria_question, max_choices, choices_json)
             VALUES ('2026/2027', 'XII-A', 'SOSIOMETRI_RAHASIA', 2, '[{\"studentId\":1}]');",
            [],
        )
        .unwrap();
        // Konferensi kasus & referral tetap diblokir walau share_with_parent = 1 di DB
        conn.execute(
            "INSERT INTO bk_case_documents (doc_type, document_number, student_id, event_date, payload_json, summary, share_with_parent)
             VALUES
               ('case_conference', '01/BK-KK/2026', ?1, '2026-10-02', '{\"note\":\"KONFERENSI_RAHASIA\"}', 'KONFERENSI_KASUS_RAHASIA', 1),
               ('referral', '02/BK-ATK/2026', ?1, '2026-10-03', '{\"note\":\"REFERRAL_RAHASIA\"}', 'REFERRAL_PSIKIATER_RAHASIA', 1),
               ('home_visit', '03/BK-HV/2026', ?1, '2026-10-04', '{\"note\":\"HV_PRIVATE\"}', 'Kunjungan Rumah Opt-Out', 0),
               ('home_visit', '04/BK-HV/2026', ?1, '2026-10-05', '{\"verbatim\":\"VERBATIM_HV_RAHASIA\"}', 'Jadwal Kunjungan Rumah Resmi', 1);",
            [s1],
        )
        .unwrap();

        let _ = bk_record_attendance_on_conn(
            conn,
            vec![AttendanceEntryInput {
                student_id: Some(s1),
                student_uuid: None,
                academic_year: Some("2026/2027".to_string()),
                log_date: "2026-10-05".to_string(),
                check_in_time: Some("07:05:00".to_string()),
                status: "hadir".to_string(),
                recorded_by_counselor_id: None,
                recorded_by_device: None,
                notes: None,
            }],
        )
        .unwrap();
        let _ = bk_add_behavior_point_on_conn(
            conn,
            AddBehaviorPointInput {
                student_id: Some(s1),
                student_uuid: None,
                academic_year: Some("2026/2027".to_string()),
                occurred_at: Some("2026-10-05 09:00".to_string()),
                category: "prestasi".to_string(),
                title: "Juara Olimpiade Matematika".to_string(),
                points: 30,
                notes: Some("CATATAN_INTERNAL_POIN".to_string()),
                recorded_by_counselor_id: None,
                recorded_by_device: None,
                share_with_parent: Some(true),
            },
        )
        .unwrap();
        let _ = bk_add_behavior_point_on_conn(
            conn,
            AddBehaviorPointInput {
                student_id: Some(s1),
                student_uuid: None,
                academic_year: Some("2026/2027".to_string()),
                occurred_at: Some("2026-10-05 10:00".to_string()),
                category: "pelanggaran".to_string(),
                title: "POIN_TERSEMBUNYI_OPT_OUT".to_string(),
                points: 15,
                notes: None,
                recorded_by_counselor_id: None,
                recorded_by_device: None,
                share_with_parent: Some(false),
            },
        )
        .unwrap();

        // Catatan wali murid dengan share_parent_note = 0 tidak boleh muncul
        let _ = bk_update_parent_portal_sharing_on_conn(
            conn,
            s1,
            Some("CATATAN_WALI_OPT_OUT"),
            false,
        )
        .unwrap();
        let preview_opt_out = bk_build_parent_portal_payload_preview_on_conn(conn, s1).unwrap();
        let text_out = preview_opt_out.to_string();
        for forbidden in [
            "VERBATIM_KONSELING_RAHASIA",
            "DIAGNOSIS_RAHASIA",
            "GEJALA_RAHASIA",
            "AKPD_JAWABAN_RAHASIA",
            "SOSIOMETRI_RAHASIA",
            "KONFERENSI_KASUS_RAHASIA",
            "REFERRAL_PSIKIATER_RAHASIA",
            "Kunjungan Rumah Opt-Out",
            "VERBATIM_HV_RAHASIA",
            "POIN_TERSEMBUNYI_OPT_OUT",
            "CATATAN_INTERNAL_POIN",
            "CATATAN_WALI_OPT_OUT",
            "Siswa Aktif Dua",
            "Alumni Lama",
            "0811111",
        ] {
            assert!(
                !text_out.contains(forbidden),
                "Kebocoran Data Minimization: ditemukan '{forbidden}' di payload: {text_out}"
            );
        }
        assert!(text_out.contains("Jadwal Kunjungan Rumah Resmi"));
        assert!(text_out.contains("Juara Olimpiade Matematika"));
        assert_eq!(preview_opt_out["attendance"]["summary"]["hadir"], 1);
        assert!(preview_opt_out["sharedParentNote"].is_null());

        // Aktifkan share_parent_note = true -> baru boleh muncul
        let _ = bk_update_parent_portal_sharing_on_conn(
            conn,
            s1,
            Some("Perkembangan belajar konsisten baik."),
            true,
        )
        .unwrap();
        let preview_opt_in = bk_build_parent_portal_payload_preview_on_conn(conn, s1).unwrap();
        assert_eq!(
            preview_opt_in["sharedParentNote"].as_str(),
            Some("Perkembangan belajar konsisten baik.")
        );

        // 3. Kelulusan massal otomatis menonaktifkan parent_portal_access dalam transaksi atomik yang sama
        let grad = promote_and_graduate_students_on_conn(
            conn,
            BulkPromotionInput {
                plans: vec![ClassPromotionPlan {
                    source_class: "XII-A".to_string(),
                    action: "graduate".to_string(),
                    target_class: None,
                    target_grade_level: None,
                    graduation_year: Some("2026".to_string()),
                    excluded_student_ids: vec![s2],
                }],
                new_academic_year: None,
            },
        )
        .unwrap();
        assert_eq!(grad.graduated_count, 1);
        let (s1_active, s1_ver): (i64, i64) = conn
            .query_row(
                "SELECT is_active, token_version FROM parent_portal_access WHERE student_id = ?1;",
                [s1],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(s1_active, 0);
        assert_eq!(s1_ver, 4);
        let s2_active: i64 = conn
            .query_row(
                "SELECT is_active FROM parent_portal_access WHERE student_id = ?1;",
                [s2],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(s2_active, 1);
    }

    #[test]
    fn rejects_c3_commands_when_locked_and_demo_seeder_includes_devices_and_portals() {
        let locked = DbState::new();
        assert!(bk_list_paired_devices(&locked).unwrap_err().contains("terkunci"));
        assert!(bk_rename_paired_device(&locked, "d1".into(), "Nama".into()).unwrap_err().contains("terkunci"));
        assert!(bk_revoke_paired_device(&locked, "d1".into()).unwrap_err().contains("terkunci"));
        assert!(
            bk_generate_parent_portal_access_batch(&locked, GenerateParentPortalBatchInput::default())
                .unwrap_err()
                .contains("terkunci")
        );
        assert!(bk_reset_parent_portal_access(&locked, 1).unwrap_err().contains("terkunci"));
        assert!(bk_set_parent_portal_active(&locked, 1, false).unwrap_err().contains("terkunci"));
        assert!(bk_update_parent_portal_sharing(&locked, 1, None, false).unwrap_err().contains("terkunci"));
        assert!(bk_list_parent_portal_cards(&locked, None, None, None).unwrap_err().contains("terkunci"));
        assert!(bk_build_parent_portal_payload_preview(&locked, 1).unwrap_err().contains("terkunci"));

        let dir = TempDirGuard::new("c3_demo_seed");
        let demo_state = DbState::new();
        let lan_state = LanServerState::new();
        let gdrive_state = crate::gdrive::GdriveState::new();
        enter_demo_mode(&dir.0, &demo_state, &lan_state).unwrap();
        assert!(demo_state.is_demo_mode());

        let devices = bk_list_paired_devices(&demo_state).unwrap();
        assert_eq!(devices.len(), 2);
        assert!(devices.iter().any(|d| d.role == "counselor"));
        assert!(devices.iter().any(|d| d.role == "piket"));

        let cards = bk_list_parent_portal_cards(&demo_state, None, None, None).unwrap();
        let active_portals = cards.iter().filter(|c| c.portal_token.is_some()).count();
        assert_eq!(active_portals, 3);

        bk_rename_paired_device(&demo_state, devices[0].device_id.clone(), "Tablet Demo Renamed".into()).unwrap();
        if !demo_state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        assert!(!gdrive_state.is_dirty());
    }

    #[test]
    fn promotion_graduation_batch_snapshot_and_rollback_restore_exact_state() {
        let (_dir, state) = setup_unlocked("promo_rollback");
        let (s_promote_id, s_grad_id, s_legacy_alumni_id) = {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO school_settings (id, school_name, active_academic_year)
                 VALUES (1, 'SMA Uji Rollback', '2025/2026')
                 ON CONFLICT(id) DO UPDATE SET active_academic_year = '2025/2026';",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO students (nisn, full_name, gender, class_name, grade_level, cohort_year, status, graduation_year) VALUES
                 ('3001', 'Rina Naik', 'P', 'X-A', 'X', '2025', 'active', NULL),
                 ('3002', 'Budi Lulus', 'L', 'XII-A', 'XII', '2023', 'active', NULL),
                 ('3003', 'Tono Alumni Lama', 'L', 'XII-B', 'XII', '2022', 'alumni', '2025');",
                [],
            )
            .unwrap();
            let p_id: i64 = conn.query_row("SELECT id FROM students WHERE nisn = '3001';", [], |r| r.get(0)).unwrap();
            let g_id: i64 = conn.query_row("SELECT id FROM students WHERE nisn = '3002';", [], |r| r.get(0)).unwrap();
            let l_id: i64 = conn.query_row("SELECT id FROM students WHERE nisn = '3003';", [], |r| r.get(0)).unwrap();
            conn.execute(
                "INSERT INTO parent_portal_access (
                    student_id, student_uuid, portal_token, portal_token_hash, token_prefix,
                    access_pin, access_pin_salt, access_pin_hash, token_version, is_active, created_at, updated_at
                 ) VALUES ($1, 'u-grad-1', 'tok-1', 'hash-1', 'tok1', '123456', 'salt', 'phash', 1, 1, '2026-01-01', '2026-01-01');",
                [g_id],
            )
            .unwrap();
            (p_id, g_id, l_id)
        };

        let promo_res = promote_and_graduate_students(
            &state,
            BulkPromotionInput {
                new_academic_year: Some("2026/2027".to_string()),
                plans: vec![
                    ClassPromotionPlan {
                        source_class: "X-A".to_string(),
                        action: "promote".to_string(),
                        target_class: Some("XI-A".to_string()),
                        target_grade_level: Some("XI".to_string()),
                        graduation_year: None,
                        excluded_student_ids: vec![],
                    },
                    ClassPromotionPlan {
                        source_class: "XII-A".to_string(),
                        action: "graduate".to_string(),
                        target_class: None,
                        target_grade_level: None,
                        graduation_year: Some("2026".to_string()),
                        excluded_student_ids: vec![],
                    },
                ],
            },
        )
        .unwrap();
        let batch_id = promo_res.batch_id.expect("batch_id must be recorded");
        assert_eq!(promo_res.promoted_count, 1);
        assert_eq!(promo_res.graduated_count, 1);

        let batches = list_promotion_batches(&state).unwrap();
        assert_eq!(batches.len(), 1);
        assert_eq!(batches[0].id, batch_id);
        assert_eq!(batches[0].academic_year_before, "2025/2026");
        assert_eq!(batches[0].academic_year_after, "2026/2027");
        assert!(batches[0].rolled_back_at.is_none());

        // Rollback batch and assert exact state restoration
        let rb = rollback_promotion_batch(&state, batch_id.clone()).unwrap();
        assert_eq!(rb.restored_count, 2);
        assert_eq!(rb.restored_academic_year, "2025/2026");
        assert!(rollback_promotion_batch(&state, batch_id).unwrap_err().contains("sudah pernah"));

        {
            let guard = state.lock_conn().unwrap();
            let conn = guard.as_ref().unwrap();
            let (cls1, gr1, st1, gy1): (String, String, String, Option<String>) = conn
                .query_row("SELECT class_name, grade_level, status, graduation_year FROM students WHERE id = $1;", [s_promote_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .unwrap();
            assert_eq!((cls1.as_str(), gr1.as_str(), st1.as_str(), gy1), ("X-A", "X", "active", None));

            let (cls2, st2, gy2): (String, String, Option<String>) = conn
                .query_row("SELECT class_name, status, graduation_year FROM students WHERE id = $1;", [s_grad_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .unwrap();
            assert_eq!((cls2.as_str(), st2.as_str(), gy2), ("XII-A", "active", None));

            let portal_active: i64 = conn
                .query_row("SELECT is_active FROM parent_portal_access WHERE student_id = $1;", [s_grad_id], |r| r.get(0))
                .unwrap();
            assert_eq!(portal_active, 1);

            let acad_year: String = conn
                .query_row("SELECT active_academic_year FROM school_settings WHERE id = 1;", [], |r| r.get(0))
                .unwrap();
            assert_eq!(acad_year, "2025/2026");
        }

        // Test Luluskan Angkatan + Pulihkan dari Alumni (snapshot vs non-snapshot)
        let grad_cohort = graduate_cohort_students(
            &state,
            GraduateCohortInput {
                cohort_year: "2023".to_string(),
                graduation_year: Some("2026".to_string()),
                student_ids: None,
            },
        )
        .unwrap();
        assert_eq!(grad_cohort.graduated_count, 1);
        assert!(grad_cohort.batch_id.is_some());

        let preview = get_alumni_restore_preview(&state, vec![s_grad_id, s_legacy_alumni_id]).unwrap();
        assert_eq!(preview[0].has_snapshot, true);
        assert_eq!(preview[0].previous_class.as_deref(), Some("XII-A"));
        assert_eq!(preview[1].has_snapshot, false);

        // Restoring legacy alumni without snapshot & without targetClass must fail
        assert!(
            restore_alumni_students(
                &state,
                vec![RestoreAlumniItemInput {
                    student_id: s_legacy_alumni_id,
                    target_class: None,
                    target_grade_level: None,
                }]
            )
            .is_err()
        );

        let restored = restore_alumni_students(
            &state,
            vec![
                RestoreAlumniItemInput {
                    student_id: s_grad_id,
                    target_class: None, // automatically uses snapshot previous_class
                    target_grade_level: None,
                },
                RestoreAlumniItemInput {
                    student_id: s_legacy_alumni_id,
                    target_class: Some("XII-IPS-1".to_string()),
                    target_grade_level: Some("XII".to_string()),
                },
            ],
        )
        .unwrap();
        assert_eq!(restored.restored_count, 2);

        let guard = state.lock_conn().unwrap();
        let conn = guard.as_ref().unwrap();
        let (r1_cls, r1_st): (String, String) = conn
            .query_row("SELECT class_name, status FROM students WHERE id = $1;", [s_grad_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!((r1_cls.as_str(), r1_st.as_str()), ("XII-A", "active"));
        let (r2_cls, r2_st): (String, String) = conn
            .query_row("SELECT class_name, status FROM students WHERE id = $1;", [s_legacy_alumni_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!((r2_cls.as_str(), r2_st.as_str()), ("XII-IPS-1", "active"));
    }

    #[test]
    fn dapodik_upsert_stores_and_preserves_all_13_student_fields() {
        let (_dir, state) = setup_unlocked("dapodik_13_fields");
        let res = smart_upsert_students_dapodik(
            &state,
            vec![DapodikStudentUpsertRow {
                nisn: "0099887766".to_string(),
                nis: "26100".to_string(),
                full_name: "Siti Rahmawati".to_string(),
                gender: "P".to_string(),
                class_name: "X-C".to_string(),
                grade_level: "X".to_string(),
                cohort_year: "2026".to_string(),
                birth_place_date: "".to_string(),
                birth_place: "Surabaya".to_string(),
                birth_date: "12-05-2010".to_string(),
                address: "Jl. Dharmawangsa No. 12".to_string(),
                parent_name: "".to_string(),
                parent_phone: "".to_string(),
                father_or_guardian_name: "H. Ahmad".to_string(),
                mother_name: "Hj. Aminah".to_string(),
                father_or_guardian_wa: "08123450001".to_string(),
                mother_wa: "08123450002".to_string(),
                parent_status: "Lengkap".to_string(),
                living_with: "Orang Tua".to_string(),
                family_condition: "Mandiri".to_string(),
                is_kip: 1,
                risk_flag: 0,
            }],
        )
        .unwrap();
        assert_eq!(res.inserted_count, 1);

        let guard = state.lock_conn().unwrap();
        let conn = guard.as_ref().unwrap();
        let row: (String, String, String, String, String, String, String, String, String, String, i64) = conn
            .query_row(
                "SELECT birth_place, birth_date, birth_place_date, father_or_guardian_name, mother_name,
                        father_or_guardian_wa, mother_wa, parent_name, parent_phone, parent_status, is_kip
                 FROM students WHERE nisn = '0099887766';",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?, r.get(10)?)),
            )
            .unwrap();
        assert_eq!(row.0, "Surabaya");
        assert_eq!(row.1, "2010-05-12");
        assert_eq!(row.2, "Surabaya, 2010-05-12");
        assert_eq!(row.3, "H. Ahmad");
        assert_eq!(row.4, "Hj. Aminah");
        assert_eq!(row.5, "08123450001");
        assert_eq!(row.6, "08123450002");
        assert_eq!(row.7, "H. Ahmad");
        assert_eq!(row.8, "08123450001");
        assert_eq!(row.9, "Lengkap");
        assert_eq!(row.10, 1);

        let living: String = conn
            .query_row("SELECT living_with FROM students WHERE nisn = '0099887766';", [], |r| r.get(0))
            .unwrap();
        assert_eq!(living, "Orang Tua");
    }
}
