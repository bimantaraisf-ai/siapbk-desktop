use std::fmt::Write as _;
use std::fs;
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use argon2::{Algorithm, Argon2, Params, Version};
use base64::Engine as _;
use rightkit_db::rusqlite::types::{Value as SqlValue, ValueRef};
use rightkit_db::rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::{Map, Number, Value as JsonValue};
use sha2::{Digest as _, Sha256};
use zeroize::Zeroizing;

const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";
const LEGACY_PIN_PREFIX: &str = "sigurubk-desktop-pin-v1:";
const ENCRYPTED_PIN_MARKER: &str = "encrypted:argon2id";
const CURRENT_DB_SCHEMA_VERSION: u32 = 15;
const INITIAL_SCHEMA_SQL: &str = include_str!("../migrations/001_initial.sql");
pub const MAX_LOGO_BYTES: usize = 512 * 1024;
pub const SYNC_READY_TABLES: &[&str] = &[
    "students",
    "bk_counselors",
    "bk_class_assignments",
    "rpl_documents",
    "bk_journals",
    "bk_case_documents",
    "counseling_records",
    "sociometry_sessions",
    "alumni_tracer",
    "spj_documents",
];

pub fn now_utc_iso() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    crate::backup::format_utc_iso(secs)
}

pub fn generate_uuid_v4() -> Result<String, String> {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).map_err(|_| "Gagal menghasilkan UUIDv4.".to_string())?;
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    Ok(format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
        b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
    ))
}

pub fn soft_delete_row(conn: &Connection, table: &str, id_col: &str, id_val: &str) -> Result<usize, String> {
    if !SYNC_READY_TABLES.contains(&table) && table != "attendance_logs" && table != "behavior_points" {
        return Err(format!("Tabel {table} tidak mendukung soft-delete."));
    }
    let valid_col = matches!(id_col, "id" | "student_id" | "sync_uuid");
    if !valid_col {
        return Err(format!("Kolom kunci {id_col} tidak valid untuk soft-delete."));
    }
    let now = now_utc_iso();
    let sql = format!(
        "UPDATE {table} SET deleted_at = $1, updated_at = $1 WHERE CAST({id_col} AS TEXT) = $2 AND deleted_at IS NULL;"
    );
    conn.execute(&sql, rightkit_db::rusqlite::params![now, id_val])
        .map_err(|err| format!("Gagal melakukan soft-delete pada {table}: {err}"))
}

#[derive(Clone)]
pub struct DbPaths {
    pub db_path: PathBuf,
    pub salt_path: PathBuf,
}

impl DbPaths {
    pub fn from_dir(dir: &Path) -> Self {
        Self {
            db_path: dir.join("sigurubk.db"),
            salt_path: dir.join("sigurubk.salt"),
        }
    }

    pub fn demo_db_path(dir: &Path) -> PathBuf {
        dir.join("demo_sandbox.db")
    }
}

#[derive(Default)]
pub struct DbState {
    conn: Arc<Mutex<Option<Connection>>>,
    demo_mode: Arc<AtomicBool>,
}

impl DbState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn shared_conn(&self) -> Arc<Mutex<Option<Connection>>> {
        Arc::clone(&self.conn)
    }

    pub fn is_demo_mode(&self) -> bool {
        self.demo_mode.load(Ordering::SeqCst)
    }

    pub fn set_demo_mode(&self, enabled: bool) {
        self.demo_mode.store(enabled, Ordering::SeqCst);
    }

    pub fn lock_conn(&self) -> Result<std::sync::MutexGuard<'_, Option<Connection>>, String> {
        self.conn
            .lock()
            .map_err(|_| "Kunci internal database sedang tidak tersedia.".to_string())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbStatusResponse {
    pub initialized: bool,
    pub encrypted: bool,
    pub unlocked: bool,
    pub needs_migration: bool,
    pub has_legacy_pin: bool,
    pub is_demo_mode: bool,
    pub school_name: String,
    pub db_dir: String,
    pub app_version: String,
    pub schema_version: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteResult {
    pub rows_affected: u64,
    pub last_insert_id: i64,
}

struct LegacyInspection {
    has_pin: bool,
    pin_hash: Zeroizing<String>,
    school_name: String,
}

fn temp_sibling(base: &Path, suffix: &str) -> PathBuf {
    let name = base
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("sigurubk");
    base.with_file_name(format!("{name}.{suffix}"))
}

fn validate_pin(pin: &str) -> Result<(), String> {
    if pin.trim().len() < 4 {
        return Err("PIN / sandi keamanan minimal 4 karakter.".to_string());
    }
    Ok(())
}

fn is_plaintext_sqlite(db_path: &Path) -> Result<bool, String> {
    if !db_path.exists() {
        return Ok(false);
    }
    let meta = fs::metadata(db_path)
        .map_err(|_| "Gagal memeriksa metadata file database.".to_string())?;
    if meta.len() < SQLITE_MAGIC.len() as u64 {
        return Ok(false);
    }
    let mut file =
        fs::File::open(db_path).map_err(|_| "Gagal membuka file database untuk pemeriksaan.".to_string())?;
    let mut header = [0u8; 16];
    file.read_exact(&mut header)
        .map_err(|_| "Gagal membaca header database.".to_string())?;
    Ok(&header == SQLITE_MAGIC)
}

fn db_file_initialized(paths: &DbPaths) -> Result<bool, String> {
    if !paths.db_path.exists() {
        return Ok(false);
    }
    let meta = fs::metadata(&paths.db_path)
        .map_err(|_| "Gagal memeriksa ukuran file database.".to_string())?;
    Ok(!(meta.len() == 0 && !paths.salt_path.exists()))
}

fn generate_salt() -> Result<[u8; 16], String> {
    let mut salt = [0u8; 16];
    getrandom::fill(&mut salt)
        .map_err(|_| "Gagal menghasilkan salt acak dari sistem operasi.".to_string())?;
    Ok(salt)
}

fn read_salt(salt_path: &Path) -> Result<[u8; 16], String> {
    if !salt_path.exists() {
        return Err(
            "Berkas salt enkripsi (sigurubk.salt) tidak ditemukan di folder data. Pastikan sigurubk.db dan sigurubk.salt berada bersama."
                .to_string(),
        );
    }
    let bytes = fs::read(salt_path).map_err(|_| "Gagal membaca berkas sigurubk.salt.".to_string())?;
    if bytes.len() != 16 {
        return Err("Format berkas sigurubk.salt tidak valid.".to_string());
    }
    let mut salt = [0u8; 16];
    salt.copy_from_slice(&bytes);
    Ok(salt)
}

fn write_salt_atomic(salt_path: &Path, salt: &[u8; 16]) -> Result<(), String> {
    use std::io::Write as _;

    let tmp_path = temp_sibling(salt_path, "tmp");
    {
        let mut file = fs::File::create(&tmp_path)
            .map_err(|_| "Gagal membuat berkas sementara sigurubk.salt.".to_string())?;
        file.write_all(salt)
            .map_err(|_| "Gagal menulis sigurubk.salt.".to_string())?;
        file.sync_all()
            .map_err(|_| "Gagal menyinkronkan sigurubk.salt ke disk.".to_string())?;
    }
    if salt_path.exists() {
        let bak_path = temp_sibling(salt_path, "bak");
        let _ = fs::remove_file(&bak_path);
        fs::rename(salt_path, &bak_path)
            .map_err(|_| "Gagal mengganti berkas sigurubk.salt lama.".to_string())?;
        if let Err(err) = fs::rename(&tmp_path, salt_path) {
            let _ = fs::rename(&bak_path, salt_path);
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("Gagal menyimpan sigurubk.salt baru: {err}"));
        }
        let _ = fs::remove_file(&bak_path);
    } else {
        fs::rename(&tmp_path, salt_path).map_err(|_| "Gagal menyimpan sigurubk.salt.".to_string())?;
    }
    Ok(())
}

fn derive_key_hex(pin: &str, salt: &[u8; 16]) -> Result<Zeroizing<String>, String> {
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, Params::default());
    let mut raw_key = Zeroizing::new([0u8; 32]);
    argon2
        .hash_password_into(pin.as_bytes(), salt, raw_key.as_mut())
        .map_err(|_| "Gagal menurunkan kunci enkripsi Argon2id.".to_string())?;

    let mut hex_key = Zeroizing::new(String::with_capacity(64));
    for byte in raw_key.iter() {
        let _ = write!(&mut *hex_key, "{byte:02x}");
    }
    Ok(hex_key)
}

fn apply_key_pragma(conn: &Connection, pragma_name: &str, hex_key: &str) -> Result<(), String> {
    let stmt = Zeroizing::new(format!("PRAGMA {pragma_name} = \"x'{hex_key}'\";"));
    conn.execute_batch(&stmt)
        .map_err(|_| "Gagal menerapkan kunci enkripsi SQLCipher.".to_string())
}

fn verify_hex_key_opens(db_path: &Path, hex_key: &str) -> Result<bool, String> {
    let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| "Gagal membuka database terenkripsi.".to_string())?;
    apply_key_pragma(&conn, "key", hex_key)?;
    let readable = conn
        .query_row("SELECT count(*) FROM sqlite_master;", [], |r| r.get::<_, i64>(0))
        .is_ok();
    Ok(readable)
}

