import { AKPD_BANK_SOAL } from '../data/bkInstruments';
import { isTauriRuntime, type SqlExecutor } from './client';

export async function seedDatabase(db: SqlExecutor): Promise<void> {
  const initialPinMarker = isTauriRuntime() ? 'encrypted:argon2id' : '';
  await db.execute(
    `INSERT OR IGNORE INTO school_settings (
      id, department_name, school_name, npsn, education_level,
      address, phone_email, principal_name, principal_nip,
      coordinator_name, counselor_name, counselor_nip,
      counselors_json, pin_hash, auto_lock_minutes, letter_counter
    ) VALUES (
      1, '', 'SMA Negeri 1 Nusantara', '', 'SMA',
      '', '', '', '',
      '', '', '',
      '[]', $1, 5, 0
    );`,
    [initialPinMarker],
  );

  const existing = await db.select<{ id: string; package_key?: string; statement: string }[]>(
    'SELECT id, package_key, statement FROM akpd_questions;',
  );
  const existingMap = new Map(existing.map((r) => [r.id, r]));

  const needsUpsert = AKPD_BANK_SOAL.filter((item) => {
    const found = existingMap.get(item.id);
    return !found || found.package_key !== item.packageKey || found.statement !== item.statement;
  });

  if (needsUpsert.length > 0) {
    const CHUNK = 50;
    for (let i = 0; i < needsUpsert.length; i += CHUNK) {
      const slice = needsUpsert.slice(i, i + CHUNK);
      const valuesSql: string[] = [];
      const binds: unknown[] = [];
      let p = 1;
      for (const item of slice) {
        valuesSql.push(`($${p},$${p + 1},$${p + 2},$${p + 3},$${p + 4},$${p + 5},$${p + 6},$${p + 7},$${p + 8},$${p + 9},$${p + 10})`);
        binds.push(
          item.id,
          item.packageKey,
          item.level,
          item.gradeLevel,
          item.domain,
          item.itemNumber,
          item.statement,
          item.skkpdAspect,
          item.defaultRplTopic,
          item.recommendedComponent,
          item.isCritical ? 1 : 0,
        );
        p += 11;
      }
      await db.execute(
        `INSERT INTO akpd_questions (
          id, package_key, level, grade_level, domain, item_number, statement,
          skkpd_aspect, default_rpl_topic, recommended_component, is_critical
        ) VALUES ${valuesSql.join(', ')}
        ON CONFLICT(id) DO UPDATE SET
          package_key = excluded.package_key,
          level = excluded.level,
          grade_level = excluded.grade_level,
          domain = excluded.domain,
          item_number = excluded.item_number,
          statement = excluded.statement,
          skkpd_aspect = excluded.skkpd_aspect,
          default_rpl_topic = excluded.default_rpl_topic,
          recommended_component = excluded.recommended_component,
          is_critical = excluded.is_critical;`,
        binds,
      );
    }
  }

  // Hapus butir placeholder lama jika tidak ada respons historis yang masih merujuknya.
  const staleRows = existing.filter((r) => !r.package_key);
  if (staleRows.length > 0) {
    const responses = await db.select<{ id: number }[]>('SELECT id FROM akpd_responses LIMIT 1;');
    if (responses.length === 0) {
      await db.execute(`DELETE FROM akpd_questions WHERE package_key = '';`);
    }
  }

  await db.execute(`INSERT OR IGNORE INTO calendar_integrations (id) VALUES (1);`);

  const existingCounselors = await db.select<{ id: string }[]>(
    'SELECT id FROM bk_counselors LIMIT 1;',
  );
  if (existingCounselors.length === 0) {
    const settingsRows = await db.select<
      {
        counselor_name?: string;
        counselor_nip?: string;
        coordinator_name?: string;
      }[]
    >('SELECT counselor_name, counselor_nip, coordinator_name FROM school_settings WHERE id = 1;');
    const st = settingsRows[0];
    const defaultName =
      (st?.counselor_name ?? '').trim() ||
      (st?.coordinator_name ?? '').trim() ||
      'Koordinator BK';
    const defaultNip = (st?.counselor_nip ?? '').trim();
    await db.execute(
      `INSERT OR IGNORE INTO bk_counselors (
        id, name, nip, role, phone, is_active
      ) VALUES ('counselor-default', $1, $2, 'koordinator', '', 1);`,
      [defaultName, defaultNip],
    );
  }
}

