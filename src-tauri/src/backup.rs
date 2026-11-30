use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::{self, Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rightkit_db::rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};
use zeroize::Zeroizing;

use crate::db::{
    DbPaths, create_consistent_db_snapshot, is_plaintext_file,
    replace_database_from_verified_pair,
};

pub const ARCHIVE_FORMAT: &str = "sigurubk-archive-v1";
pub const ARCHIVE_VERSION: u32 = 1;
const MAX_MANIFEST_BYTES: u64 = 64 * 1024;
pub(crate) const MAX_DB_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub format: String,
    pub version: u32,
    pub created_at: String,
    pub school_name: String,
    pub db_size: u64,
    pub salt_size: u64,
    pub db_sha256: String,
    pub salt_sha256: String,
}

pub struct TempDirGuard(pub PathBuf);

impl TempDirGuard {
    pub fn in_dir(base_dir: &Path, label: &str) -> Result<Self, String> {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = base_dir.join(format!(".sigurubk_tmp_{label}_{}_{}", std::process::id(), nanos));
        fs::create_dir_all(&dir)
            .map_err(|_| "Gagal membuat direktori kerja sementara untuk cadangan.".to_string())?;
        Ok(Self(dir))
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn unix_to_ymdhms(secs: u64) -> (i64, u32, u32, u32, u32, u32) {
    let days = (secs / 86_400) as i64;
    let rem = (secs % 86_400) as u32;
    let hour = rem / 3_600;
    let min = (rem % 3_600) / 60;
    let sec = rem % 60;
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
    (year, m, d, hour, min, sec)
}

pub fn format_utc_iso(unix_secs: u64) -> String {
    let (y, m, d, hh, mm, ss) = unix_to_ymdhms(unix_secs);
    format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}Z")
}

pub fn format_utc_filename_stamp(unix_secs: u64) -> String {
    let (y, m, d, hh, mm, ss) = unix_to_ymdhms(unix_secs);
    format!("{y:04}{m:02}{d:02}-{hh:02}{mm:02}{ss:02}Z")
}

fn sha256_file_hex(path: &Path) -> Result<(u64, String), String> {
    let mut file = File::open(path)
        .map_err(|_| "Gagal membuka berkas untuk menghitung checksum SHA-256.".to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|_| "Gagal membaca berkas saat verifikasi SHA-256.".to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok((total, hex))
}

fn copy_capped_with_sha256<R: io::Read>(
    mut reader: R,
    dest_path: &Path,
    max_bytes: u64,
) -> Result<(u64, String), String> {
    let mut out = File::create(dest_path)
        .map_err(|_| "Gagal mengekstrak berkas dari arsip cadangan.".to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|_| "Gagal membaca entri arsip .sigurubk.".to_string())?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > max_bytes {
            return Err("Ukuran isi berkas .sigurubk melebihi batas aman yang diizinkan.".to_string());
        }
        hasher.update(&buf[..n]);
        out.write_all(&buf[..n])
            .map_err(|_| "Gagal menulis berkas sementara hasil ekstraksi.".to_string())?;
    }
    out.sync_all()
        .map_err(|_| "Gagal menyinkronkan berkas hasil ekstraksi.".to_string())?;

    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok((total, hex))
}

fn constant_time_eq_str(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.bytes().zip(b.bytes()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn create_backup_archive(
    slot: &mut Option<Connection>,
    paths: &DbPaths,
    output_zip_path: &Path,
) -> Result<BackupManifest, String> {
    let work_parent = paths
        .db_path
        .parent()
        .or_else(|| output_zip_path.parent())
        .unwrap_or_else(|| Path::new("."));
    let tmp_dir = TempDirGuard::in_dir(work_parent, "pack")?;
    let snap_db = tmp_dir.0.join("sigurubk.db");
    let snap_salt = tmp_dir.0.join("sigurubk.salt");

    let school_name = create_consistent_db_snapshot(slot, paths, &snap_db, &snap_salt)?;
    let (db_size, db_sha256) = sha256_file_hex(&snap_db)?;
    let (salt_size, salt_sha256) = sha256_file_hex(&snap_salt)?;
    if salt_size != 16 || db_size == 0 {
        return Err("Snapshot cadangan tidak valid atau kosong.".to_string());
    }

    let manifest = BackupManifest {
        format: ARCHIVE_FORMAT.to_string(),
        version: ARCHIVE_VERSION,
        created_at: format_utc_iso(now_unix_secs()),
        school_name,
        db_size,
        salt_size,
        db_sha256,
        salt_sha256,
    };
    let manifest_bytes = serde_json::to_vec_pretty(&manifest)
        .map_err(|_| "Gagal membuat manifest.json cadangan.".to_string())?;

    if let Some(parent) = output_zip_path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)
            .map_err(|_| "Gagal menyiapkan folder tujuan berkas cadangan.".to_string())?;
    }
    let tmp_zip = output_zip_path.with_extension("sigurubk.tmp");
    let _ = fs::remove_file(&tmp_zip);

    let write_res = (|| -> Result<(), String> {
        let file = File::create(&tmp_zip)
            .map_err(|_| "Gagal membuat berkas arsip .sigurubk.".to_string())?;
        let mut writer = ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);

        writer
            .start_file("manifest.json", options)
            .map_err(|_| "Gagal memulai entri manifest.json pada arsip .sigurubk.".to_string())?;
        writer
            .write_all(&manifest_bytes)
            .map_err(|_| "Gagal menulis manifest.json ke arsip .sigurubk.".to_string())?;

        writer
            .start_file("sigurubk.salt", options)
            .map_err(|_| "Gagal menambahkan sigurubk.salt ke arsip .sigurubk.".to_string())?;
        let mut salt_file = File::open(&snap_salt)
            .map_err(|_| "Gagal membaca snapshot sigurubk.salt.".to_string())?;
        io::copy(&mut salt_file, &mut writer)
            .map_err(|_| "Gagal menyalin sigurubk.salt ke arsip .sigurubk.".to_string())?;

        writer
            .start_file("sigurubk.db", options)
            .map_err(|_| "Gagal menambahkan sigurubk.db ke arsip .sigurubk.".to_string())?;
        let mut db_file =
            File::open(&snap_db).map_err(|_| "Gagal membaca snapshot sigurubk.db.".to_string())?;
        io::copy(&mut db_file, &mut writer)
            .map_err(|_| "Gagal menyalin sigurubk.db ke arsip .sigurubk.".to_string())?;

        let finished = writer
            .finish()
            .map_err(|_| "Gagal menyelesaikan penulisan arsip .sigurubk.".to_string())?;
        finished
            .sync_all()
            .map_err(|_| "Gagal menyinkronkan arsip .sigurubk ke disk.".to_string())?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_zip);
        return Err(err);
    }