pub fn sha256_hex_str(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    let mut hex = String::with_capacity(64);
    for byte in digest {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

fn legacy_pin_digest(pin: &str) -> Zeroizing<String> {
    let mut input = Zeroizing::new(String::with_capacity(LEGACY_PIN_PREFIX.len() + pin.len()));
    input.push_str(LEGACY_PIN_PREFIX);
    input.push_str(pin);
    Zeroizing::new(sha256_hex_str(&input))
}

pub fn constant_time_eq_bytes(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn inspect_legacy_plaintext(db_path: &Path) -> Result<LegacyInspection, String> {
    let conn = Connection::open(db_path)
        .map_err(|_| "Gagal membaca metadata database lama.".to_string())?;
    let has_settings_table: bool = conn
        .query_row(
            "SELECT count(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'school_settings';",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);

    if !has_settings_table {
        return Ok(LegacyInspection {
            has_pin: false,
            pin_hash: Zeroizing::new(String::new()),
            school_name: String::new(),
        });
    }

    let row = conn.query_row(
        "SELECT school_name, pin_hash FROM school_settings WHERE id = 1 LIMIT 1;",
        [],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    );

    match row {
        Ok((school_name, pin_hash)) => {
            let trimmed = pin_hash.trim().to_string();
            let has_pin = !trimmed.is_empty();
            Ok(LegacyInspection {
                has_pin,
                pin_hash: Zeroizing::new(trimmed),
                school_name,
            })
        }
        Err(_) => Ok(LegacyInspection {
            has_pin: false,
            pin_hash: Zeroizing::new(String::new()),
            school_name: String::new(),
        }),
    }
}

fn cleanup_temp_artifacts(paths: &DbPaths) {
    for suffix in ["enc.tmp", "plain.bak", "old.tmp", "fresh.tmp"] {
        let _ = fs::remove_file(temp_sibling(&paths.db_path, suffix));
    }
    let _ = fs::remove_file(temp_sibling(&paths.salt_path, "tmp"));
    let _ = fs::remove_file(temp_sibling(&paths.salt_path, "bak"));
}

fn cleanup_plaintext_sidecars(db_path: &Path) {
    let base = db_path.to_string_lossy();
    for ext in ["-wal", "-shm", "-journal"] {
        let _ = fs::remove_file(PathBuf::from(format!("{base}{ext}")));
    }
}

fn mark_encrypted_pin_if_settings_exist(conn: &Connection) {
    let has_settings: bool = conn
        .query_row(
            "SELECT count(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'school_settings';",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);
    if has_settings {
        let _ = conn.execute(
            "UPDATE school_settings SET pin_hash = ?1 WHERE id = 1;",
            [ENCRYPTED_PIN_MARKER],
        );
    }
}

fn ensure_column(conn: &Connection, table: &str, col: &str, alter_sql: &str) -> Result<(), String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({table});"))
        .map_err(|err| format!("Gagal memeriksa struktur tabel {table}: {err}"))?;
    let mut exists = false;
    let mut rows = stmt
        .query([])
        .map_err(|err| format!("Gagal membaca daftar kolom tabel {table}: {err}"))?;
    while let Some(row) = rows
        .next()
        .map_err(|err| format!("Gagal memindai kolom tabel {table}: {err}"))?
    {
        let name: String = row.get(1).unwrap_or_default();
        if name == col {
            exists = true;
            break;
        }
    }
    if !exists {
        conn.execute(alter_sql, [])
            .map_err(|err| format!("Gagal memperbarui kolom {col} pada tabel {table}: {err}"))?;
    }
    Ok(())
}

pub fn ensure_schema_columns(conn: &Connection) -> Result<(), String> {
    let migrations = [
        ("akpd_questions", "package_key", "ALTER TABLE akpd_questions ADD COLUMN package_key TEXT NOT NULL DEFAULT '';"),
        ("akpd_questions", "grade_level", "ALTER TABLE akpd_questions ADD COLUMN grade_level TEXT NOT NULL DEFAULT '';"),
        ("akpd_responses", "package_key", "ALTER TABLE akpd_responses ADD COLUMN package_key TEXT NOT NULL DEFAULT '';"),
        ("sociometry_sessions", "weighting_mode", "ALTER TABLE sociometry_sessions ADD COLUMN weighting_mode TEXT NOT NULL DEFAULT 'equal';"),
        ("sociometry_sessions", "negative_enabled", "ALTER TABLE sociometry_sessions ADD COLUMN negative_enabled INTEGER NOT NULL DEFAULT 0;"),
        ("sociometry_sessions", "negative_criteria", "ALTER TABLE sociometry_sessions ADD COLUMN negative_criteria TEXT NOT NULL DEFAULT '';"),
        ("sociometry_sessions", "max_negative", "ALTER TABLE sociometry_sessions ADD COLUMN max_negative INTEGER NOT NULL DEFAULT 1;"),
        ("school_settings", "confirm_student_delete", "ALTER TABLE school_settings ADD COLUMN confirm_student_delete INTEGER NOT NULL DEFAULT 1;"),
        ("school_settings", "hide_sidebar_donation", "ALTER TABLE school_settings ADD COLUMN hide_sidebar_donation INTEGER NOT NULL DEFAULT 0;"),
        ("school_settings", "active_academic_year", "ALTER TABLE school_settings ADD COLUMN active_academic_year TEXT NOT NULL DEFAULT '2025/2026';"),
        ("students", "nis", "ALTER TABLE students ADD COLUMN nis TEXT NOT NULL DEFAULT '';"),
        ("students", "cohort_year", "ALTER TABLE students ADD COLUMN cohort_year TEXT NOT NULL DEFAULT '';"),
        ("students", "graduation_year", "ALTER TABLE students ADD COLUMN graduation_year TEXT;"),
        ("students", "intervention_status", "ALTER TABLE students ADD COLUMN intervention_status TEXT NOT NULL DEFAULT 'none';"),
        ("students", "intervention_updated_at", "ALTER TABLE students ADD COLUMN intervention_updated_at TEXT NOT NULL DEFAULT '';"),
        ("students", "updated_at", "ALTER TABLE students ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';"),
        ("student_inbox", "nisn", "ALTER TABLE student_inbox ADD COLUMN nisn TEXT NOT NULL DEFAULT '';"),
        ("student_inbox", "nis", "ALTER TABLE student_inbox ADD COLUMN nis TEXT NOT NULL DEFAULT '';"),
        ("student_inbox", "urgency", "ALTER TABLE student_inbox ADD COLUMN urgency TEXT NOT NULL DEFAULT 'Sedang';"),
        ("student_inbox", "contact", "ALTER TABLE student_inbox ADD COLUMN contact TEXT NOT NULL DEFAULT '';"),
        ("student_inbox", "reported_at", "ALTER TABLE student_inbox ADD COLUMN reported_at TEXT NOT NULL DEFAULT '';"),
        ("students", "synced_at", "ALTER TABLE students ADD COLUMN synced_at TEXT NOT NULL DEFAULT '';"),
        ("akpd_responses", "synced_at", "ALTER TABLE akpd_responses ADD COLUMN synced_at TEXT NOT NULL DEFAULT '';"),
        ("sociometry_sessions", "synced_at", "ALTER TABLE sociometry_sessions ADD COLUMN synced_at TEXT NOT NULL DEFAULT '';"),
        ("other_assessments", "synced_at", "ALTER TABLE other_assessments ADD COLUMN synced_at TEXT NOT NULL DEFAULT '';"),
        ("counseling_records", "synced_at", "ALTER TABLE counseling_records ADD COLUMN synced_at TEXT NOT NULL DEFAULT '';"),
        ("student_inbox", "synced_at", "ALTER TABLE student_inbox ADD COLUMN synced_at TEXT NOT NULL DEFAULT '';"),
        ("behavior_logs", "synced_at", "ALTER TABLE behavior_logs ADD COLUMN synced_at TEXT NOT NULL DEFAULT '';"),
        ("home_visits", "synced_at", "ALTER TABLE home_visits ADD COLUMN synced_at TEXT NOT NULL DEFAULT '';"),
        ("guest_book", "synced_at", "ALTER TABLE guest_book ADD COLUMN synced_at TEXT NOT NULL DEFAULT '';"),
        ("generated_letters", "synced_at", "ALTER TABLE generated_letters ADD COLUMN synced_at TEXT NOT NULL DEFAULT '';"),
        ("counseling_records", "updated_at", "ALTER TABLE counseling_records ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';"),
        ("student_inbox", "updated_at", "ALTER TABLE student_inbox ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';"),
        ("behavior_logs", "updated_at", "ALTER TABLE behavior_logs ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';"),
        ("home_visits", "updated_at", "ALTER TABLE home_visits ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';"),
        ("guest_book", "updated_at", "ALTER TABLE guest_book ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';"),
        ("generated_letters", "updated_at", "ALTER TABLE generated_letters ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "komponen_pop", "ALTER TABLE rpl_documents ADD COLUMN komponen_pop TEXT NOT NULL DEFAULT 'Layanan Dasar';"),
        ("rpl_documents", "status", "ALTER TABLE rpl_documents ADD COLUMN status TEXT NOT NULL DEFAULT 'draft';"),
        ("rpl_documents", "tanggal_rencana", "ALTER TABLE rpl_documents ADD COLUMN tanggal_rencana TEXT;"),
        ("rpl_documents", "waktu_mulai", "ALTER TABLE rpl_documents ADD COLUMN waktu_mulai TEXT;"),
        ("rpl_documents", "waktu_selesai", "ALTER TABLE rpl_documents ADD COLUMN waktu_selesai TEXT;"),
        ("rpl_documents", "tanggal_realisasi", "ALTER TABLE rpl_documents ADD COLUMN tanggal_realisasi TEXT;"),
        ("rpl_documents", "catatan_evaluasi", "ALTER TABLE rpl_documents ADD COLUMN catatan_evaluasi TEXT;"),
        ("rpl_documents", "google_event_id", "ALTER TABLE rpl_documents ADD COLUMN google_event_id TEXT;"),
        ("rpl_documents", "last_synced_at", "ALTER TABLE rpl_documents ADD COLUMN last_synced_at TEXT;"),
        ("rpl_documents", "satuan_pendidikan", "ALTER TABLE rpl_documents ADD COLUMN satuan_pendidikan TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "kelas_semester", "ALTER TABLE rpl_documents ADD COLUMN kelas_semester TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "jenis_layanan", "ALTER TABLE rpl_documents ADD COLUMN jenis_layanan TEXT NOT NULL DEFAULT 'Bimbingan Klasikal';"),
        ("rpl_documents", "alokasi_waktu", "ALTER TABLE rpl_documents ADD COLUMN alokasi_waktu TEXT NOT NULL DEFAULT '2 JP x @ 45 Menit';"),
        ("rpl_documents", "tanggal_pelaksanaan", "ALTER TABLE rpl_documents ADD COLUMN tanggal_pelaksanaan TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "status_pelaksanaan", "ALTER TABLE rpl_documents ADD COLUMN status_pelaksanaan TEXT NOT NULL DEFAULT 'Rencana';"),
        ("rpl_documents", "identifikasi_layanan", "ALTER TABLE rpl_documents ADD COLUMN identifikasi_layanan TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "dimensi_profil_lulusan", "ALTER TABLE rpl_documents ADD COLUMN dimensi_profil_lulusan TEXT NOT NULL DEFAULT '[]';"),
        ("rpl_documents", "capaian_layanan", "ALTER TABLE rpl_documents ADD COLUMN capaian_layanan TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "tujuan_umum", "ALTER TABLE rpl_documents ADD COLUMN tujuan_umum TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "tujuan_khusus", "ALTER TABLE rpl_documents ADD COLUMN tujuan_khusus TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "praktik_pedagogis", "ALTER TABLE rpl_documents ADD COLUMN praktik_pedagogis TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "mitra_layanan", "ALTER TABLE rpl_documents ADD COLUMN mitra_layanan TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "lingkungan_ruang_fisik", "ALTER TABLE rpl_documents ADD COLUMN lingkungan_ruang_fisik TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "lingkungan_ruang_virtual", "ALTER TABLE rpl_documents ADD COLUMN lingkungan_ruang_virtual TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "lingkungan_budaya_belajar", "ALTER TABLE rpl_documents ADD COLUMN lingkungan_budaya_belajar TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "pemanfaatan_digital", "ALTER TABLE rpl_documents ADD COLUMN pemanfaatan_digital TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "kegiatan_awal", "ALTER TABLE rpl_documents ADD COLUMN kegiatan_awal TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "inti_memahami", "ALTER TABLE rpl_documents ADD COLUMN inti_memahami TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "inti_mengaplikasi", "ALTER TABLE rpl_documents ADD COLUMN inti_mengaplikasi TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "inti_merefleksi", "ALTER TABLE rpl_documents ADD COLUMN inti_merefleksi TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "kegiatan_penutup", "ALTER TABLE rpl_documents ADD COLUMN kegiatan_penutup TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "asesmen_proses", "ALTER TABLE rpl_documents ADD COLUMN asesmen_proses TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "asesmen_hasil", "ALTER TABLE rpl_documents ADD COLUMN asesmen_hasil TEXT NOT NULL DEFAULT '';"),
        ("rpl_documents", "catatan_tindak_lanjut", "ALTER TABLE rpl_documents ADD COLUMN catatan_tindak_lanjut TEXT NOT NULL DEFAULT '';"),
        ("bk_journals", "jumlah_laki", "ALTER TABLE bk_journals ADD COLUMN jumlah_laki INTEGER NOT NULL DEFAULT 0;"),
        ("bk_journals", "jumlah_perempuan", "ALTER TABLE bk_journals ADD COLUMN jumlah_perempuan INTEGER NOT NULL DEFAULT 0;"),
        ("calendar_events", "external_uid", "ALTER TABLE calendar_events ADD COLUMN external_uid TEXT NOT NULL DEFAULT '';"),
        ("calendar_integrations", "credential_url", "ALTER TABLE calendar_integrations ADD COLUMN credential_url TEXT NOT NULL DEFAULT '';"),
        ("calendar_integrations", "credential_json", "ALTER TABLE calendar_integrations ADD COLUMN credential_json TEXT NOT NULL DEFAULT '';"),
        ("calendar_integrations", "client_id", "ALTER TABLE calendar_integrations ADD COLUMN client_id TEXT NOT NULL DEFAULT '';"),
        ("calendar_integrations", "client_secret", "ALTER TABLE calendar_integrations ADD COLUMN client_secret TEXT NOT NULL DEFAULT '';"),
        ("calendar_integrations", "calendar_id", "ALTER TABLE calendar_integrations ADD COLUMN calendar_id TEXT NOT NULL DEFAULT 'primary';"),
        ("calendar_integrations", "oauth_tokens_enc", "ALTER TABLE calendar_integrations ADD COLUMN oauth_tokens_enc TEXT NOT NULL DEFAULT '';"),
        ("calendar_integrations", "account_email", "ALTER TABLE calendar_integrations ADD COLUMN account_email TEXT NOT NULL DEFAULT '';"),
        ("calendar_integrations", "connected", "ALTER TABLE calendar_integrations ADD COLUMN connected INTEGER NOT NULL DEFAULT 0;"),
        ("rpl_documents", "counselor_id", "ALTER TABLE rpl_documents ADD COLUMN counselor_id TEXT;"),
        ("bk_journals", "counselor_id", "ALTER TABLE bk_journals ADD COLUMN counselor_id TEXT;"),
        ("bk_case_documents", "counselor_id", "ALTER TABLE bk_case_documents ADD COLUMN counselor_id TEXT;"),
        ("counseling_records", "counselor_id", "ALTER TABLE counseling_records ADD COLUMN counselor_id TEXT;"),
        ("school_settings", "institution_header_line1", "ALTER TABLE school_settings ADD COLUMN institution_header_line1 TEXT NOT NULL DEFAULT '';"),
        ("school_settings", "institution_header_line2", "ALTER TABLE school_settings ADD COLUMN institution_header_line2 TEXT NOT NULL DEFAULT '';"),
        ("school_settings", "school_phone", "ALTER TABLE school_settings ADD COLUMN school_phone TEXT NOT NULL DEFAULT '';"),
        ("school_settings", "school_email", "ALTER TABLE school_settings ADD COLUMN school_email TEXT NOT NULL DEFAULT '';"),
        ("school_settings", "school_website", "ALTER TABLE school_settings ADD COLUMN school_website TEXT NOT NULL DEFAULT '';"),
        ("school_settings", "logo_left_data_url", "ALTER TABLE school_settings ADD COLUMN logo_left_data_url TEXT NOT NULL DEFAULT '';"),
        ("school_settings", "logo_right_data_url", "ALTER TABLE school_settings ADD COLUMN logo_right_data_url TEXT NOT NULL DEFAULT '';"),
        ("sociometry_sessions", "title", "ALTER TABLE sociometry_sessions ADD COLUMN title TEXT NOT NULL DEFAULT '';"),
        ("sociometry_sessions", "criterion", "ALTER TABLE sociometry_sessions ADD COLUMN criterion TEXT NOT NULL DEFAULT '';"),
        ("sociometry_sessions", "session_date", "ALTER TABLE sociometry_sessions ADD COLUMN session_date TEXT NOT NULL DEFAULT '';"),
        ("sociometry_sessions", "counselor_id", "ALTER TABLE sociometry_sessions ADD COLUMN counselor_id TEXT;"),
        ("students", "birth_place", "ALTER TABLE students ADD COLUMN birth_place TEXT NOT NULL DEFAULT '';"),
        ("students", "birth_date", "ALTER TABLE students ADD COLUMN birth_date TEXT NOT NULL DEFAULT '';"),
        ("students", "father_or_guardian_name", "ALTER TABLE students ADD COLUMN father_or_guardian_name TEXT NOT NULL DEFAULT '';"),
        ("students", "mother_name", "ALTER TABLE students ADD COLUMN mother_name TEXT NOT NULL DEFAULT '';"),
        ("students", "father_or_guardian_wa", "ALTER TABLE students ADD COLUMN father_or_guardian_wa TEXT NOT NULL DEFAULT '';"),
        ("students", "mother_wa", "ALTER TABLE students ADD COLUMN mother_wa TEXT NOT NULL DEFAULT '';"),
        ("students", "parent_status", "ALTER TABLE students ADD COLUMN parent_status TEXT NOT NULL DEFAULT '';"),
        ("students", "living_with", "ALTER TABLE students ADD COLUMN living_with TEXT NOT NULL DEFAULT '';"),
        ("bk_case_documents", "share_with_parent", "ALTER TABLE bk_case_documents ADD COLUMN share_with_parent INTEGER NOT NULL DEFAULT 0;"),
    ];
    for (table, col, sql) in migrations {
        ensure_column(conn, table, col, sql)?;
    }
    conn.execute("INSERT OR IGNORE INTO calendar_integrations (id) VALUES (1);", [])
        .map_err(|err| format!("Gagal menyiapkan integrasi kalender bawaan: {err}"))?;
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_students_status ON students(status, class_name);
         CREATE INDEX IF NOT EXISTS idx_rpl_status ON rpl_documents(status, tanggal_rencana);
         CREATE INDEX IF NOT EXISTS idx_bk_journals_tanggal ON bk_journals(tanggal);
         CREATE UNIQUE INDEX IF NOT EXISTS idx_bk_journals_source ON bk_journals(source_type, source_id) WHERE trim(source_type) <> '' AND source_type <> 'manual' AND source_id IS NOT NULL;
         CREATE INDEX IF NOT EXISTS idx_bk_evaluations_rpl ON bk_evaluations(rpl_id, tanggal_evaluasi);
         CREATE INDEX IF NOT EXISTS idx_calendar_events_start ON calendar_events(start_at);
         CREATE INDEX IF NOT EXISTS idx_calendar_events_source ON calendar_events(source_table, source_id);
         CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_events_external_uid ON calendar_events(external_uid) WHERE trim(external_uid) <> '';
         CREATE INDEX IF NOT EXISTS idx_bk_case_docs_type_date ON bk_case_documents(doc_type, event_date);
         CREATE INDEX IF NOT EXISTS idx_bk_case_docs_student ON bk_case_documents(student_id, doc_type);
         CREATE UNIQUE INDEX IF NOT EXISTS idx_bk_case_docs_number ON bk_case_documents(document_number) WHERE trim(document_number) <> '';
         CREATE INDEX IF NOT EXISTS idx_bk_class_assignments_counselor ON bk_class_assignments(counselor_id, academic_year);
         CREATE INDEX IF NOT EXISTS idx_sociometry_choices_session ON sociometry_choices(session_id, choice_type);
         CREATE TABLE IF NOT EXISTS student_promotion_batches (
             id TEXT PRIMARY KEY,
             action_type TEXT NOT NULL CHECK (action_type IN ('promote', 'graduate')),
             academic_year_before TEXT NOT NULL DEFAULT '',
             academic_year_after TEXT NOT NULL DEFAULT '',
             summary_label TEXT NOT NULL DEFAULT '',
             affected_count INTEGER NOT NULL DEFAULT 0,
             created_at TEXT NOT NULL DEFAULT (datetime('now')),
             rolled_back_at TEXT
         );
         CREATE TABLE IF NOT EXISTS student_promotion_snapshots (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             batch_id TEXT NOT NULL REFERENCES student_promotion_batches(id) ON DELETE CASCADE,
             student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
             previous_class TEXT NOT NULL DEFAULT '',
             previous_grade_level TEXT NOT NULL DEFAULT '',
             previous_status TEXT NOT NULL DEFAULT 'active',
             previous_academic_year TEXT NOT NULL DEFAULT '',
             previous_graduation_year TEXT,
             new_class TEXT NOT NULL DEFAULT '',
             new_status TEXT NOT NULL DEFAULT 'active',
             new_graduation_year TEXT,
             previous_portal_active INTEGER
         );
         CREATE INDEX IF NOT EXISTS idx_promotion_snapshots_batch ON student_promotion_snapshots(batch_id);
         CREATE INDEX IF NOT EXISTS idx_promotion_snapshots_student ON student_promotion_snapshots(student_id, id DESC);",
    )
    .map_err(|err| format!("Gagal membuat indeks skema database: {err}"))?;
    let current_ver: u32 = conn
        .query_row("PRAGMA user_version;", [], |r| r.get(0))
        .unwrap_or(0);
    if current_ver < 7 {
        backfill_rpl_v7(conn)?;
    }
    if current_ver < 8 {
        backfill_rpl_v8(conn)?;
    }
    if current_ver < 9 {
        backfill_students_v9(conn)?;
    }
    if current_ver < 11 {
        ensure_default_counselor_if_empty_on_conn(conn)?;
    }
    if current_ver < 12 {
        backfill_tahap4_v12(conn)?;
    }
    backfill_students_v15(conn)?;
    ensure_sync_ready_schema(conn)?;
    if current_ver < CURRENT_DB_SCHEMA_VERSION {
        conn.execute_batch(&format!("PRAGMA user_version = {CURRENT_DB_SCHEMA_VERSION};"))
            .map_err(|err| format!("Gagal memperbarui versi skema database: {err}"))?;
    }
    Ok(())
}

pub(crate) fn deduplicate_attendance_logs_on_conn(conn: &Connection) -> Result<usize, String> {
    let mut removed = 0usize;
    for partition_col in ["student_id", "student_uuid"] {
        let sql = format!(
            "DELETE FROM attendance_logs
             WHERE rowid NOT IN (
                 SELECT keep_rowid FROM (
                     SELECT rowid AS keep_rowid,
                            ROW_NUMBER() OVER (
                                PARTITION BY {partition_col}, log_date
                                ORDER BY CASE WHEN deleted_at IS NULL THEN 0 ELSE 1 END ASC,
                                         updated_at DESC,
                                         rowid DESC
                            ) AS rn
                     FROM attendance_logs
                 )
                 WHERE rn = 1
             );"
        );
        removed += conn
            .execute(&sql, [])
            .map_err(|err| format!("Gagal membersihkan duplikasi absensi ({partition_col}): {err}"))?;
    }
    Ok(removed)
}

fn ensure_sync_ready_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS attendance_logs (
            id TEXT PRIMARY KEY,
            student_id INTEGER NOT NULL,
            student_uuid TEXT NOT NULL,
            academic_year TEXT NOT NULL,
            log_date TEXT NOT NULL,
            check_in_time TEXT,
            status TEXT NOT NULL CHECK (status IN ('hadir', 'terlambat', 'izin', 'sakit', 'alpa')),
            recorded_by_counselor_id TEXT,
            recorded_by_device TEXT NOT NULL DEFAULT 'desktop',
            notes TEXT,
            updated_at TEXT NOT NULL,
            deleted_at TEXT,
            UNIQUE(student_uuid, log_date)
        );
        CREATE INDEX IF NOT EXISTS idx_attendance_logs_date ON attendance_logs(log_date, academic_year);
        CREATE INDEX IF NOT EXISTS idx_attendance_logs_student ON attendance_logs(student_id, deleted_at);",
    )
    .map_err(|err| format!("Gagal menyiapkan skema tabel sinkronisasi: {err}"))?;
    deduplicate_attendance_logs_on_conn(conn)?;
    conn.execute_batch(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_logs_unique_student_uuid_date ON attendance_logs(student_uuid, log_date);
         CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_logs_unique_student_id_date ON attendance_logs(student_id, log_date);

        CREATE TABLE IF NOT EXISTS behavior_points (
            id TEXT PRIMARY KEY,
            student_id INTEGER NOT NULL,
            student_uuid TEXT NOT NULL,
            academic_year TEXT NOT NULL,
            occurred_at TEXT NOT NULL,
            category TEXT NOT NULL CHECK (category IN ('pelanggaran', 'prestasi')),
            title TEXT NOT NULL,
            points INTEGER NOT NULL,
            notes TEXT,
            recorded_by_counselor_id TEXT,
            recorded_by_device TEXT NOT NULL DEFAULT 'desktop',
            share_with_parent INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL,
            deleted_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_behavior_points_student ON behavior_points(student_id, academic_year, deleted_at);
        CREATE INDEX IF NOT EXISTS idx_behavior_points_occurred ON behavior_points(occurred_at, category);

        CREATE TABLE IF NOT EXISTS paired_devices (
            device_id TEXT PRIMARY KEY,
            device_name TEXT NOT NULL,
            device_type TEXT NOT NULL DEFAULT 'mobile' CHECK (device_type IN ('desktop', 'mobile')),
            role TEXT NOT NULL CHECK (role IN ('coordinator', 'counselor', 'piket')),
            counselor_id TEXT,
            device_secret_hash TEXT NOT NULL,
            is_revoked INTEGER NOT NULL DEFAULT 0,
            last_sync_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_paired_devices_role ON paired_devices(role, is_revoked);

        CREATE TABLE IF NOT EXISTS parent_portal_access (
            student_id INTEGER PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
            student_uuid TEXT NOT NULL UNIQUE,
            portal_token TEXT NOT NULL UNIQUE,
            portal_token_hash TEXT NOT NULL UNIQUE,
            token_prefix TEXT NOT NULL,
            access_pin TEXT NOT NULL,
            access_pin_salt TEXT NOT NULL,
            access_pin_hash TEXT NOT NULL,
            token_version INTEGER NOT NULL DEFAULT 1,
            is_active INTEGER NOT NULL DEFAULT 1,
            shared_parent_note TEXT,
            share_parent_note INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_parent_portal_active ON parent_portal_access(is_active, student_uuid);

        CREATE TABLE IF NOT EXISTS pro_sync_config (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            api_base_url TEXT NOT NULL DEFAULT 'https://sigurubk-api.bimantara-isf.workers.dev',
            school_id TEXT,
            npsn TEXT,
            school_code TEXT,
            school_name TEXT,
            device_id TEXT,
            device_name TEXT,
            role TEXT CHECK (role IS NULL OR role IN ('coordinator', 'counselor')),
            plan TEXT,
            license_status TEXT NOT NULL DEFAULT 'free' CHECK (license_status IN ('free', 'active', 'grace', 'expired', 'suspended')),
            expires_at TEXT,
            device_jwt_dpapi TEXT,
            e2ee_key_dpapi TEXT,
            last_push_at TEXT,
            last_pull_at TEXT,
            last_sync_summary_json TEXT,
            updated_at TEXT NOT NULL
        );",
    )
    .map_err(|err| format!("Gagal membuat tabel absensi dan poin perilaku: {err}"))?;

    let now = now_utc_iso();
    conn.execute(
        "INSERT OR IGNORE INTO pro_sync_config (id, updated_at) VALUES (1, $1);",
        [&now],
    )
    .map_err(|err| format!("Gagal menyiapkan konfigurasi Pro Sync bawaan: {err}"))?;
    for table in SYNC_READY_TABLES {
        ensure_column(
            conn,
            table,
            "sync_uuid",
            &format!("ALTER TABLE {table} ADD COLUMN sync_uuid TEXT;"),
        )?;
        ensure_column(
            conn,
            table,
            "updated_at",
            &format!("ALTER TABLE {table} ADD COLUMN updated_at TEXT;"),
        )?;
        ensure_column(
            conn,
            table,
            "deleted_at",
            &format!("ALTER TABLE {table} ADD COLUMN deleted_at TEXT;"),
        )?;

        conn.execute(
            &format!(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_{table}_sync_uuid
                 ON {table}(sync_uuid) WHERE sync_uuid IS NOT NULL;"
            ),
            [],
        )
        .map_err(|err| format!("Gagal membuat indeks sync_uuid untuk {table}: {err}"))?;

        let mut stmt = conn
            .prepare(&format!(
                "SELECT rowid FROM {table} WHERE sync_uuid IS NULL OR trim(sync_uuid) = '';"
            ))
            .map_err(|err| format!("Gagal memindai sync_uuid kosong pada {table}: {err}"))?;
        let rowids: Vec<i64> = stmt
            .query_map([], |r| r.get(0))
            .map_err(|err| format!("Gagal membaca rowid pada {table}: {err}"))?
            .filter_map(Result::ok)
            .collect();
        drop(stmt);

        if !rowids.is_empty() {
            let mut upd = conn
                .prepare(&format!("UPDATE {table} SET sync_uuid = $1 WHERE rowid = $2;"))
                .map_err(|err| format!("Gagal menyiapkan backfill sync_uuid pada {table}: {err}"))?;
            for rid in rowids {
                let uuid = generate_uuid_v4()?;
                upd.execute(rightkit_db::rusqlite::params![uuid, rid])
                    .map_err(|err| format!("Gagal mengisi sync_uuid pada {table}: {err}"))?;
            }
        }

        conn.execute(
            &format!(
                "UPDATE {table} SET updated_at = $1
                 WHERE updated_at IS NULL OR trim(updated_at) = '';"
            ),
            [&now],
        )
        .map_err(|err| format!("Gagal mengisi updated_at pada {table}: {err}"))?;
    }
    Ok(())
}

fn map_legacy_pop_component(raw: &str) -> &'static str {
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

fn backfill_rpl_v7(conn: &Connection) -> Result<(), String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, service_component, evaluation_json, status, tanggal_rencana, catatan_evaluasi, komponen_pop
             FROM rpl_documents;",
        )
        .map_err(|err| format!("Gagal memindai data RPL lama untuk migrasi v7: {err}"))?;
    let mut rows = stmt
        .query([])
        .map_err(|err| format!("Gagal membaca data RPL lama untuk migrasi v7: {err}"))?;
    let mut updates: Vec<(i64, &'static str, &'static str, Option<String>)> = Vec::new();
    while let Some(row) = rows
        .next()
        .map_err(|err| format!("Gagal menelusuri data RPL lama: {err}"))?
    {
        let id: i64 = row.get(0).unwrap_or(0);
        let svc_comp: String = row.get(1).unwrap_or_default();
        let eval_raw: String = row.get(2).unwrap_or_default();
        let cur_status: String = row.get(3).unwrap_or_else(|_| "draft".to_string());
        let plan_date: Option<String> = row.get(4).ok().flatten();
        let cur_notes: Option<String> = row.get(5).ok().flatten();
        let cur_pop: String = row.get(6).unwrap_or_default();

        let target_pop = if !cur_pop.trim().is_empty() && cur_pop != "Layanan Dasar" {
            map_legacy_pop_component(&cur_pop)
        } else {
            map_legacy_pop_component(&svc_comp)
        };
        let eval_json = serde_json::from_str::<JsonValue>(&eval_raw).ok();
        let legacy_status = eval_json
            .as_ref()
            .and_then(|v| v.get("status"))
            .and_then(JsonValue::as_str)
            .unwrap_or("");

        let target_status = if cur_status != "draft" && !cur_status.trim().is_empty() {
            match cur_status.trim() {
                "terjadwal" => "terjadwal",
                "terlaksana" => "terlaksana",
                "tertunda" => "tertunda",
                _ => "draft",
            }
        } else if legacy_status.eq_ignore_ascii_case("Terlaksana") {
            "terlaksana"
        } else if legacy_status.eq_ignore_ascii_case("Perlu Perbaikan") {
            "tertunda"
        } else if plan_date.as_deref().is_some_and(|d| !d.trim().is_empty()) {
            "terjadwal"
        } else {
            "draft"
        };

        let target_notes = if cur_notes.as_deref().is_some_and(|n| !n.trim().is_empty()) {
            None
        } else {
            eval_json.as_ref().and_then(|v| {
                let rev = v.get("revisionNote").and_then(JsonValue::as_str).unwrap_or("").trim();
                if !rev.is_empty() {
                    Some(rev.to_string())
                } else {
                    None
                }
            })
        };

        updates.push((id, target_pop, target_status, target_notes));
    }
    drop(rows);
    drop(stmt);

    for (id, pop, st, notes) in updates {
        conn.execute(
            "UPDATE rpl_documents
             SET komponen_pop = $1,
                 status = $2,
                 catatan_evaluasi = COALESCE($3, catatan_evaluasi)
             WHERE id = $4;",
            rightkit_db::rusqlite::params![pop, st, notes, id],
        )
        .map_err(|err| format!("Gagal memperbarui metadata RPL pada migrasi v7: {err}"))?;
    }
    Ok(())
}

fn non_empty_or(primary: &str, fallback: &str) -> String {
    let t = primary.trim();
    if !t.is_empty() {
        t.to_string()
    } else {
        fallback.trim().to_string()
    }
}

fn backfill_rpl_v8(conn: &Connection) -> Result<(), String> {
    let school_name = inspect_school_name(conn);
    let mut stmt = conn
        .prepare(
            "SELECT id, semester, target_class, service_component, komponen_pop, skkpd_goal,
                    purpose, method, media, steps_json, evaluation_json, status,
                    tanggal_rencana, tanggal_realisasi, catatan_evaluasi,
                    satuan_pendidikan, kelas_semester, jenis_layanan, alokasi_waktu,
                    tanggal_pelaksanaan, status_pelaksanaan, capaian_layanan, tujuan_umum,
                    praktik_pedagogis, kegiatan_awal, inti_memahami, kegiatan_penutup,
                    asesmen_proses, asesmen_hasil, catatan_tindak_lanjut, dimensi_profil_lulusan
             FROM rpl_documents;",
        )
        .map_err(|err| format!("Gagal memindai data RPL lama untuk migrasi v8 Deep Learning: {err}"))?;

    struct V8Update {
        id: i64,
        satuan_pendidikan: String,
        kelas_semester: String,
        jenis_layanan: String,
        alokasi_waktu: String,
        tanggal_pelaksanaan: String,
        status_pelaksanaan: String,
        capaian_layanan: String,
        tujuan_umum: String,
        praktik_pedagogis: String,
        kegiatan_awal: String,
        inti_memahami: String,
        kegiatan_penutup: String,
        asesmen_proses: String,
        asesmen_hasil: String,
        catatan_tindak_lanjut: String,
        dimensi_profil_lulusan: String,
    }

    let mut rows = stmt
        .query([])
        .map_err(|err| format!("Gagal membaca data RPL untuk migrasi v8: {err}"))?;
    let mut updates = Vec::new();
    while let Some(row) = rows
        .next()
        .map_err(|err| format!("Gagal menelusuri baris RPL v8: {err}"))?
    {
        let id: i64 = row.get(0).unwrap_or(0);
        let semester: String = row.get(1).unwrap_or_default();
        let target_class: String = row.get(2).unwrap_or_default();
        let svc_comp: String = row.get(3).unwrap_or_default();
        let komponen_pop: String = row.get(4).unwrap_or_default();
        let skkpd_goal: String = row.get(5).unwrap_or_default();
        let purpose: String = row.get(6).unwrap_or_default();
        let method: String = row.get(7).unwrap_or_default();
        let media: String = row.get(8).unwrap_or_default();
        let steps_raw: String = row.get(9).unwrap_or_default();
        let eval_raw: String = row.get(10).unwrap_or_default();
        let status: String = row.get(11).unwrap_or_default();
        let plan_date: String = row.get::<_, Option<String>>(12).ok().flatten().unwrap_or_default();
        let real_date: String = row.get::<_, Option<String>>(13).ok().flatten().unwrap_or_default();
        let eval_notes: String = row.get::<_, Option<String>>(14).ok().flatten().unwrap_or_default();

        let cur_satuan: String = row.get(15).unwrap_or_default();
        let cur_kelas_sem: String = row.get(16).unwrap_or_default();
        let cur_jenis: String = row.get(17).unwrap_or_default();
        let cur_alokasi: String = row.get(18).unwrap_or_default();
        let cur_tgl: String = row.get(19).unwrap_or_default();
        let cur_st_pel: String = row.get(20).unwrap_or_default();
        let cur_capaian: String = row.get(21).unwrap_or_default();
        let cur_tu: String = row.get(22).unwrap_or_default();
        let cur_praktik: String = row.get(23).unwrap_or_default();
        let cur_awal: String = row.get(24).unwrap_or_default();
        let cur_memahami: String = row.get(25).unwrap_or_default();
        let cur_penutup: String = row.get(26).unwrap_or_default();
        let cur_as_proses: String = row.get(27).unwrap_or_default();
        let cur_as_hasil: String = row.get(28).unwrap_or_default();
        let cur_tindak: String = row.get(29).unwrap_or_default();
        let cur_dimensi: String = row.get(30).unwrap_or_default();

        let steps_json = serde_json::from_str::<JsonValue>(&steps_raw).ok();
        let eval_json = serde_json::from_str::<JsonValue>(&eval_raw).ok();

        let step_str = |k: &str| -> String {
            steps_json
                .as_ref()
                .and_then(|v| v.get(k))
                .and_then(JsonValue::as_str)
                .unwrap_or("")
                .trim()
                .to_string()
        };
        let eval_str = |k: &str| -> String {
            eval_json
                .as_ref()
                .and_then(|v| v.get(k))
                .and_then(JsonValue::as_str)
                .unwrap_or("")
                .trim()
                .to_string()
        };

        let inferred_kelas_sem = match (target_class.trim(), semester.trim()) {
            ("", "") => String::new(),
            (c, "") => c.to_string(),
            ("", s) => s.to_string(),
            (c, s) => format!("{c} / {s}"),
        };
        let comp_check = if komponen_pop.trim().is_empty() {
            &svc_comp
        } else {
            &komponen_pop
        };
        let inferred_jenis = if comp_check.to_ascii_lowercase().contains("responsif") {
            "Konseling / Layanan Responsif"
        } else {
            "Bimbingan Klasikal"
        };
        let inferred_praktik = match (method.trim(), media.trim()) {
            ("", "") => String::new(),
            (m, "") => m.to_string(),
            ("", md) => format!("Media: {md}"),
            (m, md) => format!("{m}. Dengan media: {md}"),
        };
        let is_done = status.trim().eq_ignore_ascii_case("terlaksana")
            || eval_str("status").eq_ignore_ascii_case("Terlaksana")
            || cur_st_pel.trim().eq_ignore_ascii_case("Terlaksana");
        let target_st_pel = if is_done { "Terlaksana" } else { "Rencana" }.to_string();
        let inferred_tgl = non_empty_or(&real_date, &plan_date);
        let inferred_tindak = non_empty_or(&eval_notes, &eval_str("revisionNote"));
        let valid_dimensi = if cur_dimensi.trim().starts_with('[') {
            cur_dimensi
        } else {
            "[]".to_string()
        };

        updates.push(V8Update {
            id,
            satuan_pendidikan: non_empty_or(&cur_satuan, &school_name),
            kelas_semester: non_empty_or(&cur_kelas_sem, &inferred_kelas_sem),
            jenis_layanan: non_empty_or(&cur_jenis, inferred_jenis),
            alokasi_waktu: non_empty_or(&cur_alokasi, &non_empty_or(&step_str("durasi"), "2 JP x @ 45 Menit")),
            tanggal_pelaksanaan: non_empty_or(&cur_tgl, &inferred_tgl),
            status_pelaksanaan: target_st_pel,
            capaian_layanan: non_empty_or(&cur_capaian, &skkpd_goal),
            tujuan_umum: non_empty_or(&cur_tu, &purpose),
            praktik_pedagogis: non_empty_or(&cur_praktik, &inferred_praktik),
            kegiatan_awal: non_empty_or(&cur_awal, &step_str("apersepsi")),
            inti_memahami: non_empty_or(&cur_memahami, &step_str("inti")),
            kegiatan_penutup: non_empty_or(&cur_penutup, &step_str("penutup")),
            asesmen_proses: non_empty_or(&cur_as_proses, &eval_str("proses")),
            asesmen_hasil: non_empty_or(&cur_as_hasil, &eval_str("hasil")),
            catatan_tindak_lanjut: non_empty_or(&cur_tindak, &inferred_tindak),
            dimensi_profil_lulusan: valid_dimensi,
        });
    }
    drop(rows);
    drop(stmt);

    for u in updates {
        conn.execute(
            "UPDATE rpl_documents
             SET satuan_pendidikan = $1,
                 kelas_semester = $2,
                 jenis_layanan = $3,
                 alokasi_waktu = $4,
                 tanggal_pelaksanaan = $5,
                 status_pelaksanaan = $6,
                 capaian_layanan = $7,
                 tujuan_umum = $8,
                 praktik_pedagogis = $9,
                 kegiatan_awal = $10,
                 inti_memahami = $11,
                 kegiatan_penutup = $12,
                 asesmen_proses = $13,
                 asesmen_hasil = $14,
                 catatan_tindak_lanjut = $15,
                 dimensi_profil_lulusan = $16
             WHERE id = $17;",
            rightkit_db::rusqlite::params![
                u.satuan_pendidikan,
                u.kelas_semester,
                u.jenis_layanan,
                u.alokasi_waktu,
                u.tanggal_pelaksanaan,
                u.status_pelaksanaan,
                u.capaian_layanan,
                u.tujuan_umum,
                u.praktik_pedagogis,
                u.kegiatan_awal,
                u.inti_memahami,
                u.kegiatan_penutup,
                u.asesmen_proses,
                u.asesmen_hasil,
                u.catatan_tindak_lanjut,
                u.dimensi_profil_lulusan,
                u.id
            ],
        )
        .map_err(|err| format!("Gagal memetakan data RPL ke skema Deep Learning v8: {err}"))?;
    }
    Ok(())
}

fn backfill_students_v9(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "UPDATE school_settings
         SET active_academic_year = '2025/2026'
         WHERE trim(COALESCE(active_academic_year, '')) = '';",
        [],
    )
    .map_err(|err| format!("Gagal menyetel tahun pelajaran aktif bawaan: {err}"))?;

    conn.execute(
        "UPDATE students
         SET status = 'active'
         WHERE lower(trim(COALESCE(status, ''))) = 'aktif' OR trim(COALESCE(status, '')) = '';",
        [],
    )
    .map_err(|err| format!("Gagal memigrasikan status siswa aktif v9: {err}"))?;

    conn.execute(
        "UPDATE students
         SET status = 'alumni',
             graduation_year = COALESCE(NULLIF(trim(graduation_year), ''), NULLIF(trim(cohort_year), ''))
         WHERE lower(trim(COALESCE(status, ''))) IN ('lulus', 'pindah', 'alumni');",
        [],
    )
    .map_err(|err| format!("Gagal memigrasikan arsip alumni v9: {err}"))?;

    Ok(())
}

pub fn normalize_birth_date_str(raw: &str) -> String {
    let t = raw.trim();
    if t.is_empty() {
        return String::new();
    }
    let parts: Vec<&str> = t
        .split(|c: char| matches!(c, '-' | '/' | '.'))
        .filter(|p| !p.is_empty())
        .collect();
    if parts.len() == 3 {
        if let (Ok(a), Ok(b), Ok(c)) = (
            parts[0].parse::<u32>(),
            parts[1].parse::<u32>(),
            parts[2].parse::<u32>(),
        ) {
            if parts[0].len() == 4 && (1..=12).contains(&b) && (1..=31).contains(&c) {
                return format!("{a:04}-{b:02}-{c:02}");
            }
            if parts[2].len() == 4 {
                let (day, month) = if a <= 12 && b > 12 { (b, a) } else { (a, b) };
                if (1..=12).contains(&month) && (1..=31).contains(&day) {
                    return format!("{c:04}-{month:02}-{day:02}");
                }
            }
        }
    }
    let tokens: Vec<&str> = t.split_whitespace().collect();
    if tokens.len() == 3
        && let (Ok(day), Ok(year)) = (tokens[0].parse::<u32>(), tokens[2].parse::<u32>())
        && tokens[2].len() == 4
        && (1..=31).contains(&day)
    {
        let m = match tokens[1].to_ascii_lowercase().as_str() {
            "januari" | "jan" | "january" => Some(1),
            "februari" | "feb" | "february" => Some(2),
            "maret" | "mar" | "march" => Some(3),
            "april" | "apr" => Some(4),
            "mei" | "may" => Some(5),
            "juni" | "jun" | "june" => Some(6),
            "juli" | "jul" | "july" => Some(7),
            "agustus" | "agu" | "ags" | "aug" | "august" => Some(8),
            "september" | "sep" | "sept" => Some(9),
            "oktober" | "okt" | "oct" | "october" => Some(10),
            "november" | "nov" => Some(11),
            "desember" | "des" | "dec" | "december" => Some(12),
            _ => None,
        };
        if let Some(month) = m {
            return format!("{year:04}-{month:02}-{day:02}");
        }
    }
    t.to_string()
}

pub fn split_birth_place_date_str(raw: &str) -> (String, String) {
    let text = raw.trim();
    if text.is_empty() {
        return (String::new(), String::new());
    }
    if let Some(idx) = text.rfind(',') {
        let place = text[..idx].trim().to_string();
        let date_part = normalize_birth_date_str(&text[idx + 1..]);
        return (place, date_part);
    }
    let norm = normalize_birth_date_str(text);
    if norm.len() == 10
        && norm.as_bytes()[4] == b'-'
        && norm.as_bytes()[7] == b'-'
        && norm.bytes().enumerate().all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
    {
        return (String::new(), norm);
    }
    (text.to_string(), String::new())
}

fn backfill_students_v15(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "UPDATE students
         SET father_or_guardian_name = trim(parent_name)
         WHERE trim(COALESCE(father_or_guardian_name, '')) = ''
           AND trim(COALESCE(parent_name, '')) <> '';",
        [],
    )
    .map_err(|err| format!("Gagal memigrasikan nama ayah/wali siswa: {err}"))?;

    conn.execute(
        "UPDATE students
         SET father_or_guardian_wa = trim(parent_phone)
         WHERE trim(COALESCE(father_or_guardian_wa, '')) = ''
           AND trim(COALESCE(parent_phone, '')) <> '';",
        [],
    )
    .map_err(|err| format!("Gagal memigrasikan nomor WA ayah/wali siswa: {err}"))?;

    let mut stmt = conn
        .prepare(
            "SELECT id, birth_place_date FROM students
             WHERE trim(COALESCE(birth_place, '')) = ''
               AND trim(COALESCE(birth_date, '')) = ''
               AND trim(COALESCE(birth_place_date, '')) <> '';",
        )
        .map_err(|err| format!("Gagal memindai TTL siswa lama: {err}"))?;
    let rows: Vec<(i64, String)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|err| format!("Gagal membaca TTL siswa lama: {err}"))?
        .filter_map(Result::ok)
        .collect();
    drop(stmt);

    if !rows.is_empty() {
        let mut upd = conn
            .prepare("UPDATE students SET birth_place = $1, birth_date = $2 WHERE id = $3;")
            .map_err(|err| format!("Gagal menyiapkan migrasi TTL siswa: {err}"))?;
        for (sid, raw_ttl) in rows {
            let (place, date) = split_birth_place_date_str(&raw_ttl);
            upd.execute(rightkit_db::rusqlite::params![place, date, sid])
                .map_err(|err| format!("Gagal memigrasikan TTL siswa #{sid}: {err}"))?;
        }
    }

    Ok(())
}

pub fn ensure_default_counselor_if_empty_on_conn(conn: &Connection) -> Result<(), String> {
    let existing_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM bk_counselors;", [], |r| r.get(0))
        .unwrap_or(0);
    if existing_count > 0 {
        return Ok(());
    }

    let settings_row = conn.query_row(
        "SELECT COALESCE(counselor_name, ''), COALESCE(counselor_nip, ''),
                COALESCE(coordinator_name, ''), COALESCE(counselors_json, '[]'),
                COALESCE(active_academic_year, '2025/2026')
         FROM school_settings
         WHERE id = 1
         LIMIT 1;",
        [],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        },
    );

    let Ok((counselor_name, counselor_nip, coordinator_name, counselors_json, active_year)) =
        settings_row
    else {
        return Ok(());
    };

    let primary_name = non_empty_or(
        &counselor_name,
        &non_empty_or(&coordinator_name, "Koordinator BK"),
    );
    let primary_nip = counselor_nip.trim().to_string();
    let academic_year = non_empty_or(&active_year, "2025/2026");

    conn.execute(
        "INSERT OR IGNORE INTO bk_counselors (
            id, name, nip, role, phone, is_active, created_at, updated_at
         ) VALUES ('counselor-default', $1, $2, 'koordinator', '', 1, datetime('now'), datetime('now'));",
        rightkit_db::rusqlite::params![primary_name, primary_nip],
    )
    .map_err(|err| format!("Gagal memigrasikan profil Koordinator BK default: {err}"))?;

    if let Ok(JsonValue::Array(legacy_entries)) = serde_json::from_str::<JsonValue>(&counselors_json)
    {
        for (idx, item) in legacy_entries.iter().enumerate() {
            let name = item
                .get("name")
                .and_then(JsonValue::as_str)
                .map(str::trim)
                .unwrap_or("");
            if name.is_empty() {
                continue;
            }
            let nip = item
                .get("nip")
                .and_then(JsonValue::as_str)
                .map(str::trim)
                .unwrap_or("");
            let classes_raw = item
                .get("classes")
                .and_then(JsonValue::as_str)
                .unwrap_or("");

            let target_id = if name.eq_ignore_ascii_case(&primary_name) {
                "counselor-default".to_string()
            } else {
                let raw_id = item
                    .get("id")
                    .and_then(JsonValue::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .unwrap_or_else(|| format!("legacy-{}", idx + 1));
                let cid = format!("counselor-{raw_id}");
                conn.execute(
                    "INSERT OR IGNORE INTO bk_counselors (
                        id, name, nip, role, phone, is_active, created_at, updated_at
                     ) VALUES ($1, $2, $3, 'guru_bk', '', 1, datetime('now'), datetime('now'));",
                    rightkit_db::rusqlite::params![cid, name, nip],
                )
                .map_err(|err| format!("Gagal memigrasikan anggota tim BK lama: {err}"))?;
                cid
            };

            for (cidx, cls) in classes_raw
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .enumerate()
            {
                let assign_id = format!("assign-mig-{idx}-{cidx}");
                conn.execute(
                    "INSERT OR IGNORE INTO bk_class_assignments (
                        id, counselor_id, academic_year, class_name, created_at
                     ) VALUES ($1, $2, $3, $4, datetime('now'));",
                    rightkit_db::rusqlite::params![assign_id, target_id, academic_year, cls],
                )
                .map_err(|err| format!("Gagal memigrasikan rombel asuh lama: {err}"))?;
            }
        }
    }

    Ok(())
}