export async function seedDemoBrowserDatabase(db: SqlExecutor, forceReset = false): Promise<void> {
  await seedDatabase(db);
  if (!forceReset) {
    const existing = await db.select<{ id: number }[]>('SELECT id FROM students LIMIT 1;');
    if (existing.length > 0) return;
  }

  await db.execute(
    `UPDATE school_settings SET
      department_name = 'DINAS PENDIDIKAN PROVINSI JAWA TIMUR',
      school_name = 'SMA Negeri 1 Nusantara (Mode Demo)',
      npsn = '20532100',
      education_level = 'SMA',
      address = 'Jl. Pendidikan No. 45, Kota Nusantara',
      phone_email = '(031) 555-0145 • bk@sman1nusantara.sch.id',
      institution_header_line1 = 'PEMERINTAH PROVINSI JAWA TIMUR',
      institution_header_line2 = 'DINAS PENDIDIKAN',
      school_phone = '(031) 555-0145',
      school_email = 'bk@sman1nusantara.sch.id',
      school_website = 'https://sman1nusantara.sch.id',
      principal_name = 'Drs. H. Ahmad Fauzi, M.Pd.',
      principal_nip = '196805121993031004',
      coordinator_name = 'Dra. Siti Rahmawati, M.Pd.',
      counselor_name = 'Dra. Siti Rahmawati, M.Pd.',
      counselor_nip = '197908142006042018',
      active_academic_year = '2026/2027'
     WHERE id = 1;`,
  );

  await db.execute('DELETE FROM sociometry_choices;');
  await db.execute('DELETE FROM sociometry_sessions;');
  await db.execute('DELETE FROM alumni_tracer;');
  await db.execute('DELETE FROM spj_documents;');
  await db.execute('DELETE FROM bk_case_documents;');
  await db.execute('DELETE FROM bk_journals;');
  await db.execute('DELETE FROM rpl_documents;');
  await db.execute('DELETE FROM akpd_responses;');
  await db.execute('DELETE FROM bk_class_assignments;');
  await db.execute('DELETE FROM bk_counselors;');
  await db.execute('DELETE FROM students;');

  await db.execute(
    `INSERT INTO bk_counselors (id, name, nip, role, phone, is_active) VALUES
      ('demo-bk-1', 'Dra. Siti Rahmawati, M.Pd.', '197908142006042018', 'koordinator', '081234567801', 1),
      ('demo-bk-2', 'Rizky Pratama, S.Pd., Gr.', '199304212020121007', 'guru_bk', '081234567802', 1);`,
  );
  await db.execute(
    `INSERT INTO bk_class_assignments (id, counselor_id, academic_year, class_name) VALUES
      ('demo-asg-1', 'demo-bk-1', '2026/2027', 'X-A'),
      ('demo-asg-2', 'demo-bk-2', '2026/2027', 'XI-A');`,
  );

  await db.execute(
    `INSERT INTO students (id, nisn, full_name, gender, class_name, grade_level, cohort_year, status, graduation_year, is_kip, risk_flag) VALUES
      (1, '00910001', 'Alya Putri Maharani', 'P', 'X-A', '10', '2026', 'active', NULL, 0, 0),
      (2, '00910002', 'Bagas Dwi Saputra', 'L', 'X-A', '10', '2026', 'active', NULL, 1, 0),
      (3, '00910003', 'Citra Kirana Dewi', 'P', 'X-A', '10', '2026', 'active', NULL, 0, 0),
      (4, '00910004', 'Dimas Aditya Pratama', 'L', 'X-A', '10', '2026', 'active', NULL, 0, 1),
      (5, '00910005', 'Eka Nurul Hidayah', 'P', 'X-A', '10', '2026', 'active', NULL, 0, 0),
      (6, '00820001', 'Farhan Hakim', 'L', 'XI-A', '11', '2025', 'active', NULL, 0, 0),
      (7, '00820002', 'Gita Permata Sari', 'P', 'XI-A', '11', '2025', 'active', NULL, 0, 0),
      (8, '00820003', 'Hendra Wijaya', 'L', 'XI-A', '11', '2025', 'active', NULL, 1, 1),
      (9, '00820004', 'Intan Lestari', 'P', 'XI-A', '11', '2025', 'active', NULL, 0, 0),
      (10, '00730001', 'Nadia Kusuma Wardani', 'P', 'XII-IPA-1', '12', '2023', 'alumni', '2026', 0, 0),
      (11, '00730002', 'Rafi Akbar Maulana', 'L', 'XII-IPA-1', '12', '2023', 'alumni', '2026', 0, 0),
      (12, '00730003', 'Salsabila Azzahra', 'P', 'XII-IPA-1', '12', '2023', 'alumni', '2026', 1, 0),
      (13, '00730004', 'Taufik Hidayatullah', 'L', 'XII-IPA-1', '12', '2023', 'alumni', '2025', 0, 0);`,
  );

  await db.execute(
    `INSERT INTO alumni_tracer (student_id, status, institution_name, major_or_role, city, relevance, notes) VALUES
      ('10', 'kuliah', 'Universitas Airlangga', 'S1 Psikologi', 'Surabaya', 'sesuai', 'Lolos SNBP'),
      ('11', 'bekerja', 'PT Telkom Akses', 'Junior Network Technician', 'Malang', 'cukup', 'Kontrak tetap'),
      ('12', 'wirausaha', 'Dapur Azzahra Nusantara', 'Owner Kuliner', 'Sidoarjo', 'sesuai', 'UMKM mandiri'),
      ('13', 'kursus', 'BBPVP Sidoarjo', 'Desain Grafis & UI', 'Sidoarjo', 'sesuai', 'Pelatihan sertifikasi');`,
  );

  await db.execute(
    `INSERT INTO sociometry_sessions (
      id, academic_year, class_name, title, criterion, criteria_question, max_choices, session_date, counselor_id, weighting_mode, negative_enabled, max_negative, choices_json
    ) VALUES (
      1, '2026/2027', 'X-A', 'Pemetaan Teman Belajar Kelompok', 'Teman Belajar Kelompok',
      'Siapa 3 teman di kelas yang paling nyaman diajak belajar kelompok?', 3, '2026-10-05', 'demo-bk-1', 'rank', 0, 1, '[]'
    );`,
  );
  await db.execute(
    `INSERT INTO sociometry_choices (session_id, chooser_student_id, chosen_student_id, choice_rank, choice_type) VALUES
      (1, 1, 3, 1, 'positive'),
      (1, 1, 2, 2, 'positive'),
      (1, 2, 1, 1, 'positive'),
      (1, 3, 1, 1, 'positive'),
      (1, 3, 2, 2, 'positive'),
      (1, 5, 1, 1, 'positive');`,
  );

  await db.execute(
    `INSERT INTO rpl_documents (
      id, academic_year, semester, target_class, service_component, komponen_pop, service_domain,
      topic, skkpd_goal, purpose, method, media, steps_json, lkpd_text, evaluation_json, status, counselor_id
    ) VALUES (
      1, '2026/2027', 'Ganjil', 'X-A', 'Bimbingan Klasikal', 'Layanan Dasar', 'Belajar',
      'Strategi Manajemen Waktu & Gaya Belajar Efektif', 'Kematangan Intelektual',
      'Peserta didik mampu menyusun jadwal belajar harian secara mandiri.', 'Diskusi Kelompok & Simulasi',
      'Slide Interaktif & LKPD', '{}', 'Susun jadwal belajar mingguan.', '{}', 'terlaksana', 'demo-bk-1'
    );`,
  );
  await db.execute(
    `INSERT INTO bk_journals (
      tanggal, waktu_jp, bidang_layanan, komponen_layanan, jenis_kegiatan, sasaran,
      jumlah_peserta, jumlah_laki, jumlah_perempuan, uraian_kegiatan, hasil_tindak_lanjut, source_type, source_id, counselor_id
    ) VALUES (
      '2026-10-02', '2 JP', 'Belajar', 'Layanan Dasar', 'Bimbingan Klasikal', 'Kelas X-A',
      5, 2, 3, 'Pelaksanaan layanan manajemen waktu belajar Deep Learning.', 'Siswa menyusun target belajar mingguan.', 'rpl', 1, 'demo-bk-1'
    );`,
  );
  await db.execute(
    `INSERT INTO spj_documents (
      id, doc_type, doc_number, doc_date, school_name, treasurer_name, treasurer_nip,
      principal_name, principal_nip, package_description, amount_idr, amount_words, vendor_name, notes
    ) VALUES (
      1, 'kuitansi', '001/KWT-BOS/X/2026', '2026-10-10', 'SMA Negeri 1 Nusantara (Mode Demo)',
      'Dewi Sartika, S.E.', '198402102010012011', 'Drs. H. Ahmad Fauzi, M.Pd.', '196805121993031004',
      'Pengadaan & Lisensi Tahunan Aplikasi Administrasi Guru BK (SI Guru BK Desktop)',
      1500000, 'Satu Juta Lima Ratus Ribu Rupiah', 'CV Edukasi Digital Nusantara', 'Pembayaran RKAS BOSP Komponen Layanan BK'
    );`,
  );
}