    if output_zip_path.exists() {
        let _ = fs::remove_file(output_zip_path);
    }
    fs::rename(&tmp_zip, output_zip_path).map_err(|_| {
        let _ = fs::remove_file(&tmp_zip);
        "Gagal menyimpan berkas arsip .sigurubk akhir.".to_string()
    })?;

    Ok(manifest)
}

fn inspect_and_extract_backup(
    archive_path: &Path,
    dest_dir: &Path,
) -> Result<(BackupManifest, PathBuf, PathBuf), String> {
    let file = File::open(archive_path)
        .map_err(|_| "Gagal membuka berkas cadangan .sigurubk.".to_string())?;
    let mut archive = ZipArchive::new(file)
        .map_err(|_| "Berkas bukan arsip .sigurubk (ZIP) yang valid atau korup.".to_string())?;

    let manifest: BackupManifest = {
        let entry = archive
            .by_name("manifest.json")
            .map_err(|_| "Arsip .sigurubk tidak memiliki manifest.json.".to_string())?;
        if entry.size() > MAX_MANIFEST_BYTES {
            return Err("Ukuran manifest.json tidak wajar.".to_string());
        }
        let mut buf = Vec::new();
        entry
            .take(MAX_MANIFEST_BYTES + 1)
            .read_to_end(&mut buf)
            .map_err(|_| "Gagal membaca manifest.json dari arsip .sigurubk.".to_string())?;
        if buf.len() as u64 > MAX_MANIFEST_BYTES {
            return Err("Ukuran manifest.json melebihi batas aman.".to_string());
        }
        serde_json::from_slice(&buf)
            .map_err(|_| "Format manifest.json di dalam arsip .sigurubk tidak valid.".to_string())?
    };

    if manifest.format != ARCHIVE_FORMAT || manifest.version != ARCHIVE_VERSION {
        return Err("Versi format arsip .sigurubk tidak didukung.".to_string());
    }
    if manifest.salt_size != 16 || manifest.db_size == 0 || manifest.db_size > MAX_DB_ARCHIVE_BYTES {
        return Err("Metadata ukuran berkas di manifest.json tidak valid.".to_string());
    }

    let ext_salt = dest_dir.join("sigurubk.salt");
    {
        let entry = archive
            .by_name("sigurubk.salt")
            .map_err(|_| "Arsip .sigurubk tidak lengkap (sigurubk.salt hilang).".to_string())?;
        let (actual_size, actual_sha) = copy_capped_with_sha256(entry, &ext_salt, 16)?;
        if actual_size != manifest.salt_size
            || !constant_time_eq_str(&actual_sha, &manifest.salt_sha256.to_ascii_lowercase())
        {
            return Err(
                "Checksum SHA-256 sigurubk.salt rusak atau tidak cocok; pemulihan dibatalkan."
                    .to_string(),
            );
        }
    }

    let ext_db = dest_dir.join("sigurubk.db");
    {
        let entry = archive
            .by_name("sigurubk.db")
            .map_err(|_| "Arsip .sigurubk tidak lengkap (sigurubk.db hilang).".to_string())?;
        let (actual_size, actual_sha) =
            copy_capped_with_sha256(entry, &ext_db, manifest.db_size)?;
        if actual_size != manifest.db_size
            || !constant_time_eq_str(&actual_sha, &manifest.db_sha256.to_ascii_lowercase())
        {
            return Err(
                "Checksum SHA-256 sigurubk.db rusak atau file telah dimodifikasi; pemulihan dibatalkan."
                    .to_string(),
            );
        }
    }

    if is_plaintext_file(&ext_db)? {
        return Err("Arsip .sigurubk berisi database tidak terenkripsi; ditolak demi keamanan.".to_string());
    }

    Ok((manifest, ext_db, ext_salt))
}