fn backfill_tahap4_v12(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "UPDATE school_settings
         SET institution_header_line2 = CASE
                WHEN trim(COALESCE(institution_header_line2, '')) = '' THEN COALESCE(department_name, '')
                ELSE institution_header_line2
             END,
             logo_right_data_url = CASE
                WHEN trim(COALESCE(logo_right_data_url, '')) = '' THEN COALESCE(logo_base64, '')
                ELSE logo_right_data_url
             END,
             school_phone = CASE
                WHEN trim(COALESCE(school_phone, '')) = '' THEN COALESCE(phone_email, '')
                ELSE school_phone
             END
         WHERE id = 1;",
        [],
    )
    .map_err(|err| format!("Gagal memigrasikan profil kop surat v12: {err}"))?;

    conn.execute(
        "UPDATE sociometry_sessions
         SET criterion = CASE
                WHEN trim(COALESCE(criterion, '')) = '' THEN COALESCE(criteria_question, '')
                ELSE criterion
             END,
             title = CASE
                WHEN trim(COALESCE(title, '')) = '' THEN 'Sosiometri Kelas ' || COALESCE(class_name, '')
                ELSE title
             END,
             session_date = CASE
                WHEN trim(COALESCE(session_date, '')) = '' THEN substr(COALESCE(created_at, ''), 1, 10)
                ELSE session_date
             END;",
        [],
    )
    .map_err(|err| format!("Gagal memigrasikan metadata sesi sosiometri v12: {err}"))?;

    let existing_choices: i64 = conn
        .query_row("SELECT COUNT(*) FROM sociometry_choices;", [], |r| r.get(0))
        .unwrap_or(0);
    if existing_choices == 0 {
        let mut stmt = conn
            .prepare("SELECT id, choices_json FROM sociometry_sessions;")
            .map_err(|err| format!("Gagal memindai sesi sosiometri lama: {err}"))?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        let mut inserts: Vec<(i64, i64, i64, i64, &'static str)> = Vec::new();
        while let Some(r) = rows.next().map_err(|err| err.to_string())? {
            let sid: i64 = r.get(0).unwrap_or(0);
            let raw_json: String = r.get(1).unwrap_or_default();
            if let Ok(JsonValue::Array(arr)) = serde_json::from_str::<JsonValue>(&raw_json) {
                for entry in arr {
                    let chooser_id = entry
                        .get("studentId")
                        .and_then(JsonValue::as_i64)
                        .unwrap_or(0);
                    if chooser_id <= 0 {
                        continue;
                    }
                    if let Some(chosen_arr) = entry.get("chosenIds").and_then(JsonValue::as_array) {
                        for (idx, cid_val) in chosen_arr.iter().enumerate() {
                            if let Some(chosen_id) = cid_val.as_i64()
                                && chosen_id > 0
                                && chosen_id != chooser_id
                            {
                                inserts.push((sid, chooser_id, chosen_id, (idx + 1) as i64, "positive"));
                            }
                        }
                    }
                    if let Some(rej_arr) = entry.get("rejectedIds").and_then(JsonValue::as_array) {
                        for (idx, cid_val) in rej_arr.iter().enumerate() {
                            if let Some(chosen_id) = cid_val.as_i64()
                                && chosen_id > 0
                                && chosen_id != chooser_id
                            {
                                inserts.push((sid, chooser_id, chosen_id, (idx + 1) as i64, "negative"));
                            }
                        }
                    }
                }
            }
        }
        drop(rows);
        drop(stmt);

        for (sid, chooser_id, chosen_id, rank, ctype) in inserts {
            let exists_pair: bool = conn
                .query_row(
                    "SELECT (SELECT COUNT(*) FROM students WHERE id = $1) > 0
                        AND (SELECT COUNT(*) FROM students WHERE id = $2) > 0;",
                    rightkit_db::rusqlite::params![chooser_id, chosen_id],
                    |r| r.get(0),
                )
                .unwrap_or(false);
            if exists_pair {
                let _ = conn.execute(
                    "INSERT OR IGNORE INTO sociometry_choices (
                        session_id, chooser_student_id, chosen_student_id, choice_rank, choice_type
                     ) VALUES ($1, $2, $3, $4, $5);",
                    rightkit_db::rusqlite::params![sid, chooser_id, chosen_id, rank, ctype],
                );
            }
        }
    }

    Ok(())
}

