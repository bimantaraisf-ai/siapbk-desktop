use std::collections::{HashMap, HashSet};

use rightkit_db::rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;

use crate::backup::{format_utc_iso, now_unix_secs};
use crate::db::DbState;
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
             FROM students WHERE lower(trim(status)) IN ('active', 'aktif');",
            [],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
        )
    } else {
        conn.query_row(
            "SELECT
                COALESCE(SUM(CASE WHEN upper(trim(gender)) = 'L' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN upper(trim(gender)) = 'P' THEN 1 ELSE 0 END), 0)
             FROM students WHERE lower(trim(status)) IN ('active', 'aktif') AND lower(trim(class_name)) = lower(trim($1));",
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
                hasil_tindak_lanjut, source_type, source_id, created_at
         FROM bk_journals
         WHERE source_type = $1 AND source_id = $2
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
                created_at: r.get(14)?,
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
}

fn upsert_journal_source_on_conn(
    conn: &Connection,
    entry: JournalUpsert<'_>,
) -> Result<BkJournalEntry, String> {
    conn.execute(
        "INSERT INTO bk_journals (
            tanggal, waktu_jp, bidang_layanan, komponen_layanan, jenis_kegiatan,
            sasaran, jumlah_peserta, jumlah_laki, jumlah_perempuan,
            uraian_kegiatan, hasil_tindak_lanjut, source_type, source_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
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
            hasil_tindak_lanjut = excluded.hasil_tindak_lanjut;",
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
            entry.source_id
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
                    identifikasi_layanan, kegiatan_awal, inti_memahami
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
                    COALESCE(s.full_name, 'Konseli'), COALESCE(s.class_name, ''), COALESCE(s.gender, 'L')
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
                 FROM bk_journals;",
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
                 FROM rpl_documents;",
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
    pub promoted_count: usize,
    pub graduated_count: usize,
    pub retained_count: usize,
    pub active_academic_year: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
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
    pub address: String,
    #[serde(default)]
    pub parent_name: String,
    #[serde(default)]
    pub parent_phone: String,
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
        // Resolve every rombel's active student IDs upfront to prevent chain collisions
        // (e.g. X-A -> XI-A and XI-A -> XII-A in the same batch).
        struct ResolvedPlan {
            action: String,
            target_class: String,
            target_grade_level: String,
            graduation_year: String,
            target_ids: Vec<i64>,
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
                    "SELECT id FROM students
                     WHERE lower(trim(class_name)) = lower(trim($1))
                       AND lower(trim(status)) IN ('active', 'aktif');",
                )
                .map_err(|err| format!("Gagal memuat siswa rombel {source_class}: {err}"))?;
            let rows = stmt
                .query_map([&source_class], |r| r.get::<_, i64>(0))
                .map_err(|err| format!("Gagal membaca daftar siswa rombel {source_class}: {err}"))?;

            let excluded: HashSet<i64> = plan.excluded_student_ids.into_iter().collect();
            let mut target_ids = Vec::new();
            let mut all_count = 0usize;
            for r in rows {
                let sid = r.map_err(|err| format!("Gagal membaca ID siswa: {err}"))?;
                all_count += 1;
                if !excluded.contains(&sid) {
                    target_ids.push(sid);
                }
            }
            let retained = if action == "keep" {
                target_ids.clear();
                all_count
            } else {
                all_count.saturating_sub(target_ids.len())
            };

            resolved.push(ResolvedPlan {
                action,
                target_class,
                target_grade_level,
                graduation_year,
                target_ids,
                retained,
            });
        }

        let mut promoted_count = 0usize;
        let mut graduated_count = 0usize;
        let mut retained_count = 0usize;

        for item in resolved {
            retained_count += item.retained;
            match item.action.as_str() {
                "promote" => {
                    let mut stmt = conn
                        .prepare(
                            "UPDATE students
                             SET class_name = $1,
                                 grade_level = CASE WHEN trim($2) <> '' THEN $2 ELSE grade_level END,
                                 status = 'active',
                                 graduation_year = NULL,
                                 updated_at = datetime('now')
                             WHERE id = $3;",
                        )
                        .map_err(|err| format!("Gagal menyiapkan pembaruan kenaikan kelas: {err}"))?;
                    for sid in &item.target_ids {
                        stmt.execute(params![item.target_class, item.target_grade_level, sid])
                            .map_err(|err| format!("Gagal menaikkan kelas siswa #{sid}: {err}"))?;
                    }
                    promoted_count += item.target_ids.len();
                }
                "graduate" => {
                    let mut stmt = conn
                        .prepare(
                            "UPDATE students
                             SET status = 'alumni',
                                 graduation_year = $1,
                                 updated_at = datetime('now')
                             WHERE id = $2;",
                        )
                        .map_err(|err| format!("Gagal menyiapkan pelulusan siswa: {err}"))?;
                    for sid in &item.target_ids {
                        stmt.execute(params![item.graduation_year, sid])
                            .map_err(|err| format!("Gagal meluluskan siswa #{sid}: {err}"))?;
                    }
                    graduated_count += item.target_ids.len();
                }
                _ => {}
            }
        }

        let mut updated_academic_year = None;
        if let Some(year) = input.new_academic_year.as_deref() {
            let trimmed = year.trim();
            if !trimmed.is_empty() {
                conn.execute(
                    "UPDATE school_settings
                     SET active_academic_year = $1, updated_at = datetime('now')
                     WHERE id = 1;",
                    [trimmed],
                )
                .map_err(|err| format!("Gagal memperbarui tahun pelajaran aktif: {err}"))?;
                updated_academic_year = Some(trimmed.to_string());
            }
        }

        Ok(BulkPromotionResult {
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
                         address = CASE WHEN trim($8) <> '' THEN $8 ELSE address END,
                         parent_name = CASE WHEN trim($9) <> '' THEN $9 ELSE parent_name END,
                         parent_phone = CASE WHEN trim($10) <> '' THEN $10 ELSE parent_phone END,
                         family_condition = CASE WHEN trim($11) <> '' THEN $11 ELSE family_condition END,
                         is_kip = CASE WHEN $12 <> 0 THEN 1 ELSE is_kip END,
                         risk_flag = CASE WHEN $13 <> 0 THEN 1 ELSE risk_flag END,
                         status = 'active',
                         graduation_year = NULL,
                         updated_at = datetime('now')
                     WHERE id = $14;",
                    params![
                        full_name,
                        gender,
                        class_name,
                        row.grade_level.trim(),
                        row.nis.trim(),
                        row.cohort_year.trim(),
                        row.birth_place_date.trim(),
                        row.address.trim(),
                        row.parent_name.trim(),
                        row.parent_phone.trim(),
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
                        birth_place_date, address, parent_name, parent_phone, family_condition,
                        is_kip, risk_flag, status, graduation_year
                    ) VALUES (
                        $1, $2, $3, $4, $5, $6, $7,
                        $8, $9, $10, $11, $12,
                        $13, $14, 'active', NULL
                    );",
                    params![
                        nisn,
                        row.nis.trim(),
                        full_name,
                        gender,
                        class_name,
                        row.grade_level.trim(),
                        row.cohort_year.trim(),
                        row.birth_place_date.trim(),
                        row.address.trim(),
                        row.parent_name.trim(),
                        row.parent_phone.trim(),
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
    pub sync_to_journal: bool,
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
                location, payload_json, summary, created_at, updated_at
         FROM bk_case_documents
         WHERE id = $1;",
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
                created_at: r.get(9)?,
                updated_at: r.get(10)?,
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
                    location, payload_json, summary, created_at, updated_at
             FROM bk_case_documents
             WHERE ($1 IS NULL OR doc_type = $1)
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
                created_at: r.get(9)?,
                updated_at: r.get(10)?,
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
                     updated_at = datetime('now')
                 WHERE id = $9;",
                params![
                    norm_type,
                    doc_number,
                    student_id,
                    event_date,
                    input.event_time.trim(),
                    input.location.trim(),
                    input.payload_json,
                    summary,
                    existing_id,
                ],
            )
            .map_err(|err| format!("Gagal memperbarui dokumen kasus POP BK: {err}"))?;
        if updated == 0 {
            return Err(format!("Dokumen kasus #{existing_id} tidak ditemukan."));
        }
        existing_id
    } else {
        conn.execute(
            "INSERT INTO bk_case_documents (
                doc_type, document_number, student_id, event_date, event_time,
                location, payload_json, summary, updated_at
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,datetime('now'));",
            params![
                norm_type,
                doc_number,
                student_id,
                event_date,
                input.event_time.trim(),
                input.location.trim(),
                input.payload_json,
                summary,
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
    conn.execute("DELETE FROM bk_case_documents WHERE id = $1;", [id])
        .map_err(|err| format!("Gagal menghapus dokumen kasus POP BK: {err}"))?;
    Ok(())
}

pub fn delete_bk_case_document(db_state: &DbState, id: i64) -> Result<(), String> {
    ensure_db_unlocked(db_state)?;
    let guard = db_state.lock_conn()?;
    let conn = guard.as_ref().ok_or_else(|| "Database masih terkunci.".to_string())?;
    delete_bk_case_document_on_conn(conn, id)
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
                sync_to_journal: true,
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
                sync_to_journal: false,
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
                sync_to_journal: false,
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
                sync_to_journal: true,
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
                sync_to_journal: false,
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
                sync_to_journal: false,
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
                sync_to_journal: true,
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
                    sync_to_journal: false,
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
}