pub fn inspect_backup_archive(archive_path: &Path) -> Result<BackupManifest, String> {
    let work_parent = archive_path.parent().unwrap_or_else(|| Path::new("."));
    let tmp_dir = TempDirGuard::in_dir(work_parent, "inspect")?;
    let (manifest, _, _) = inspect_and_extract_backup(archive_path, &tmp_dir.0)?;
    Ok(manifest)
}

pub fn inspect_backup_archive_when_unlocked(
    slot: &Option<Connection>,
    archive_path: &Path,
) -> Result<BackupManifest, String> {
    if slot.is_none() {
        return Err(
            "Brankas database masih terkunci. Buka kunci dengan PIN terlebih dahulu untuk memeriksa cadangan."
                .to_string(),
        );
    }
    inspect_backup_archive(archive_path)
}

pub fn restore_backup_archive(
    slot: &mut Option<Connection>,
    paths: &DbPaths,
    archive_path: &Path,
    pin: impl Into<Zeroizing<String>>,
) -> Result<BackupManifest, String> {
    let pin = pin.into();
    if slot.is_none() {
        return Err(
            "Brankas database masih terkunci. Buka kunci dengan PIN terlebih dahulu sebelum memulihkan cadangan."
                .to_string(),
        );
    }
    let work_parent = paths
        .db_path
        .parent()
        .or_else(|| archive_path.parent())
        .unwrap_or_else(|| Path::new("."));
    let tmp_dir = TempDirGuard::in_dir(work_parent, "restore")?;
    let (manifest, ext_db, ext_salt) = inspect_and_extract_backup(archive_path, &tmp_dir.0)?;
    replace_database_from_verified_pair(slot, paths, &ext_db, &ext_salt, pin)?;
    Ok(manifest)
}