pub fn validate_logo_data_url(data_url: &str) -> Result<(), String> {
    let trimmed = data_url.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let Some((header, b64_payload)) = trimmed.split_once(";base64,") else {
        return Err("Format logo harus berupa data URL base64 PNG, JPEG, atau WebP.".to_string());
    };
    let mime = header.trim().to_ascii_lowercase();
    if !matches!(
        mime.as_str(),
        "data:image/png" | "data:image/jpeg" | "data:image/jpg" | "data:image/webp"
    ) {
        return Err(
            "Format logo tidak didukung. Hanya gambar PNG, JPEG, atau WebP yang diizinkan."
                .to_string(),
        );
    }
    let clean_b64: String = b64_payload.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    if clean_b64.len() > (MAX_LOGO_BYTES * 4 / 3) + 16 {
        return Err("Ukuran logo melebihi batas maksimal 512 KB.".to_string());
    }
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(&clean_b64)
        .map_err(|_| "Data base64 logo tidak valid atau rusak.".to_string())?;
    if decoded.is_empty() {
        return Err("Berkas logo kosong.".to_string());
    }
    if decoded.len() > MAX_LOGO_BYTES {
        return Err(format!(
            "Ukuran logo ({} KB) melebihi batas maksimal 512 KB.",
            decoded.len().div_ceil(1024)
        ));
    }
    let valid_magic = match mime.as_str() {
        "data:image/png" => decoded.starts_with(b"\x89PNG\r\n\x1a\n"),
        "data:image/jpeg" | "data:image/jpg" => decoded.starts_with(&[0xFF, 0xD8, 0xFF]),
        "data:image/webp" => {
            decoded.len() >= 12 && &decoded[..4] == b"RIFF" && &decoded[8..12] == b"WEBP"
        }
        _ => false,
    };
    if !valid_magic {
        return Err("Isi biner logo tidak sesuai dengan format PNG, JPEG, atau WebP.".to_string());
    }
    Ok(())
}

pub fn open_demo_sandbox_conn(app_dir: &Path) -> Result<Connection, String> {
    fs::create_dir_all(app_dir)
        .map_err(|_| "Gagal menyiapkan direktori sandbox Mode Demo.".to_string())?;
    let demo_path = DbPaths::demo_db_path(app_dir);
    let conn = Connection::open(&demo_path)
        .map_err(|err| format!("Gagal membuka database sandbox Mode Demo: {err}"))?;
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|err| format!("Gagal memulai skema sandbox Mode Demo: {err}"))?;
    let schema_res = (|| -> Result<(), String> {
        conn.execute_batch(INITIAL_SCHEMA_SQL)
            .map_err(|err| format!("Gagal menginisialisasi skema sandbox Mode Demo: {err}"))?;
        ensure_schema_columns(&conn)?;
        Ok(())
    })();
    if let Err(err) = schema_res {
        let _ = conn.execute_batch("ROLLBACK;");
        return Err(err);
    }
    conn.execute_batch("COMMIT;").map_err(|err| {
        let _ = conn.execute_batch("ROLLBACK;");
        format!("Gagal menyelesaikan inisialisasi sandbox Mode Demo: {err}")
    })?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .map_err(|err| format!("Gagal mengaktifkan relasi sandbox Mode Demo: {err}"))?;
    Ok(conn)
}

fn open_verified_encrypted_conn(db_path: &Path, hex_key: &str) -> Result<Connection, String> {
    let conn = Connection::open(db_path)
        .map_err(|err| format!("Gagal membuka berkas database terenkripsi: {err}"))?;
    apply_key_pragma(&conn, "key", hex_key)?;
    conn.query_row("SELECT count(*) FROM sqlite_master;", [], |r| r.get::<_, i64>(0))
        .map_err(|_| "PIN keamanan salah atau database tidak dapat didekripsi.".to_string())?;

    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|err| format!("Gagal memulai transaksi skema database: {err}"))?;
    let schema_res = (|| -> Result<(), String> {
        conn.execute_batch(INITIAL_SCHEMA_SQL)
            .map_err(|err| format!("Gagal memastikan skema database SI Guru BK: {err}"))?;
        ensure_schema_columns(&conn)?;
        mark_encrypted_pin_if_settings_exist(&conn);
        Ok(())
    })();
    if let Err(err) = schema_res {
        let _ = conn.execute_batch("ROLLBACK;");
        return Err(err);
    }
    conn.execute_batch("COMMIT;").map_err(|err| {
        let _ = conn.execute_batch("ROLLBACK;");
        format!("Gagal menyelesaikan transaksi skema database: {err}")
    })?;

    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .map_err(|err| format!("Gagal mengaktifkan integritas relasi SQLite: {err}"))?;
    Ok(conn)
}

fn swap_migrated_db_files(
    paths: &DbPaths,
    enc_tmp: &Path,
    old_tmp: &Path,
    salt: &[u8; 16],
) -> Result<(), String> {
    write_salt_atomic(&paths.salt_path, salt)?;
    if fs::rename(&paths.db_path, old_tmp).is_err() {
        let _ = fs::remove_file(&paths.salt_path);
        let _ = fs::remove_file(enc_tmp);
        return Err("Gagal menyiapkan penggantian berkas database.".to_string());
    }
    if fs::rename(enc_tmp, &paths.db_path).is_err() {
        let _ = fs::rename(old_tmp, &paths.db_path);
        let _ = fs::remove_file(&paths.salt_path);
        let _ = fs::remove_file(enc_tmp);
        return Err("Gagal mengganti database lama ke database terenkripsi.".to_string());
    }
    Ok(())
}

fn migrate_plaintext_db(paths: &DbPaths, pin: &str) -> Result<Connection, String> {
    let plain_bak = temp_sibling(&paths.db_path, "plain.bak");
    let enc_tmp = temp_sibling(&paths.db_path, "enc.tmp");
    let old_tmp = temp_sibling(&paths.db_path, "old.tmp");
    let _ = fs::remove_file(&enc_tmp);
    let _ = fs::remove_file(&old_tmp);

    let expected_tables: i64 = {
        let plain = Connection::open(&paths.db_path)
            .map_err(|_| "Gagal membuka database lama untuk migrasi.".to_string())?;
        let _ = plain.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;");
        plain
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%';",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0)
    };

    fs::copy(&paths.db_path, &plain_bak)
        .map_err(|_| "Gagal membuat cadangan sementara sebelum enkripsi.".to_string())?;

    let salt = generate_salt()?;
    let hex_key = derive_key_hex(pin, &salt)?;

    let export_result = (|| -> Result<(), String> {
        let plain = Connection::open(&paths.db_path)
            .map_err(|_| "Gagal membuka database lama saat ekspor terenkripsi.".to_string())?;
        let escaped_enc = enc_tmp.to_string_lossy().replace('\'', "''");
        let attach_sql = Zeroizing::new(format!(
            "ATTACH DATABASE '{escaped_enc}' AS encrypted KEY \"x'{}'\";",
            *hex_key
        ));
        plain
            .execute_batch(&attach_sql)
            .map_err(|_| "Gagal membuat database sementara terenkripsi.".to_string())?;
        plain
            .execute_batch("SELECT sqlcipher_export('encrypted');")
            .map_err(|_| "Gagal mengekspor data ke format terenkripsi SQLCipher.".to_string())?;
        let user_version: i64 = plain
            .query_row("PRAGMA user_version;", [], |r| r.get(0))
            .unwrap_or(0);
        if user_version != 0 {
            plain
                .execute_batch(&format!("PRAGMA encrypted.user_version = {user_version};"))
                .map_err(|_| "Gagal menyalin versi skema database.".to_string())?;
        }
        plain
            .execute_batch("DETACH DATABASE encrypted;")
            .map_err(|_| "Gagal menutup file database terenkripsi sementara.".to_string())?;
        Ok(())
    })();

    if let Err(err) = export_result {
        let _ = fs::remove_file(&enc_tmp);
        return Err(err);
    }

    if is_plaintext_sqlite(&enc_tmp)? {
        let _ = fs::remove_file(&enc_tmp);
        return Err("Verifikasi header enkripsi gagal; database tidak ditimpa.".to_string());
    }

    {
        let verify_conn = open_verified_encrypted_conn(&enc_tmp, &hex_key).inspect_err(|_| {
            let _ = fs::remove_file(&enc_tmp);
        })?;
        let migrated_tables: i64 = verify_conn
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%';",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if migrated_tables < expected_tables {
            let _ = fs::remove_file(&enc_tmp);
            return Err("Verifikasi jumlah tabel migrasi tidak sesuai.".to_string());
        }
    }

    if let Err(err) = swap_migrated_db_files(paths, &enc_tmp, &old_tmp, &salt) {
        let _ = fs::remove_file(&plain_bak);
        return Err(err);
    }

    let final_conn = match open_verified_encrypted_conn(&paths.db_path, &hex_key) {
        Ok(conn) => conn,
        Err(err) => {
            let _ = fs::remove_file(&paths.db_path);
            let _ = fs::rename(&plain_bak, &paths.db_path);
            let _ = fs::remove_file(&paths.salt_path);
            let _ = fs::remove_file(&old_tmp);
            return Err(err);
        }
    };

    cleanup_plaintext_sidecars(&paths.db_path);
    cleanup_temp_artifacts(paths);
    Ok(final_conn)
}

pub fn inspect_status_with_paths(conn_unlocked: bool, paths: &DbPaths) -> Result<DbStatusResponse, String> {
    let initialized = db_file_initialized(paths)?;
    let db_dir = paths
        .db_path
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();

    let app_version = env!("CARGO_PKG_VERSION").to_string();

    if !initialized {
        return Ok(DbStatusResponse {
            initialized: false,
            encrypted: false,
            unlocked: false,
            needs_migration: false,
            has_legacy_pin: false,
            is_demo_mode: false,
            school_name: String::new(),
            db_dir,
            app_version,
            schema_version: CURRENT_DB_SCHEMA_VERSION,
        });
    }

    if is_plaintext_sqlite(&paths.db_path)? {
        let inspection = inspect_legacy_plaintext(&paths.db_path)?;
        return Ok(DbStatusResponse {
            initialized: true,
            encrypted: false,
            unlocked: false,
            needs_migration: true,
            has_legacy_pin: inspection.has_pin,
            is_demo_mode: false,
            school_name: inspection.school_name,
            db_dir,
            app_version,
            schema_version: CURRENT_DB_SCHEMA_VERSION,
        });
    }

    Ok(DbStatusResponse {
        initialized: true,
        encrypted: true,
        unlocked: conn_unlocked,
        needs_migration: false,
        has_legacy_pin: false,
        is_demo_mode: false,
        school_name: String::new(),
        db_dir,
        app_version,
        schema_version: CURRENT_DB_SCHEMA_VERSION,
    })
}

pub fn setup_pin_with_paths(
    slot: &mut Option<Connection>,
    paths: &DbPaths,
    pin: impl Into<Zeroizing<String>>,
) -> Result<(), String> {
    let pin = pin.into();
    validate_pin(&pin)?;

        if db_file_initialized(paths)? {
            if is_plaintext_sqlite(&paths.db_path)? {
                let inspection = inspect_legacy_plaintext(&paths.db_path)?;
                if inspection.has_pin {
                    return Err(
                        "Database lama sudah dilindungi PIN. Masukkan PIN lama Anda untuk memverifikasi dan mengaktifkan enkripsi."
                            .to_string(),
                    );
                }
                let conn = migrate_plaintext_db(paths, &pin)?;
                *slot = Some(conn);
                return Ok(());
            }
            return Err("Database terenkripsi sudah ada. Gunakan PIN untuk membuka kunci.".to_string());
        }

        let fresh_tmp = temp_sibling(&paths.db_path, "fresh.tmp");
        let _ = fs::remove_file(&fresh_tmp);

        let salt = generate_salt()?;
        let hex_key = derive_key_hex(&pin, &salt)?;

        {
            let _ = open_verified_encrypted_conn(&fresh_tmp, &hex_key).inspect_err(|_| {
                let _ = fs::remove_file(&fresh_tmp);
            })?;
        }

        if is_plaintext_sqlite(&fresh_tmp)? {
            let _ = fs::remove_file(&fresh_tmp);
            return Err("Gagal memastikan header database terenkripsi.".to_string());
        }

        write_salt_atomic(&paths.salt_path, &salt)?;
        if fs::rename(&fresh_tmp, &paths.db_path).is_err() {
            let _ = fs::remove_file(&fresh_tmp);
            return Err("Gagal menyimpan berkas database terenkripsi baru.".to_string());
        }

        let conn = open_verified_encrypted_conn(&paths.db_path, &hex_key)?;
        cleanup_temp_artifacts(paths);
        *slot = Some(conn);
        Ok(())
}

pub fn unlock_with_paths(
    slot: &mut Option<Connection>,
    paths: &DbPaths,
    pin: impl Into<Zeroizing<String>>,
) -> Result<(), String> {
    let pin = pin.into();
    validate_pin(&pin)?;
        if !db_file_initialized(paths)? {
            return Err("Database belum diinisialisasi. Buat PIN keamanan terlebih dahulu.".to_string());
        }

        if is_plaintext_sqlite(&paths.db_path)? {
            let inspection = inspect_legacy_plaintext(&paths.db_path)?;
            if inspection.has_pin {
                let candidate = legacy_pin_digest(&pin);
                if !constant_time_eq_bytes(candidate.as_bytes(), inspection.pin_hash.as_bytes()) {
                    return Err(
                        "PIN lama tidak sesuai. Migrasi dibatalkan agar data tetap aman.".to_string(),
                    );
                }
            }
            let conn = migrate_plaintext_db(paths, &pin)?;
            *slot = Some(conn);
            return Ok(());
        }

        let salt = read_salt(&paths.salt_path)?;
        let hex_key = derive_key_hex(&pin, &salt)?;
        let conn = open_verified_encrypted_conn(&paths.db_path, &hex_key)?;
        cleanup_temp_artifacts(paths);
        *slot = Some(conn);
        Ok(())
}

pub fn lock_slot(slot: &mut Option<Connection>) {
    if let Some(conn) = slot.take() {
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        drop(conn);
    }
}

pub fn reset_vault_with_paths(slot: &mut Option<Connection>, paths: &DbPaths) -> Result<(), String> {
    lock_slot(slot);
    cleanup_plaintext_sidecars(&paths.db_path);
    cleanup_temp_artifacts(paths);
    if paths.db_path.exists() {
        fs::remove_file(&paths.db_path)
            .map_err(|_| "Gagal menghapus berkas database lokal (sigurubk.db).".to_string())?;
    }
    if paths.salt_path.exists() {
        fs::remove_file(&paths.salt_path)
            .map_err(|_| "Gagal menghapus berkas kunci pengaman (sigurubk.salt).".to_string())?;
    }
    Ok(())
}

pub fn verify_pin_with_paths(paths: &DbPaths, pin: impl Into<Zeroizing<String>>) -> Result<bool, String> {
    let pin = pin.into();
    if validate_pin(&pin).is_err() {
        return Ok(false);
    }
    let salt = read_salt(&paths.salt_path)?;
    let hex_key = derive_key_hex(&pin, &salt)?;
    verify_hex_key_opens(&paths.db_path, &hex_key)
}

pub fn change_pin_with_paths(
    slot: &mut Option<Connection>,
    paths: &DbPaths,
    current_pin: impl Into<Zeroizing<String>>,
    new_pin: impl Into<Zeroizing<String>>,
) -> Result<(), String> {
    let current_pin = current_pin.into();
    let new_pin = new_pin.into();
    validate_pin(&current_pin)?;
    validate_pin(&new_pin)?;

    let conn = slot
        .as_mut()
        .ok_or_else(|| "Buka kunci database terlebih dahulu sebelum mengganti PIN.".to_string())?;

    // Pertahankan sigurubk.salt tetap konsisten selama PRAGMA rekey untuk mencegah risiko inkonsistensi salt saat gangguan daya.
    let salt = read_salt(&paths.salt_path)?;
    let old_hex = derive_key_hex(&current_pin, &salt)?;
    if !verify_hex_key_opens(&paths.db_path, &old_hex)? {
        return Err("PIN saat ini tidak sesuai.".to_string());
    }
    drop(old_hex);

    let new_hex = derive_key_hex(&new_pin, &salt)?;
    apply_key_pragma(conn, "rekey", &new_hex)?;
    mark_encrypted_pin_if_settings_exist(conn);

    if !verify_hex_key_opens(&paths.db_path, &new_hex)? {
        return Err("Verifikasi kunci baru setelah PRAGMA rekey gagal.".to_string());
    }
    Ok(())
}

pub fn inspect_school_name(conn: &Connection) -> String {
    conn.query_row(
        "SELECT school_name FROM school_settings WHERE id = 1 LIMIT 1;",
        [],
        |r| r.get::<_, String>(0),
    )
    .unwrap_or_default()
}

pub fn is_plaintext_file(path: &Path) -> Result<bool, String> {
    is_plaintext_sqlite(path)
}

pub fn create_consistent_db_snapshot(
    slot: &mut Option<Connection>,
    paths: &DbPaths,
    dest_db: &Path,
    dest_salt: &Path,
) -> Result<String, String> {
    let conn = slot
        .as_mut()
        .ok_or_else(|| "Buka kunci database terlebih dahulu sebelum membuat cadangan.".to_string())?;

    let busy: i64 = conn
        .query_row("PRAGMA wal_checkpoint(TRUNCATE);", [], |r| r.get(0))
        .map_err(|_| "Gagal menjalankan WAL checkpoint sebelum membuat cadangan.".to_string())?;
    if busy != 0 {
        return Err("Database sedang sibuk oleh transaksi lain. Coba lagi sebentar.".to_string());
    }

    let salt = read_salt(&paths.salt_path)?;
    fs::copy(&paths.db_path, dest_db)
        .map_err(|_| "Gagal menyalin snapshot database terenkripsi.".to_string())?;
    write_salt_atomic(dest_salt, &salt)?;

    if is_plaintext_sqlite(dest_db)? {
        let _ = fs::remove_file(dest_db);
        let _ = fs::remove_file(dest_salt);
        return Err("Snapshot database tidak terenkripsi; cadangan dibatalkan.".to_string());
    }

    Ok(inspect_school_name(conn))
}

pub fn test_encrypted_pair_opens(
    db_path: &Path,
    salt_path: &Path,
    pin: &str,
) -> Result<String, String> {
    validate_pin(pin)?;
    if is_plaintext_sqlite(db_path)? {
        return Err("Berkas cadangan tidak terenkripsi SQLCipher.".to_string());
    }
    let salt = read_salt(salt_path)?;
    let hex_key = derive_key_hex(pin, &salt)?;
    let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| "Gagal membuka berkas database cadangan.".to_string())?;
    apply_key_pragma(&conn, "key", &hex_key)
        .map_err(|_| "PIN tidak cocok atau berkas cadangan tidak dapat didekripsi.".to_string())?;
    let table_count: i64 = conn
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name IN ('school_settings', 'students');",
            [],
            |r| r.get(0),
        )
        .map_err(|_| "PIN salah atau struktur database cadangan rusak.".to_string())?;
    if table_count < 2 {
        return Err("Struktur tabel SI Guru BK tidak ditemukan di dalam cadangan.".to_string());
    }
    Ok(inspect_school_name(&conn))
}

pub fn replace_database_from_verified_pair(
    slot: &mut Option<Connection>,
    paths: &DbPaths,
    src_db: &Path,
    src_salt: &Path,
    pin: impl Into<Zeroizing<String>>,
) -> Result<(), String> {
    let pin = pin.into();
    if slot.is_none() {
        return Err(
            "Brankas database masih terkunci. Buka kunci dengan PIN terlebih dahulu sebelum memulihkan cadangan."
                .to_string(),
        );
    }
    let _ = test_encrypted_pair_opens(src_db, src_salt, &pin)?;

        let new_salt = read_salt(src_salt)?;
        let hex_key = derive_key_hex(&pin, &new_salt)?;

        let staged_db = temp_sibling(&paths.db_path, "restore_stage.tmp");
        let bak_db = temp_sibling(&paths.db_path, "restore_bak.tmp");
        let bak_salt = temp_sibling(&paths.salt_path, "restore_bak.tmp");
        let _ = fs::remove_file(&staged_db);
        let _ = fs::remove_file(&bak_db);
        let _ = fs::remove_file(&bak_salt);

        fs::copy(src_db, &staged_db)
            .map_err(|_| "Gagal menyiapkan berkas database pemulihan.".to_string())?;

        // Validasi dan migrasikan skema berkas staging sebelum menutup koneksi aktif.
        {
            let _staged_conn = open_verified_encrypted_conn(&staged_db, &hex_key).inspect_err(|_| {
                cleanup_plaintext_sidecars(&staged_db);
                let _ = fs::remove_file(&staged_db);
            })?;
        }
        cleanup_plaintext_sidecars(&staged_db);

        // Tutup koneksi aktif hanya setelah verifikasi PIN, integritas, dan skema lolos.
        lock_slot(slot);
        cleanup_plaintext_sidecars(&paths.db_path);

        let had_old_db = paths.db_path.exists();
        let had_old_salt = paths.salt_path.exists();
        if had_old_db && fs::rename(&paths.db_path, &bak_db).is_err() {
            let _ = fs::remove_file(&staged_db);
            return Err("Gagal mencadangkan database aktif untuk rollback; brankas dikunci ulang demi keamanan.".to_string());
        }
        if had_old_salt && fs::rename(&paths.salt_path, &bak_salt).is_err() {
            if had_old_db {
                let _ = fs::rename(&bak_db, &paths.db_path);
            }
            let _ = fs::remove_file(&staged_db);
            return Err("Gagal mencadangkan salt aktif untuk rollback; brankas dikunci ulang demi keamanan.".to_string());
        }

        let swap_and_open = (|| -> Result<Connection, String> {
            write_salt_atomic(&paths.salt_path, &new_salt)?;
            fs::rename(&staged_db, &paths.db_path)
                .map_err(|_| "Gagal memindahkan database pemulihan.".to_string())?;
            open_verified_encrypted_conn(&paths.db_path, &hex_key)
        })();

        match swap_and_open {
            Ok(conn) => {
                let _ = fs::remove_file(&bak_db);
                let _ = fs::remove_file(&bak_salt);
                cleanup_temp_artifacts(paths);
                *slot = Some(conn);
                Ok(())
            }
            Err(err) => {
                let _ = fs::remove_file(&paths.db_path);
                let _ = fs::remove_file(&paths.salt_path);
                let _ = fs::remove_file(&staged_db);
                if had_old_db {
                    let _ = fs::rename(&bak_db, &paths.db_path);
                }
                if had_old_salt {
                    let _ = fs::rename(&bak_salt, &paths.salt_path);
                }
                if had_old_db
                    && let Ok(old_salt) = read_salt(&paths.salt_path)
                    && let Ok(old_hex) = derive_key_hex(&pin, &old_salt)
                    && let Ok(restored_conn) = open_verified_encrypted_conn(&paths.db_path, &old_hex)
                {
                    *slot = Some(restored_conn);
                    return Err(format!(
                        "{err} Database sebelumnya telah dikembalikan dan dibuka kembali."
                    ));
                }
                Err(format!(
                    "{err} Database sebelumnya telah dikembalikan dari cadangan rollback; brankas dikunci ulang demi keamanan."
                ))
            }
        }
}

fn json_to_sql_value(value: JsonValue) -> Result<SqlValue, String> {
    match value {
        JsonValue::Null => Ok(SqlValue::Null),
        JsonValue::Bool(b) => Ok(SqlValue::Integer(i64::from(b))),
        JsonValue::Number(n) => {
            if let Some(i) = n.as_i64() {
                Ok(SqlValue::Integer(i))
            } else if let Some(u) = n.as_u64() {
                Ok(SqlValue::Integer(
                    i64::try_from(u).map_err(|_| "Angka parameter SQL melebihi batas integer.".to_string())?,
                ))
            } else if let Some(f) = n.as_f64() {
                Ok(SqlValue::Real(f))
            } else {
                Err("Parameter angka SQL tidak valid.".to_string())
            }
        }
        JsonValue::String(s) => Ok(SqlValue::Text(s)),
        JsonValue::Array(_) | JsonValue::Object(_) => serde_json::to_string(&value)
            .map(SqlValue::Text)
            .map_err(|_| "Gagal menserialisasi parameter SQL.".to_string()),
    }
}