pub fn restore_backup_archive_checked(
    slot: &mut Option<Connection>,
    paths: &DbPaths,
    archive_path: &Path,
    pin: impl Into<Zeroizing<String>>,
    cleanup_after: Option<bool>,
    allowed_staging_path: &Path,
) -> Result<BackupManifest, String> {
    let pin = pin.into();
    if slot.is_none() {
        return Err(
            "Brankas database masih terkunci. Buka kunci dengan PIN terlebih dahulu sebelum memulihkan cadangan."
                .to_string(),
        );
    }
    if cleanup_after == Some(true) && archive_path != allowed_staging_path {
        return Err(
            "Penghapusan berkas otomatis hanya diizinkan untuk berkas staging pemulihan aplikasi."
                .to_string(),
        );
    }
    let manifest = restore_backup_archive(slot, paths, archive_path, pin)?;
    if cleanup_after == Some(true) && archive_path == allowed_staging_path {
        let _ = fs::remove_file(archive_path);
    }
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{
        change_pin_with_paths, execute_on_conn, lock_slot, select_on_conn, setup_pin_with_paths,
        unlock_with_paths,
    };
    use serde_json::Value as JsonValue;

    #[test]
    fn utc_formatting_matches_epoch_and_known_date() {
        assert_eq!(format_utc_iso(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_utc_iso(1_700_000_000), "2023-11-14T22:13:20Z");
        assert_eq!(format_utc_filename_stamp(1_700_000_000), "20231114-221320Z");
    }

    #[test]
    fn creates_sigurubk_zip_archive_with_valid_manifest_and_hashes() {
        let dir = TempDirGuard::in_dir(&std::env::temp_dir(), "backup_create").unwrap();
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;

        setup_pin_with_paths(&mut slot, &paths, "123456".to_string()).unwrap();
        execute_on_conn(
            slot.as_ref().unwrap(),
            "INSERT INTO school_settings (id, school_name) VALUES (1, 'SMA Uji Backup') ON CONFLICT(id) DO UPDATE SET school_name = excluded.school_name;",
            vec![],
        )
        .unwrap();
        execute_on_conn(
            slot.as_ref().unwrap(),
            "INSERT INTO students (full_name, class_name) VALUES ($1, $2);",
            vec![JsonValue::String("Budi Santoso".into()), JsonValue::String("XI-A".into())],
        )
        .unwrap();

        let archive_path = dir.0.join("hasil.sigurubk");
        let manifest = create_backup_archive(&mut slot, &paths, &archive_path).unwrap();
        assert_eq!(manifest.format, ARCHIVE_FORMAT);
        assert_eq!(manifest.school_name, "SMA Uji Backup");
        assert_eq!(manifest.salt_size, 16);
        assert!(manifest.db_size > 0);

        let inspected = inspect_backup_archive(&archive_path).unwrap();
        assert_eq!(inspected.db_sha256, manifest.db_sha256);
        assert_eq!(inspected.salt_sha256, manifest.salt_sha256);

        let file = File::open(&archive_path).unwrap();
        let mut zip = ZipArchive::new(file).unwrap();
        assert_eq!(zip.len(), 3);
        let mut db_bytes = Vec::new();
        zip.by_name("sigurubk.db").unwrap().read_to_end(&mut db_bytes).unwrap();
        assert!(!db_bytes.starts_with(b"SQLite format 3\0"));
        assert!(
            !db_bytes
                .windows(b"Budi Santoso".len())
                .any(|w| w == b"Budi Santoso")
        );
    }

    #[test]
    fn rejects_corrupted_checksum_without_touching_active_db() {
        let dir = TempDirGuard::in_dir(&std::env::temp_dir(), "backup_corrupt").unwrap();
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;

        setup_pin_with_paths(&mut slot, &paths, "223344".to_string()).unwrap();
        execute_on_conn(
            slot.as_ref().unwrap(),
            "INSERT INTO students (full_name, class_name) VALUES ($1, $2);",
            vec![JsonValue::String("Siswa Aktif Aman".into()), JsonValue::String("X-1".into())],
        )
        .unwrap();

        let archive_path = dir.0.join("cadangan.sigurubk");
        create_backup_archive(&mut slot, &paths, &archive_path).unwrap();

        // Rusak 1 byte di dalam entri sigurubk.db tanpa memperbarui SHA-256 pada manifest.json.
        let corrupted_path = dir.0.join("rusak.sigurubk");
        {
            let src = ZipArchive::new(File::open(&archive_path).unwrap()).unwrap();
            let dst = File::create(&corrupted_path).unwrap();
            let mut writer = ZipWriter::new(dst);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);

            let mut src = src;
            for name in ["manifest.json", "sigurubk.salt", "sigurubk.db"] {
                let mut buf = Vec::new();
                src.by_name(name).unwrap().read_to_end(&mut buf).unwrap();
                if name == "sigurubk.db" {
                    let mid = buf.len() / 2;
                    buf[mid] ^= 0xFF;
                }
                writer.start_file(name, opts).unwrap();
                writer.write_all(&buf).unwrap();
            }
            writer.finish().unwrap();
        }

        let err = restore_backup_archive(&mut slot, &paths, &corrupted_path, "223344".to_string())
            .unwrap_err();
        assert!(err.contains("Checksum SHA-256"), "pesan tak terduga: {err}");

        let rows = select_on_conn(slot.as_ref().unwrap(), "SELECT full_name FROM students;", vec![])
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["full_name"], JsonValue::String("Siswa Aktif Aman".into()));
    }

    #[test]
    fn restore_verifies_pin_rejects_wrong_pin_safely_and_restores_right_pin() {
        let dir = TempDirGuard::in_dir(&std::env::temp_dir(), "backup_restore").unwrap();
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;

        setup_pin_with_paths(&mut slot, &paths, "112233".to_string()).unwrap();
        execute_on_conn(
            slot.as_ref().unwrap(),
            "INSERT INTO students (full_name, class_name) VALUES ($1, $2);",
            vec![JsonValue::String("Siswa Dari Backup".into()), JsonValue::String("XII-A".into())],
        )
        .unwrap();

        let archive_path = dir.0.join("titik_pulih.sigurubk");
        create_backup_archive(&mut slot, &paths, &archive_path).unwrap();

        // Ubah isi database aktif dan ganti PIN agar berbeda dengan arsip cadangan.
        execute_on_conn(
            slot.as_ref().unwrap(),
            "INSERT INTO students (full_name, class_name) VALUES ($1, $2);",
            vec![JsonValue::String("Siswa Baru Lokal".into()), JsonValue::String("XII-B".into())],
        )
        .unwrap();
        change_pin_with_paths(&mut slot, &paths, "112233".to_string(), "998877".to_string())
            .unwrap();

        // PIN salah harus ditolak tanpa merusak database aktif atau memutus koneksi aktif.
        assert!(
            restore_backup_archive(&mut slot, &paths, &archive_path, "000000".to_string()).is_err()
        );
        let rows_before =
            select_on_conn(slot.as_ref().unwrap(), "SELECT full_name FROM students;", vec![])
                .unwrap();
        assert_eq!(rows_before.len(), 2);

        // PIN cadangan yang benar memulihkan data dan kembali memakai PIN cadangan tersebut.
        restore_backup_archive(&mut slot, &paths, &archive_path, "112233".to_string()).unwrap();
        let rows_after =
            select_on_conn(slot.as_ref().unwrap(), "SELECT full_name FROM students;", vec![])
                .unwrap();
        assert_eq!(rows_after.len(), 1);
        assert_eq!(
            rows_after[0]["full_name"],
            JsonValue::String("Siswa Dari Backup".into())
        );

        lock_slot(&mut slot);
        assert!(unlock_with_paths(&mut slot, &paths, "998877".to_string()).is_err());
        unlock_with_paths(&mut slot, &paths, "112233".to_string()).unwrap();
    }

    #[test]
    fn rejects_inspect_and_restore_when_locked_and_blocks_cleanup_outside_staging() {
        let dir = TempDirGuard::in_dir(&std::env::temp_dir(), "backup_guard").unwrap();
        let paths = DbPaths::from_dir(&dir.0);
        let mut slot: Option<Connection> = None;

        setup_pin_with_paths(&mut slot, &paths, "112233".to_string()).unwrap();
        execute_on_conn(
            slot.as_ref().unwrap(),
            "INSERT INTO students (full_name, class_name) VALUES ($1, $2);",
            vec![JsonValue::String("Siswa Cadangan".into()), JsonValue::String("X-A".into())],
        )
        .unwrap();

        let outside_archive = dir.0.join("cadangan_luar.sigurubk");
        create_backup_archive(&mut slot, &paths, &outside_archive).unwrap();

        let staging_path = crate::gdrive::restore_staging_path(&dir.0);
        fs::copy(&outside_archive, &staging_path).unwrap();

        // 1. Saat brankas terkunci, inspeksi dan restore wajib ditolak
        lock_slot(&mut slot);
        assert!(inspect_backup_archive_when_unlocked(&slot, &outside_archive).is_err());
        assert!(restore_backup_archive(&mut slot, &paths, &outside_archive, "112233".to_string()).is_err());
        assert!(
            restore_backup_archive_checked(
                &mut slot,
                &paths,
                &outside_archive,
                "112233".to_string(),
                Some(false),
                &staging_path,
            )
            .is_err()
        );
        assert!(outside_archive.exists());

        // 2. Saat brankas terbuka, cleanup_after = Some(true) di luar restore_staging_path ditolak & file tetap utuh
        unlock_with_paths(&mut slot, &paths, "112233".to_string()).unwrap();
        let err = restore_backup_archive_checked(
            &mut slot,
            &paths,
            &outside_archive,
            "112233".to_string(),
            Some(true),
            &staging_path,
        )
        .unwrap_err();
        assert!(err.contains("staging"), "pesan tak terduga: {err}");
        assert!(outside_archive.exists());

        // 3. cleanup_after = Some(true) tepat pada restore_staging_path diizinkan dan menghapus staging setelah pulih
        restore_backup_archive_checked(
            &mut slot,
            &paths,
            &staging_path,
            "112233".to_string(),
            Some(true),
            &staging_path,
        )
        .unwrap();
        assert!(!staging_path.exists());
    }
}