fn bind_json_params(
    stmt: &mut rightkit_db::rusqlite::Statement<'_>,
    bind_values: Vec<JsonValue>,
) -> Result<(), String> {
    for (idx, val) in bind_values.into_iter().enumerate() {
        let sql_val = json_to_sql_value(val)?;
        let param_name = format!("${}", idx + 1);
        let slot_idx = stmt
            .parameter_index(&param_name)
            .map_err(|_| "Gagal membaca indeks parameter SQL.".to_string())?
            .unwrap_or(idx + 1);
        stmt.raw_bind_parameter(slot_idx, sql_val)
            .map_err(|_| "Gagal mengikat parameter kueri SQL.".to_string())?;
    }
    Ok(())
}

const BACKUP_TABLE_SCHEMAS: [(&str, &[&str]); 31] = [
    (
        "school_settings",
        &[
            "id", "department_name", "school_name", "npsn", "education_level", "address",
            "phone_email", "logo_base64", "institution_header_line1", "institution_header_line2",
            "school_phone", "school_email", "school_website", "logo_left_data_url",
            "logo_right_data_url", "principal_name", "principal_nip", "coordinator_name",
            "counselor_name", "counselor_nip", "counselors_json", "pin_hash",
            "auto_lock_minutes", "letter_counter", "confirm_student_delete",
            "hide_sidebar_donation", "active_academic_year", "updated_at",
        ],
    ),
    (
        "students",
        &[
            "id", "nisn", "nis", "full_name", "gender", "class_name", "grade_level",
            "cohort_year", "birth_place_date", "birth_place", "birth_date", "address",
            "parent_name", "parent_phone", "father_or_guardian_name", "mother_name",
            "father_or_guardian_wa", "mother_wa", "parent_status", "living_with",
            "family_condition", "is_kip", "risk_flag", "status", "graduation_year",
            "intervention_status", "intervention_updated_at", "synced_at", "created_at",
            "updated_at", "sync_uuid", "deleted_at",
        ],
    ),
    (
        "akpd_questions",
        &[
            "id", "package_key", "level", "grade_level", "domain", "item_number",
            "statement", "skkpd_aspect", "default_rpl_topic", "recommended_component",
            "is_critical",
        ],
    ),
    (
        "akpd_responses",
        &[
            "id", "academic_year", "student_id", "package_key", "answers_json",
            "score_pribadi", "score_sosial", "score_belajar", "score_karier",
            "submitted_at", "synced_at",
        ],
    ),
    (
        "sociometry_sessions",
        &[
            "id", "academic_year", "class_name", "title", "criterion", "criteria_question",
            "max_choices", "session_date", "counselor_id", "weighting_mode", "negative_enabled",
            "negative_criteria", "max_negative", "choices_json", "synced_at", "created_at",
            "sync_uuid", "updated_at", "deleted_at",
        ],
    ),
    (
        "sociometry_choices",
        &[
            "id", "session_id", "chooser_student_id", "chosen_student_id",
            "choice_rank", "choice_type",
        ],
    ),
    (
        "other_assessments",
        &[
            "id", "student_id", "assessment_type", "result_summary", "detail_json",
            "taken_at", "synced_at",
        ],
    ),
    (
        "custom_instruments",
        &[
            "id", "instrument_type", "title", "mode", "scale_mode", "is_active",
            "item_count", "open_questions_json", "updated_at",
        ],
    ),
    (
        "custom_instrument_items",
        &[
            "id", "instrument_id", "item_number", "domain_code", "domain_label",
            "statement", "scoring_direction", "option_a_label", "option_b_label",
            "option_c_label",
        ],
    ),
    (
        "rpl_documents",
        &[
            "id", "academic_year", "semester", "target_class", "service_component",
            "komponen_pop", "service_domain", "topic", "skkpd_goal", "purpose",
            "method", "media", "steps_json", "lkpd_text", "evaluation_json", "status",
            "tanggal_rencana", "waktu_mulai", "waktu_selesai", "tanggal_realisasi",
            "catatan_evaluasi", "google_event_id", "last_synced_at",
            "satuan_pendidikan", "kelas_semester", "jenis_layanan", "alokasi_waktu",
            "tanggal_pelaksanaan", "status_pelaksanaan", "identifikasi_layanan",
            "dimensi_profil_lulusan", "capaian_layanan", "tujuan_umum", "tujuan_khusus",
            "praktik_pedagogis", "mitra_layanan", "lingkungan_ruang_fisik",
            "lingkungan_ruang_virtual", "lingkungan_budaya_belajar", "pemanfaatan_digital",
            "kegiatan_awal", "inti_memahami", "inti_mengaplikasi", "inti_merefleksi",
            "kegiatan_penutup", "asesmen_proses", "asesmen_hasil", "catatan_tindak_lanjut",
            "counselor_id", "created_at", "sync_uuid", "updated_at", "deleted_at",
        ],
    ),
    (
        "bk_journals",
        &[
            "id", "tanggal", "waktu_jp", "bidang_layanan", "komponen_layanan",
            "jenis_kegiatan", "sasaran", "jumlah_peserta", "jumlah_laki", "jumlah_perempuan",
            "uraian_kegiatan", "hasil_tindak_lanjut", "source_type", "source_id",
            "counselor_id", "created_at", "sync_uuid", "updated_at", "deleted_at",
        ],
    ),
    (
        "bk_evaluations",
        &[
            "id", "rpl_id", "judul_program", "periode", "tanggal_evaluasi",
            "bidang_layanan", "komponen_layanan", "sasaran", "proses_sintaks_json",
            "proses_kesesuaian_waktu", "proses_kesesuaian_media", "proses_antusiasme_siswa",
            "proses_persentase", "proses_catatan", "hasil_understanding_pct",
            "hasil_comfortable_pct", "hasil_action_pct", "hasil_ketuntasan_pct",
            "hasil_kategori", "hasil_catatan", "analisis_hasil",
            "rekomendasi_tindak_lanjut", "created_at", "updated_at",
        ],
    ),
    (
        "counseling_records",
        &[
            "id", "student_id", "session_date", "session_number", "service_type",
            "referral_source", "symptoms", "diagnosis", "counseling_approach", "summary",
            "follow_up_plan", "next_session_date", "counselor_id", "synced_at", "updated_at",
        ],
    ),
    (
        "student_inbox",
        &[
            "id", "student_name", "class_name", "nisn", "nis", "category", "message",
            "urgency", "contact", "reported_at", "preferred_time", "status", "synced_at",
            "created_at", "updated_at", "sync_uuid", "deleted_at",
        ],
    ),
    (
        "behavior_logs",
        &[
            "id", "student_id", "log_date", "category", "description", "points",
            "action_taken", "synced_at", "updated_at",
        ],
    ),
    (
        "home_visits",
        &[
            "id", "student_id", "visit_date", "attendees", "family_condition",
            "findings", "agreement", "photo_path", "synced_at", "updated_at",
        ],
    ),
    (
        "guest_book",
        &[
            "id", "visit_date", "visitor_name", "visitor_role", "related_student_id",
            "purpose", "follow_up", "synced_at", "updated_at",
        ],
    ),
    (
        "generated_letters",
        &[
            "id", "letter_number", "letter_type", "student_id", "issue_date",
            "content_json", "synced_at", "updated_at",
        ],
    ),
    (
        "bk_case_documents",
        &[
            "id", "doc_type", "document_number", "student_id", "event_date",
            "event_time", "location", "payload_json", "summary", "counselor_id",
            "share_with_parent", "created_at", "updated_at", "sync_uuid", "deleted_at",
        ],
    ),
    (
        "calendar_events",
        &[
            "id", "title", "description", "category", "source_table", "source_id",
            "start_at", "end_at", "all_day", "location", "status", "google_event_id",
            "external_uid", "sync_status", "updated_at",
        ],
    ),
    (
        "calendar_integrations",
        &[
            "id", "mode", "credential_source", "credential_url", "credential_json",
            "client_id", "client_secret", "calendar_id", "ical_url", "oauth_tokens_enc",
            "account_email", "connected", "auto_sync_enabled", "last_sync_at",
            "last_sync_error", "updated_at",
        ],
    ),
    (
        "bk_counselors",
        &[
            "id", "name", "nip", "role", "phone", "is_active", "created_at", "updated_at",
            "sync_uuid", "deleted_at",
        ],
    ),
    (
        "bk_class_assignments",
        &[
            "id", "counselor_id", "academic_year", "class_name", "created_at",
            "sync_uuid", "updated_at", "deleted_at",
        ],
    ),
    (
        "alumni_tracer",
        &[
            "student_id", "status", "institution_name", "major_or_role",
            "city", "relevance", "notes", "updated_at", "sync_uuid", "deleted_at",
        ],
    ),
    (
        "spj_documents",
        &[
            "id", "doc_type", "doc_number", "doc_date", "school_name", "treasurer_name",
            "treasurer_nip", "principal_name", "principal_nip", "package_description",
            "amount_idr", "amount_words", "vendor_name", "notes", "created_at",
            "sync_uuid", "updated_at", "deleted_at",
        ],
    ),
    (
        "attendance_logs",
        &[
            "id", "student_id", "student_uuid", "academic_year", "log_date",
            "check_in_time", "status", "recorded_by_counselor_id", "recorded_by_device",
            "notes", "updated_at", "deleted_at",
        ],
    ),
    (
        "behavior_points",
        &[
            "id", "student_id", "student_uuid", "academic_year", "occurred_at",
            "category", "title", "points", "notes", "recorded_by_counselor_id",
            "recorded_by_device", "share_with_parent", "updated_at", "deleted_at",
        ],
    ),
    (
        "paired_devices",
        &[
            "device_id", "device_name", "device_type", "role", "counselor_id",
            "device_secret_hash", "is_revoked", "last_sync_at", "created_at", "updated_at",
        ],
    ),
    (
        "parent_portal_access",
        &[
            "student_id", "student_uuid", "portal_token", "portal_token_hash", "token_prefix",
            "access_pin", "access_pin_salt", "access_pin_hash", "token_version",
            "is_active", "shared_parent_note", "share_parent_note", "created_at", "updated_at",
        ],
    ),
    (
        "student_promotion_batches",
        &[
            "id", "action_type", "academic_year_before", "academic_year_after",
            "summary_label", "affected_count", "created_at", "rolled_back_at",
        ],
    ),
    (
        "student_promotion_snapshots",
        &[
            "id", "batch_id", "student_id", "previous_class", "previous_grade_level",
            "previous_status", "previous_academic_year", "previous_graduation_year",
            "new_class", "new_status", "new_graduation_year", "previous_portal_active",
        ],
    ),
];

pub fn restore_snapshot_on_conn(
    conn: &Connection,
    snapshot: &JsonValue,
    force_encrypted_pin_marker: bool,
) -> Result<(), String> {
    let tables = snapshot
        .get("tables")
        .and_then(JsonValue::as_object)
        .ok_or_else(|| "Struktur isi cadangan tidak valid.".to_string())?;
    let _settings_rows = tables
        .get("school_settings")
        .and_then(JsonValue::as_array)
        .filter(|arr| !arr.is_empty())
        .ok_or_else(|| "Struktur isi cadangan tidak valid atau kosong.".to_string())?;

    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|err| format!("Gagal memulai transaksi pemulihan cadangan: {err}"))?;

    let apply_res = (|| -> Result<(), String> {
        for (table, _) in BACKUP_TABLE_SCHEMAS.iter().rev() {
            conn.execute(&format!("DELETE FROM {table};"), [])
                .map_err(|err| format!("Gagal membersihkan tabel {table}: {err}"))?;
        }

        for (table, allowed_cols) in BACKUP_TABLE_SCHEMAS {
            let Some(rows_val) = tables.get(table) else {
                continue;
            };
            let rows = rows_val
                .as_array()
                .ok_or_else(|| format!("Format baris tabel '{table}' pada cadangan tidak valid."))?;

            for row_val in rows {
                let obj = row_val
                    .as_object()
                    .ok_or_else(|| format!("Format objek baris pada tabel '{table}' tidak valid."))?;
                if obj.is_empty() {
                    continue;
                }
                let mut cols: Vec<&str> = Vec::with_capacity(obj.len());
                let mut vals: Vec<SqlValue> = Vec::with_capacity(obj.len());
                for (col, v) in obj {
                    if !allowed_cols.contains(&col.as_str()) {
                        return Err(format!(
                            "Kolom tidak dikenal '{col}' pada tabel '{table}' ditolak."
                        ));
                    }
                    cols.push(col.as_str());
                    vals.push(json_to_sql_value(v.clone())?);
                }
                let placeholders: Vec<String> =
                    (1..=cols.len()).map(|idx| format!("${idx}")).collect();
                let insert_verb = if *table == *"attendance_logs" {
                    "INSERT OR REPLACE INTO"
                } else {
                    "INSERT INTO"
                };
                let sql = format!(
                    "{insert_verb} {table} ({}) VALUES ({});",
                    cols.join(", "),
                    placeholders.join(", ")
                );
                let mut stmt = conn
                    .prepare(&sql)
                    .map_err(|err| format!("Gagal menyiapkan penyisipan tabel '{table}': {err}"))?;
                stmt.execute(rightkit_db::rusqlite::params_from_iter(vals))
                    .map_err(|err| format!("Gagal memulihkan data tabel '{table}': {err}"))?;
            }
        }

        if force_encrypted_pin_marker {
            mark_encrypted_pin_if_settings_exist(conn);
        }
        Ok(())
    })();

    if let Err(err) = apply_res {
        let _ = conn.execute_batch("ROLLBACK;");
        return Err(err);
    }

    conn.execute_batch("COMMIT;").map_err(|err| {
        let _ = conn.execute_batch("ROLLBACK;");
        format!("Gagal menyelesaikan transaksi pemulihan cadangan: {err}")
    })
}

fn sql_ref_to_json(val: ValueRef<'_>) -> JsonValue {
    match val {
        ValueRef::Null => JsonValue::Null,
        ValueRef::Integer(i) => JsonValue::Number(Number::from(i)),
        ValueRef::Real(f) => Number::from_f64(f)
            .map(JsonValue::Number)
            .unwrap_or(JsonValue::Null),
        ValueRef::Text(bytes) => JsonValue::String(String::from_utf8_lossy(bytes).into_owned()),
        ValueRef::Blob(bytes) => JsonValue::Array(bytes.iter().copied().map(JsonValue::from).collect()),
    }
}

pub fn validate_ipc_sql(query: &str, read_only: bool) -> Result<(), String> {
    let bytes = query.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    let mut first_kw: Option<String> = None;
    let mut saw_semicolon = false;

    while i < len {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if b == b'-' && i + 1 < len && bytes[i + 1] == b'-' {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            let mut closed = false;
            while i + 1 < len {
                if bytes[i] == b'*' && bytes[i + 1] == b'/' {
                    i += 2;
                    closed = true;
                    break;
                }
                i += 1;
            }
            if !closed {
                return Err("Kueri SQL memiliki komentar blok yang tidak tertutup.".to_string());
            }
            continue;
        }

        if saw_semicolon {
            return Err("Multi-pernyataan SQL tidak diizinkan melalui IPC.".to_string());
        }

        if b == b';' {
            saw_semicolon = true;
            i += 1;
            continue;
        }

        if b == b'\'' || b == b'"' || b == b'`' {
            let quote = b;
            i += 1;
            let mut closed = false;
            while i < len {
                if bytes[i] == quote {
                    if i + 1 < len && bytes[i + 1] == quote {
                        i += 2;
                        continue;
                    }
                    i += 1;
                    closed = true;
                    break;
                }
                i += 1;
            }
            if !closed {
                return Err("Kueri SQL memiliki literal/pengenal yang tidak tertutup.".to_string());
            }
            continue;
        }

        if b == b'[' {
            i += 1;
            let mut closed = false;
            while i < len {
                if bytes[i] == b']' {
                    i += 1;
                    closed = true;
                    break;
                }
                i += 1;
            }
            if !closed {
                return Err("Kueri SQL memiliki pengenal kurung yang tidak tertutup.".to_string());
            }
            continue;
        }

        if b.is_ascii_alphabetic() || b == b'_' {
            let start = i;
            i += 1;
            while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            let word = std::str::from_utf8(&bytes[start..i]).unwrap_or("");
            let upper = word.to_ascii_uppercase();
            if matches!(
                upper.as_str(),
                "ATTACH" | "DETACH" | "PRAGMA" | "VACUUM" | "REINDEX" | "LOAD_EXTENSION"
            ) || upper.starts_with("PRAGMA_")
            {
                return Err(format!(
                    "Kata kunci SQL '{upper}' diblokir pada eksekusi IPC."
                ));
            }
            if first_kw.is_none() {
                first_kw = Some(upper);
            }
            continue;
        }

        i += 1;
    }

    match first_kw.as_deref() {
        Some("SELECT" | "WITH") if read_only => Ok(()),
        Some("INSERT" | "UPDATE" | "DELETE" | "REPLACE") if !read_only => Ok(()),
        Some(other) if read_only => Err(format!(
            "Perintah '{other}' tidak diizinkan pada db_select (hanya SELECT)."
        )),
        Some(other) => Err(format!(
            "Perintah '{other}' tidak diizinkan pada db_execute."
        )),
        None => Err("Kueri SQL tidak boleh kosong.".to_string()),
    }
}

pub fn select_on_conn(
    conn: &Connection,
    query: &str,
    bind_values: Vec<JsonValue>,
) -> Result<Vec<Map<String, JsonValue>>, String> {
    validate_ipc_sql(query, true)?;
    let mut stmt = conn
        .prepare(query)
        .map_err(|err| format!("Gagal menyiapkan kueri SELECT: {err}"))?;
    if !stmt.readonly() {
        return Err("db_select hanya mengizinkan kueri baca-saja.".to_string());
    }
    let col_names: Vec<String> = stmt
        .column_names()
        .map(ToString::to_string)
        .collect();
    bind_json_params(&mut stmt, bind_values)?;

    let mut rows = stmt.raw_query();
    let mut results = Vec::new();
    while let Some(row) = rows
        .next()
        .map_err(|err| format!("Gagal membaca hasil kueri SELECT: {err}"))?
    {
        let mut obj = Map::with_capacity(col_names.len());
        for (idx, name) in col_names.iter().enumerate() {
            let val = row
                .get_ref(idx)
                .map_err(|err| format!("Gagal mengambil nilai kolom: {err}"))?;
            obj.insert(name.clone(), sql_ref_to_json(val));
        }
        results.push(obj);
    }
    Ok(results)
}

pub fn execute_on_conn(
    conn: &Connection,
    query: &str,
    bind_values: Vec<JsonValue>,
) -> Result<ExecuteResult, String> {
    validate_ipc_sql(query, false)?;
    let is_insert = query
        .split_whitespace()
        .next()
        .is_some_and(|kw| kw.eq_ignore_ascii_case("INSERT"));
    let mut stmt = conn
        .prepare(query)
        .map_err(|err| format!("Gagal menyiapkan perintah SQL: {err}"))?;
    bind_json_params(&mut stmt, bind_values)?;
    let rows_affected = stmt
        .raw_execute()
        .map_err(|err| format!("Gagal mengeksekusi perintah SQL: {err}"))? as u64;
    let last_insert_id = if is_insert { conn.last_insert_rowid() } else { 0 };
    Ok(ExecuteResult {
        rows_affected,
        last_insert_id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let unique = format!(
                "sigurubk_db_test_{label}_{}_{}",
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

    #[test]
    fn fresh_setup_encrypts_header_blocks_wrong_pin_and_queries_dollar_params() {
        let dir = TempDirGuard::new("fresh");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;

        let init_status = inspect_status_with_paths(false, &paths).unwrap();
        assert!(!init_status.initialized);
        assert!(!init_status.unlocked);

        setup_pin_with_paths(&mut slot, &paths, "246810".to_string()).unwrap();
        assert!(slot.is_some());
        assert!(paths.salt_path.exists());
        assert_eq!(fs::read(&paths.salt_path).unwrap().len(), 16);

        let conn = slot.as_ref().unwrap();
        let insert = execute_on_conn(
            conn,
            "INSERT INTO students (nisn, full_name, gender, class_name, grade_level, status) VALUES ($1,$2,$3,$4,$5,$6);",
            vec![
                JsonValue::String("00998877".into()),
                JsonValue::String("Siswa Rahasia Enkripsi".into()),
                JsonValue::String("L".into()),
                JsonValue::String("X-A".into()),
                JsonValue::String("X".into()),
                JsonValue::String("Aktif".into()),
            ],
        )
        .unwrap();
        assert_eq!(insert.rows_affected, 1);
        assert!(insert.last_insert_id > 0);

        lock_slot(&mut slot);
        assert!(slot.is_none());

        let db_bytes = fs::read(&paths.db_path).unwrap();
        assert!(!db_bytes.starts_with(SQLITE_MAGIC));
        assert!(
            !db_bytes
                .windows(b"Siswa Rahasia".len())
                .any(|w| w == b"Siswa Rahasia")
        );

        assert!(unlock_with_paths(&mut slot, &paths, "000000".to_string()).is_err());
        assert!(slot.is_none());

        unlock_with_paths(&mut slot, &paths, "246810".to_string()).unwrap();
        let rows = select_on_conn(
            slot.as_ref().unwrap(),
            "SELECT full_name FROM students WHERE nisn = $1;",
            vec![JsonValue::String("00998877".into())],
        )
        .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["full_name"], JsonValue::String("Siswa Rahasia Enkripsi".into()));
    }

    #[test]
    fn change_pin_preserves_salt_and_rekeys_safely() {
        let dir = TempDirGuard::new("rekey");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;

        setup_pin_with_paths(&mut slot, &paths, "112233".to_string()).unwrap();
        let original_salt = fs::read(&paths.salt_path).unwrap();

        execute_on_conn(
            slot.as_ref().unwrap(),
            "INSERT INTO students (full_name, class_name) VALUES ($1, $2);",
            vec![JsonValue::String("Dewi Lestari".into()), JsonValue::String("XI-B".into())],
        )
        .unwrap();

        assert!(verify_pin_with_paths(&paths, "112233".to_string()).unwrap());
        assert!(!verify_pin_with_paths(&paths, "999999".to_string()).unwrap());

        assert!(
            change_pin_with_paths(&mut slot, &paths, "000000".to_string(), "998877".to_string())
                .is_err()
        );
        change_pin_with_paths(&mut slot, &paths, "112233".to_string(), "998877".to_string()).unwrap();

        assert_eq!(fs::read(&paths.salt_path).unwrap(), original_salt);

        lock_slot(&mut slot);
        assert!(unlock_with_paths(&mut slot, &paths, "112233".to_string()).is_err());
        unlock_with_paths(&mut slot, &paths, "998877".to_string()).unwrap();

        let rows = select_on_conn(slot.as_ref().unwrap(), "SELECT full_name FROM students;", vec![]).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["full_name"], JsonValue::String("Dewi Lestari".into()));
    }

    #[test]
    fn migrates_plaintext_legacy_db_with_pin_hash_without_data_loss() {
        let dir = TempDirGuard::new("migrate_pin");
        let paths = DbPaths::from_dir(&dir.0);
        let legacy_hash = legacy_pin_digest("135790");

        {
            let plain = Connection::open(&paths.db_path).unwrap();
            plain.execute_batch("PRAGMA journal_mode = WAL;").unwrap();
            plain.execute_batch(INITIAL_SCHEMA_SQL).unwrap();
            plain
                .execute(
                    "INSERT INTO school_settings (id, school_name, pin_hash) VALUES (1, 'SMAN Uji Lama', ?1);",
                    [&*legacy_hash],
                )
                .unwrap();
            plain
                .execute(
                    "INSERT INTO students (full_name, class_name) VALUES ('Siswa Lama Terlindungi', 'XII-IPA-1');",
                    [],
                )
                .unwrap();
        }

        let status = inspect_status_with_paths(false, &paths).unwrap();
        assert!(status.needs_migration);
        assert!(status.has_legacy_pin);
        assert_eq!(status.school_name, "SMAN Uji Lama");

        let mut slot: Option<Connection> = None;
        assert!(setup_pin_with_paths(&mut slot, &paths, "999999".to_string()).is_err());
        assert!(unlock_with_paths(&mut slot, &paths, "000000".to_string()).is_err());
        assert!(is_plaintext_sqlite(&paths.db_path).unwrap());

        unlock_with_paths(&mut slot, &paths, "135790".to_string()).unwrap();
        assert!(!is_plaintext_sqlite(&paths.db_path).unwrap());
        assert!(paths.salt_path.exists());
        assert!(!temp_sibling(&paths.db_path, "plain.bak").exists());
        assert!(!temp_sibling(&paths.db_path, "enc.tmp").exists());
        assert!(!temp_sibling(&paths.db_path, "old.tmp").exists());

        lock_slot(&mut slot);
        assert!(unlock_with_paths(&mut slot, &paths, "000000".to_string()).is_err());
        unlock_with_paths(&mut slot, &paths, "135790".to_string()).unwrap();

        let rows = select_on_conn(slot.as_ref().unwrap(), "SELECT full_name FROM students;", vec![]).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(
            rows[0]["full_name"],
            JsonValue::String("Siswa Lama Terlindungi".into())
        );
    }

    #[test]
    fn migrates_plaintext_legacy_db_without_pin_hash_on_setup_pin() {
        let dir = TempDirGuard::new("migrate_nopin");
        let paths = DbPaths::from_dir(&dir.0);

        {
            let plain = Connection::open(&paths.db_path).unwrap();
            plain.execute_batch(INITIAL_SCHEMA_SQL).unwrap();
            plain
                .execute("INSERT INTO school_settings (id, school_name, pin_hash) VALUES (1, 'SMP Tanpa PIN', '');", [])
                .unwrap();
            plain
                .execute(
                    "INSERT INTO students (full_name, class_name) VALUES ('Siswa Tanpa PIN Awal', 'VII-A');",
                    [],
                )
                .unwrap();
        }

        let status = inspect_status_with_paths(false, &paths).unwrap();
        assert!(status.needs_migration);
        assert!(!status.has_legacy_pin);

        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "654321".to_string()).unwrap();
        assert!(!is_plaintext_sqlite(&paths.db_path).unwrap());

        lock_slot(&mut slot);
        unlock_with_paths(&mut slot, &paths, "654321".to_string()).unwrap();

        let rows = select_on_conn(slot.as_ref().unwrap(), "SELECT full_name FROM students;", vec![]).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(
            rows[0]["full_name"],
            JsonValue::String("Siswa Tanpa PIN Awal".into())
        );
    }

    #[test]
    fn schema_migration_is_idempotent_and_preserves_existing_data() {
        let dir = TempDirGuard::new("schema_upgrade");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "246810".to_string()).unwrap();

        {
            let conn = slot.as_ref().unwrap();
            conn.execute(
                "INSERT INTO students (nisn, full_name, class_name, status) VALUES ('990011', 'Ani Lestari', 'X-A', 'Aktif');",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO student_inbox (student_name, class_name, category, message) VALUES ('Ani Lestari', 'X-A', 'Belajar', 'Butuh konseling');",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO rpl_documents (
                    academic_year, semester, target_class, service_component, service_domain,
                    topic, skkpd_goal, method, media, evaluation_json
                 ) VALUES (
                    '2026/2027', 'Ganjil', 'X-A', 'Perencanaan Individual', 'Karier',
                    'Perencanaan Karier', 'Wawasan Kesiapan Karir', 'Diskusi', 'PPT',
                    '{\"status\":\"Terlaksana\",\"revisionNote\":\"Perlu pengayaan alumni\"}'
                 );",
                [],
            )
            .unwrap();
            // Simulasikan skema lebih lama (user_version = 1) untuk memastikan migrasi idempoten berjalan aman.
            conn.execute_batch("PRAGMA user_version = 1;").unwrap();
        }
        lock_slot(&mut slot);

        unlock_with_paths(&mut slot, &paths, "246810".to_string()).unwrap();
        let conn = slot.as_ref().unwrap();
        let ver: u32 = conn.query_row("PRAGMA user_version;", [], |r| r.get(0)).unwrap();
        assert_eq!(ver, CURRENT_DB_SCHEMA_VERSION);
        let st_count: i64 = conn.query_row("SELECT count(*) FROM students;", [], |r| r.get(0)).unwrap();
        let inbox_count: i64 = conn.query_row("SELECT count(*) FROM student_inbox;", [], |r| r.get(0)).unwrap();
        assert_eq!(st_count, 1);
        assert_eq!(inbox_count, 1);
        let (rpl_status, rpl_pop, rpl_note): (String, String, Option<String>) = conn
            .query_row(
                "SELECT status, komponen_pop, catatan_evaluasi FROM rpl_documents WHERE topic = 'Perencanaan Karier';",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(rpl_status, "terlaksana");
        assert_eq!(rpl_pop, "Peminatan & Perencanaan Individual");
        assert_eq!(rpl_note.as_deref(), Some("Perlu pengayaan alumni"));
        let cal_mode: String = conn
            .query_row("SELECT mode FROM calendar_integrations WHERE id = 1;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(cal_mode, "none");
        let intv_status: String = conn
            .query_row("SELECT intervention_status FROM students WHERE nisn = '990011';", [], |r| r.get(0))
            .unwrap();
        assert_eq!(intv_status, "none");
        conn.execute(
            "UPDATE students SET intervention_status = 'in_progress', intervention_updated_at = datetime('now') WHERE nisn = '990011';",
            [],
        )
        .unwrap();
        let intv_after: String = conn
            .query_row("SELECT intervention_status FROM students WHERE nisn = '990011';", [], |r| r.get(0))
            .unwrap();
        assert_eq!(intv_after, "in_progress");
        let hide_don: i64 = conn
            .query_row("SELECT hide_sidebar_donation FROM school_settings WHERE id = 1;", [], |r| r.get(0))
            .unwrap_or(0);
        assert_eq!(hide_don, 0);
    }

    #[test]
    fn unlocks_legacy_v5_encrypted_db_with_old_pin_and_migrates_safely_to_v7() {
        let dir = TempDirGuard::new("v5_unlock_upgrade");
        let paths = DbPaths::from_dir(&dir.0);

        // Bangun database terenkripsi persis skema v5 (tanpa kolom tracker RPL, synced_at, maupun tabel kalender)
        let salt = generate_salt().unwrap();
        let hex_key = derive_key_hex("123456", &salt).unwrap();
        write_salt_atomic(&paths.salt_path, &salt).unwrap();

        {
            let v5_conn = Connection::open(&paths.db_path).unwrap();
            apply_key_pragma(&v5_conn, "key", &hex_key).unwrap();
            v5_conn
                .execute_batch(
                    "CREATE TABLE school_settings (
                        id INTEGER PRIMARY KEY CHECK (id = 1),
                        department_name TEXT NOT NULL DEFAULT '',
                        school_name TEXT NOT NULL DEFAULT 'SMA Negeri 1 Nusantara',
                        npsn TEXT NOT NULL DEFAULT '',
                        education_level TEXT NOT NULL DEFAULT 'SMA',
                        address TEXT NOT NULL DEFAULT '',
                        phone_email TEXT NOT NULL DEFAULT '',
                        logo_base64 TEXT NOT NULL DEFAULT '',
                        principal_name TEXT NOT NULL DEFAULT '',
                        principal_nip TEXT NOT NULL DEFAULT '',
                        coordinator_name TEXT NOT NULL DEFAULT '',
                        counselor_name TEXT NOT NULL DEFAULT '',
                        counselor_nip TEXT NOT NULL DEFAULT '',
                        counselors_json TEXT NOT NULL DEFAULT '[]',
                        pin_hash TEXT NOT NULL DEFAULT '',
                        auto_lock_minutes INTEGER NOT NULL DEFAULT 5,
                        letter_counter INTEGER NOT NULL DEFAULT 0,
                        confirm_student_delete INTEGER NOT NULL DEFAULT 1,
                        hide_sidebar_donation INTEGER NOT NULL DEFAULT 0,
                        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
                    );
                    CREATE TABLE students (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        nisn TEXT NOT NULL DEFAULT '',
                        nis TEXT NOT NULL DEFAULT '',
                        full_name TEXT NOT NULL,
                        gender TEXT NOT NULL DEFAULT 'L',
                        class_name TEXT NOT NULL,
                        grade_level TEXT NOT NULL DEFAULT '',
                        cohort_year TEXT NOT NULL DEFAULT '',
                        birth_place_date TEXT NOT NULL DEFAULT '',
                        address TEXT NOT NULL DEFAULT '',
                        parent_name TEXT NOT NULL DEFAULT '',
                        parent_phone TEXT NOT NULL DEFAULT '',
                        family_condition TEXT NOT NULL DEFAULT '',
                        is_kip INTEGER NOT NULL DEFAULT 0,
                        risk_flag INTEGER NOT NULL DEFAULT 0,
                        status TEXT NOT NULL DEFAULT 'Aktif',
                        intervention_status TEXT NOT NULL DEFAULT 'none',
                        intervention_updated_at TEXT NOT NULL DEFAULT '',
                        created_at TEXT NOT NULL DEFAULT (datetime('now')),
                        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
                    );
                    CREATE TABLE rpl_documents (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        academic_year TEXT NOT NULL,
                        semester TEXT NOT NULL,
                        target_class TEXT NOT NULL,
                        service_component TEXT NOT NULL,
                        service_domain TEXT NOT NULL,
                        topic TEXT NOT NULL,
                        skkpd_goal TEXT NOT NULL,
                        purpose TEXT NOT NULL DEFAULT '',
                        method TEXT NOT NULL,
                        media TEXT NOT NULL,
                        steps_json TEXT NOT NULL DEFAULT '{}',
                        lkpd_text TEXT NOT NULL DEFAULT '',
                        evaluation_json TEXT NOT NULL DEFAULT '{}',
                        created_at TEXT NOT NULL DEFAULT (datetime('now'))
                    );
                    INSERT INTO school_settings (id, school_name, pin_hash)
                    VALUES (1, 'SMA Lama v5', 'encrypted:argon2id');
                    INSERT INTO students (nisn, full_name, class_name, grade_level, status)
                    VALUES ('555001', 'Budi Santoso', 'XII-A', 'XII', 'Aktif');
                    INSERT INTO rpl_documents (
                        academic_year, semester, target_class, service_component, service_domain,
                        topic, skkpd_goal, method, media, evaluation_json
                    ) VALUES (
                        '2025/2026', 'Ganjil', 'XII-A', 'Perencanaan Individual', 'Karier',
                        'Karier Impian', 'Wawasan dan Kesiapan Karier', 'Diskusi', 'Slide',
                        '{\"status\":\"Terlaksana\",\"revisionNote\":\"Respon siswa baik\"}'
                    );
                    PRAGMA user_version = 5;",
                )
                .unwrap();
        }

        let status = inspect_status_with_paths(false, &paths).unwrap();
        assert!(status.initialized);
        assert!(status.encrypted);
        assert!(!status.unlocked);
        assert!(!status.needs_migration);

        let mut slot: Option<Connection> = None;
        let wrong_err = unlock_with_paths(&mut slot, &paths, "000000".to_string()).unwrap_err();
        assert!(wrong_err.contains("PIN keamanan salah"));

        unlock_with_paths(&mut slot, &paths, "123456".to_string()).unwrap();
        let conn = slot.as_ref().unwrap();

        let ver: u32 = conn.query_row("PRAGMA user_version;", [], |r| r.get(0)).unwrap();
        assert_eq!(ver, CURRENT_DB_SCHEMA_VERSION);

        let student_name: String = conn
            .query_row("SELECT full_name FROM students WHERE nisn = '555001';", [], |r| r.get(0))
            .unwrap();
        assert_eq!(student_name, "Budi Santoso");

        let (rpl_status, rpl_pop, rpl_note): (String, String, Option<String>) = conn
            .query_row(
                "SELECT status, komponen_pop, catatan_evaluasi FROM rpl_documents WHERE topic = 'Karier Impian';",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(rpl_status, "terlaksana");
        assert_eq!(rpl_pop, "Peminatan & Perencanaan Individual");
        assert_eq!(rpl_note.as_deref(), Some("Respon siswa baik"));

        let idx_exists: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_rpl_status';",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(idx_exists, 1);

        // Kunci lalu buka ulang lagi untuk memastikan migrasi idempoten
        lock_slot(&mut slot);
        unlock_with_paths(&mut slot, &paths, "123456".to_string()).unwrap();
    }

    #[test]
    fn ipc_sql_guard_blocks_attach_detach_pragma_and_stacked_queries() {
        let dir = TempDirGuard::new("sql_guard");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "246810".to_string()).unwrap();
        let conn = slot.as_ref().unwrap();

        for bad_select in [
            "PRAGMA user_version;",
            "/*komentar*/ PRAGMA cipher_version;",
            "ATTACH DATABASE 'evil.db' AS evil;",
            "DETACH DATABASE main;",
            "SELECT * FROM pragma_table_info('students');",
            "SELECT 1; PRAGMA user_version;",
            "DELETE FROM students;",
        ] {
            assert!(
                select_on_conn(conn, bad_select, vec![]).is_err(),
                "harus memblokir select: {bad_select}"
            );
        }

        for bad_exec in [
            "PRAGMA foreign_keys = OFF;",
            "-- comment\nATTACH DATABASE 'evil.db' AS evil;",
            "DETACH DATABASE main;",
            "INSERT INTO students (full_name, class_name) VALUES ('A', 'X'); PRAGMA user_version = 0;",
            "SELECT * FROM students;",
        ] {
            assert!(
                execute_on_conn(conn, bad_exec, vec![]).is_err(),
                "harus memblokir execute: {bad_exec}"
            );
        }

        // Kueri sah (termasuk kata PRAGMA di dalam parameter/literal string) tetap berjalan normal
        execute_on_conn(
            conn,
            "INSERT INTO students (full_name, class_name) VALUES ($1, $2);",
            vec![JsonValue::String("Budi PRAGMA".into()), JsonValue::String("X-1".into())],
        )
        .unwrap();
        let rows = select_on_conn(
            conn,
            "SELECT full_name FROM students WHERE full_name != 'PRAGMA';",
            vec![],
        )
        .unwrap();
        assert_eq!(rows.len(), 1);
    }

    #[test]
    fn swap_migrated_db_files_rolls_back_without_orphan_salt() {
        let dir = TempDirGuard::new("migrate_rollback");
        let paths = DbPaths::from_dir(&dir.0);

        {
            let plain = Connection::open(&paths.db_path).unwrap();
            plain
                .execute_batch(
                    "CREATE TABLE students (id INTEGER PRIMARY KEY, full_name TEXT NOT NULL);
                     INSERT INTO students (full_name) VALUES ('Siswa Plaintext');",
                )
                .unwrap();
        }
        assert!(is_plaintext_sqlite(&paths.db_path).unwrap());

        let missing_enc_tmp = temp_sibling(&paths.db_path, "missing_enc.tmp");
        let old_tmp = temp_sibling(&paths.db_path, "old.tmp");
        let salt = [7u8; 16];

        let err = swap_migrated_db_files(&paths, &missing_enc_tmp, &old_tmp, &salt).unwrap_err();
        assert!(err.contains("Gagal mengganti database lama"));
        assert!(!paths.salt_path.exists(), "file .salt yatim harus ikut terhapus");
        assert!(paths.db_path.exists(), "database plaintext lama harus dikembalikan");
        assert!(is_plaintext_sqlite(&paths.db_path).unwrap());

        let check = Connection::open(&paths.db_path).unwrap();
        let name: String = check
            .query_row("SELECT full_name FROM students WHERE id = 1;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(name, "Siswa Plaintext");
    }

    #[test]
    fn open_verified_encrypted_conn_rolls_back_partial_schema_on_error() {
        let dir = TempDirGuard::new("schema_tx_rollback");
        let paths = DbPaths::from_dir(&dir.0);
        let salt = generate_salt().unwrap();
        write_salt_atomic(&paths.salt_path, &salt).unwrap();
        let hex_key = derive_key_hex("123456", &salt).unwrap();

        {
            let raw = Connection::open(&paths.db_path).unwrap();
            apply_key_pragma(&raw, "key", &hex_key).unwrap();
            // Buat rpl_documents sebagai VIEW agar ALTER TABLE di ensure_schema_columns gagal setelah INITIAL_SCHEMA_SQL berjalan.
            raw.execute_batch(
                "CREATE TABLE dummy_src (id INTEGER PRIMARY KEY);
                 CREATE VIEW rpl_documents AS SELECT id FROM dummy_src;
                 PRAGMA user_version = 5;",
            )
            .unwrap();
        }

        let err = open_verified_encrypted_conn(&paths.db_path, &hex_key).unwrap_err();
        assert!(
            err.contains("Gagal memastikan skema database SI Guru BK")
                || err.contains("Gagal memperbarui kolom"),
            "error tak terduga: {err}"
        );

        let inspect = Connection::open(&paths.db_path).unwrap();
        apply_key_pragma(&inspect, "key", &hex_key).unwrap();
        let ver: u32 = inspect
            .query_row("PRAGMA user_version;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ver, 5, "PRAGMA user_version harus di-rollback bila skema gagal");
        let tbl_count: i64 = inspect
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name IN ('school_settings', 'calendar_integrations');",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tbl_count, 0, "tabel baru dari transaksi skema harus di-rollback");
    }

    #[test]
    fn restore_snapshot_rolls_back_atomically_and_blocks_unknown_columns() {
        let dir = TempDirGuard::new("snapshot_tx");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "123456".to_string()).unwrap();
        let conn = slot.as_ref().unwrap();

        conn.execute(
            "INSERT INTO students (nisn, full_name, class_name, grade_level, status)
             VALUES ('0081111111', 'Siswa Asli', 'X-A', 'X', 'Aktif');",
            [],
        )
        .unwrap();

        // 1. Tolak nama kolom asing dan pastikan DELETE sebelumnya ikut ter-rollback penuh
        let bad_col_snap = serde_json::json!({
            "tables": {
                "school_settings": [{ "id": 1, "school_name": "Sekolah Rusak" }],
                "students": [{
                    "id": 1,
                    "full_name": "Siswa Baru",
                    "class_name": "X-B",
                    "injected_col) VALUES (1); --": "x"
                }]
            }
        });
        let err_col = restore_snapshot_on_conn(conn, &bad_col_snap, true).unwrap_err();
        assert!(err_col.contains("Kolom tidak dikenal"));

        let count_after_col_err: i64 = conn
            .query_row("SELECT count(*) FROM students;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count_after_col_err, 1);
        let name_after_col_err: String = conn
            .query_row("SELECT full_name FROM students LIMIT 1;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(name_after_col_err, "Siswa Asli");

        // 2. Kegagalan SQL di tabel kedua (misal FK gagal di akpd_responses) me-rollback school_settings & students
        let fk_fail_snap = serde_json::json!({
            "tables": {
                "school_settings": [{ "id": 1, "school_name": "Sekolah Terganti" }],
                "students": [{ "id": 10, "full_name": "Siswa Pengganti", "class_name": "XI-A" }],
                "akpd_responses": [{ "id": 1, "academic_year": "2026/2027", "student_id": 9999 }]
            }
        });
        assert!(restore_snapshot_on_conn(conn, &fk_fail_snap, true).is_err());

        let kept_name: String = conn
            .query_row("SELECT full_name FROM students LIMIT 1;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(kept_name, "Siswa Asli");

        // 3. Snapshot valid tersimpan atomik beserta penanda PIN terenkripsi
        let valid_snap = serde_json::json!({
            "tables": {
                "school_settings": [{ "id": 1, "school_name": "SMA Pemulihan Sukses", "pin_hash": "plain" }],
                "students": [{ "id": 20, "nisn": "0082222222", "full_name": "Siswa Pulih", "class_name": "XII-A" }]
            }
        });
        restore_snapshot_on_conn(conn, &valid_snap, true).unwrap();
        let restored_student: String = conn
            .query_row("SELECT full_name FROM students WHERE id = 20;", [], |r| r.get(0))
            .unwrap();
        let restored_pin_hash: String = conn
            .query_row("SELECT pin_hash FROM school_settings WHERE id = 1;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(restored_student, "Siswa Pulih");
        assert_eq!(restored_pin_hash, ENCRYPTED_PIN_MARKER);
    }

    #[test]
    fn migrates_default_coordinator_and_legacy_team_without_data_loss() {
        let dir = TempDirGuard::new("migrate_counselors_v11");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "112233".to_string()).unwrap();

        {
            let conn = slot.as_ref().unwrap();
            conn.execute(
                "INSERT INTO school_settings (
                    id, school_name, counselor_name, counselor_nip, counselors_json, active_academic_year, pin_hash
                 ) VALUES (
                    1, 'SMAN 1 Nusantara', 'Dra. Ratna Dewi, M.Pd', '197901012005012001',
                    '[{\"id\":\"2\",\"name\":\"Budi Santoso, S.Pd\",\"nip\":\"198502022010011002\",\"classes\":\"X-B, X-C\"}]',
                    '2026/2027', 'encrypted:argon2id'
                 );",
                [],
            )
            .unwrap();
            conn.execute("DELETE FROM bk_class_assignments;", []).unwrap();
            conn.execute("DELETE FROM bk_counselors;", []).unwrap();
            conn.execute_batch("PRAGMA user_version = 10;").unwrap();
        }
        lock_slot(&mut slot);

        unlock_with_paths(&mut slot, &paths, "112233".to_string()).unwrap();
        let conn = slot.as_ref().unwrap();
        let ver: u32 = conn.query_row("PRAGMA user_version;", [], |r| r.get(0)).unwrap();
        assert_eq!(ver, CURRENT_DB_SCHEMA_VERSION);

        let (coord_name, coord_nip, coord_role): (String, String, String) = conn
            .query_row(
                "SELECT name, nip, role FROM bk_counselors WHERE id = 'counselor-default';",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(coord_name, "Dra. Ratna Dewi, M.Pd");
        assert_eq!(coord_nip, "197901012005012001");
        assert_eq!(coord_role, "koordinator");

        let legacy_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM bk_counselors WHERE name = 'Budi Santoso, S.Pd' AND role = 'guru_bk';",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(legacy_count, 1);

        let assign_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM bk_class_assignments WHERE academic_year = '2026/2027' AND class_name IN ('X-B', 'X-C');",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(assign_count, 2);
    }

    #[test]
    fn sync_ready_migration_is_idempotent_and_backfills_without_data_loss() {
        let dir = TempDirGuard::new("sync_ready_mig");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "123456".to_string()).unwrap();

        {
            let conn = slot.as_ref().unwrap();
            conn.execute(
                "INSERT INTO students (nisn, full_name, class_name, status, sync_uuid, updated_at)
                 VALUES ('9901', 'Siswa Lama', 'X-A', 'active', NULL, '');",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO alumni_tracer (student_id, status, institution_name, sync_uuid, updated_at)
                 VALUES ('9901', 'kuliah', 'ITB', NULL, '');",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO spj_documents (doc_type, doc_number, doc_date, amount_idr, sync_uuid, updated_at)
                 VALUES ('kuitansi', '099/TEST/2026', '2026-09-01', 500000, NULL, NULL);",
                [],
            )
            .unwrap();

            // Jalankan migrasi dua kali untuk memastikan idempotensi penuh
            ensure_schema_columns(conn).unwrap();
            ensure_schema_columns(conn).unwrap();

            for tbl in SYNC_READY_TABLES {
                let (suuid, uat): (String, String) = conn
                    .query_row(
                        &format!("SELECT COALESCE(MAX(sync_uuid), ''), COALESCE(MAX(updated_at), '') FROM {tbl};"),
                        [],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .unwrap_or_default();
                if matches!(*tbl, "students" | "alumni_tracer" | "spj_documents") {
                    assert!(!suuid.trim().is_empty(), "sync_uuid kosong pada {tbl}");
                    assert!(!uat.trim().is_empty(), "updated_at kosong pada {tbl}");
                }
            }

            let student_name: String = conn
                .query_row("SELECT full_name FROM students WHERE nisn = '9901';", [], |r| r.get(0))
                .unwrap();
            assert_eq!(student_name, "Siswa Lama");

            let new_tables: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('attendance_logs', 'behavior_points', 'paired_devices', 'parent_portal_access');",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(new_tables, 4);

            let mut share_stmt = conn.prepare("PRAGMA table_info(bk_case_documents);").unwrap();
            let share_col_exists = share_stmt
                .query_map([], |r| r.get::<_, String>(1))
                .unwrap()
                .filter_map(Result::ok)
                .any(|c| c == "share_with_parent");
            assert!(share_col_exists);
        }
    }

    #[test]
    fn deduplicate_attendance_logs_keeps_latest_valid_and_enforces_unique_index() {
        let dir = TempDirGuard::new("att_dedup");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "123456".to_string()).unwrap();
        let conn = slot.as_ref().unwrap();

        conn.execute(
            "INSERT INTO students (nisn, full_name, class_name, status, sync_uuid)
             VALUES ('1001', 'Andi', 'X-A', 'active', 'stu-and-1');",
            [],
        )
        .unwrap();
        let sid = conn.last_insert_rowid();

        // Simulate legacy table without unique constraint by dropping unique indexes and recreating without UNIQUE
        conn.execute_batch(
            "DROP TABLE attendance_logs;
             CREATE TABLE attendance_logs (
                id TEXT PRIMARY KEY,
                student_id INTEGER NOT NULL,
                student_uuid TEXT NOT NULL,
                academic_year TEXT NOT NULL,
                log_date TEXT NOT NULL,
                check_in_time TEXT,
                status TEXT NOT NULL,
                recorded_by_counselor_id TEXT,
                recorded_by_device TEXT NOT NULL DEFAULT 'desktop',
                notes TEXT,
                updated_at TEXT NOT NULL,
                deleted_at TEXT
             );
             INSERT INTO attendance_logs (id, student_id, student_uuid, academic_year, log_date, status, updated_at, deleted_at)
             VALUES ('a-old', 1, 'stu-and-1', '2025/2026', '2026-10-01', 'alpa', '2026-10-01T07:00:00.000Z', NULL),
                    ('a-new', 1, 'stu-and-1', '2025/2026', '2026-10-01', 'hadir', '2026-10-01T08:00:00.000Z', NULL),
                    ('a-del', 1, 'old-uuid', '2025/2026', '2026-10-01', 'sakit', '2026-10-01T09:00:00.000Z', '2026-10-01T09:00:00.000Z');",
        )
        .unwrap();

        ensure_sync_ready_schema(conn).unwrap();

        let (cnt, kept_id, kept_status): (i64, String, String) = conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM attendance_logs WHERE student_id = ?1 AND log_date = '2026-10-01'),
                        id, status
                 FROM attendance_logs WHERE student_id = ?1 AND log_date = '2026-10-01';",
                [sid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(cnt, 1);
        assert_eq!(kept_id, "a-new");
        assert_eq!(kept_status, "hadir");

        let dup_insert = conn.execute(
            "INSERT INTO attendance_logs (id, student_id, student_uuid, academic_year, log_date, status, updated_at)
             VALUES ('a-dup', ?1, 'stu-and-1', '2025/2026', '2026-10-01', 'izin', '2026-10-01T10:00:00.000Z');",
            [sid],
        );
        assert!(dup_insert.is_err());
    }

    #[test]
    fn migrates_legacy_students_table_with_13_fields_and_promotion_tables() {
        let dir = TempDirGuard::new("migrate_students_v15");
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;
        setup_pin_with_paths(&mut slot, &paths, "123456".to_string()).unwrap();

        {
            let conn = slot.as_ref().unwrap();
            conn.execute_batch(
                "PRAGMA foreign_keys = OFF;
                 DROP TABLE IF EXISTS student_promotion_snapshots;
                 DROP TABLE IF EXISTS student_promotion_batches;
                 DROP TABLE students;
                 CREATE TABLE students (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    nisn TEXT NOT NULL DEFAULT '',
                    full_name TEXT NOT NULL,
                    gender TEXT NOT NULL DEFAULT 'L',
                    class_name TEXT NOT NULL,
                    grade_level TEXT NOT NULL DEFAULT '',
                    birth_place_date TEXT NOT NULL DEFAULT '',
                    address TEXT NOT NULL DEFAULT '',
                    parent_name TEXT NOT NULL DEFAULT '',
                    parent_phone TEXT NOT NULL DEFAULT '',
                    family_condition TEXT NOT NULL DEFAULT '',
                    is_kip INTEGER NOT NULL DEFAULT 0,
                    risk_flag INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL DEFAULT 'active',
                    created_at TEXT NOT NULL DEFAULT (datetime('now'))
                 );
                 INSERT INTO students (nisn, full_name, gender, class_name, grade_level, birth_place_date, address, parent_name, parent_phone, is_kip, status)
                 VALUES ('0071234567', 'Siswa Lawas', 'L', 'XI-A', 'XI', 'Surabaya, 12-05-2010', 'Jl. Lawas', 'Pak Agus', '08123456789', 1, 'active');
                 PRAGMA user_version = 8;
                 PRAGMA foreign_keys = ON;",
            )
            .unwrap();

            // Run twice to verify full idempotency
            ensure_schema_columns(conn).unwrap();
            ensure_schema_columns(conn).unwrap();

            let ver: u32 = conn.query_row("PRAGMA user_version;", [], |r| r.get(0)).unwrap();
            assert_eq!(ver, CURRENT_DB_SCHEMA_VERSION);

            let (bp, bd, fnm, fwa, pstat, liv): (String, String, String, String, String, String) = conn
                .query_row(
                    "SELECT birth_place, birth_date, father_or_guardian_name, father_or_guardian_wa, parent_status, living_with
                     FROM students WHERE nisn = '0071234567';",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
                )
                .unwrap();
            assert_eq!(bp, "Surabaya");
            assert_eq!(bd, "2010-05-12");
            assert_eq!(fnm, "Pak Agus");
            assert_eq!(fwa, "08123456789");
            assert_eq!(pstat, "");
            assert_eq!(liv, "");

            let batch_tbl_cnt: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('student_promotion_batches', 'student_promotion_snapshots');",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(batch_tbl_cnt, 2);
        }
    }
}
