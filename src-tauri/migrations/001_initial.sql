-- Skema database SQLite lokal SI Guru BK — Sistem Informasi Guru BK (13 tabel terpadu sesuai PRD §5)

CREATE TABLE IF NOT EXISTS school_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  department_name TEXT NOT NULL DEFAULT '',
  school_name TEXT NOT NULL DEFAULT 'SMA Negeri 1 Nusantara',
  npsn TEXT NOT NULL DEFAULT '',
  education_level TEXT NOT NULL DEFAULT 'SMA',
  address TEXT NOT NULL DEFAULT '',
  phone_email TEXT NOT NULL DEFAULT '',
  logo_base64 TEXT NOT NULL DEFAULT '',
  institution_header_line1 TEXT NOT NULL DEFAULT '',
  institution_header_line2 TEXT NOT NULL DEFAULT '',
  school_phone TEXT NOT NULL DEFAULT '',
  school_email TEXT NOT NULL DEFAULT '',
  school_website TEXT NOT NULL DEFAULT '',
  logo_left_data_url TEXT NOT NULL DEFAULT '',
  logo_right_data_url TEXT NOT NULL DEFAULT '',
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
  active_academic_year TEXT NOT NULL DEFAULT '2025/2026',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS students (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nisn TEXT NOT NULL DEFAULT '',
  nis TEXT NOT NULL DEFAULT '',
  full_name TEXT NOT NULL,
  gender TEXT NOT NULL DEFAULT 'L',
  class_name TEXT NOT NULL,
  grade_level TEXT NOT NULL DEFAULT '',
  cohort_year TEXT NOT NULL DEFAULT '',
  birth_place_date TEXT NOT NULL DEFAULT '',
  birth_place TEXT NOT NULL DEFAULT '',
  birth_date TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  parent_name TEXT NOT NULL DEFAULT '',
  parent_phone TEXT NOT NULL DEFAULT '',
  father_or_guardian_name TEXT NOT NULL DEFAULT '',
  mother_name TEXT NOT NULL DEFAULT '',
  father_or_guardian_wa TEXT NOT NULL DEFAULT '',
  mother_wa TEXT NOT NULL DEFAULT '',
  parent_status TEXT NOT NULL DEFAULT '',
  living_with TEXT NOT NULL DEFAULT '',
  family_condition TEXT NOT NULL DEFAULT '',
  is_kip INTEGER NOT NULL DEFAULT 0,
  risk_flag INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  graduation_year TEXT,
  intervention_status TEXT NOT NULL DEFAULT 'none',
  intervention_updated_at TEXT NOT NULL DEFAULT '',
  synced_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_students_nisn_unique
  ON students(nisn)
  WHERE trim(nisn) <> '';
CREATE INDEX IF NOT EXISTS idx_students_class ON students(class_name);

CREATE TABLE IF NOT EXISTS akpd_questions (
  id TEXT PRIMARY KEY,
  package_key TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL,
  grade_level TEXT NOT NULL DEFAULT '',
  domain TEXT NOT NULL,
  item_number INTEGER NOT NULL,
  statement TEXT NOT NULL,
  skkpd_aspect TEXT NOT NULL,
  default_rpl_topic TEXT NOT NULL,
  recommended_component TEXT NOT NULL DEFAULT 'Layanan Dasar',
  is_critical INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS akpd_responses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  academic_year TEXT NOT NULL,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  package_key TEXT NOT NULL DEFAULT '',
  answers_json TEXT NOT NULL DEFAULT '[]',
  score_pribadi INTEGER NOT NULL DEFAULT 0,
  score_sosial INTEGER NOT NULL DEFAULT 0,
  score_belajar INTEGER NOT NULL DEFAULT 0,
  score_karier INTEGER NOT NULL DEFAULT 0,
  submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
  synced_at TEXT NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_akpd_year_student
  ON akpd_responses(academic_year, student_id);

CREATE TABLE IF NOT EXISTS sociometry_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  academic_year TEXT NOT NULL,
  class_name TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  criterion TEXT NOT NULL DEFAULT '',
  criteria_question TEXT NOT NULL,
  max_choices INTEGER NOT NULL DEFAULT 3,
  session_date TEXT NOT NULL DEFAULT '',
  counselor_id TEXT,
  weighting_mode TEXT NOT NULL DEFAULT 'equal',
  negative_enabled INTEGER NOT NULL DEFAULT 0,
  negative_criteria TEXT NOT NULL DEFAULT '',
  max_negative INTEGER NOT NULL DEFAULT 1,
  choices_json TEXT NOT NULL DEFAULT '[]',
  synced_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_sociometry_class
  ON sociometry_sessions(academic_year, class_name);

CREATE TABLE IF NOT EXISTS sociometry_choices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES sociometry_sessions(id) ON DELETE CASCADE,
  chooser_student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  chosen_student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  choice_rank INTEGER NOT NULL DEFAULT 1,
  choice_type TEXT NOT NULL DEFAULT 'positive' CHECK (choice_type IN ('positive', 'negative')),
  UNIQUE(session_id, chooser_student_id, chosen_student_id, choice_type)
);

CREATE INDEX IF NOT EXISTS idx_sociometry_choices_session
  ON sociometry_choices(session_id, choice_type);

CREATE TABLE IF NOT EXISTS other_assessments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  assessment_type TEXT NOT NULL,
  result_summary TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  taken_at TEXT NOT NULL DEFAULT (datetime('now')),
  synced_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_other_assessments_student
  ON other_assessments(student_id, assessment_type);

CREATE TABLE IF NOT EXISTS custom_instruments (
  id TEXT PRIMARY KEY,
  instrument_type TEXT NOT NULL,
  title TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'FULL',
  scale_mode TEXT NOT NULL DEFAULT 'LIKERT_3',
  is_active INTEGER NOT NULL DEFAULT 1,
  item_count INTEGER NOT NULL DEFAULT 0,
  open_questions_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS custom_instrument_items (
  id TEXT PRIMARY KEY,
  instrument_id TEXT NOT NULL REFERENCES custom_instruments(id) ON DELETE CASCADE,
  item_number INTEGER NOT NULL,
  domain_code TEXT NOT NULL,
  domain_label TEXT NOT NULL DEFAULT '',
  statement TEXT NOT NULL DEFAULT '',
  scoring_direction TEXT NOT NULL DEFAULT 'positif',
  option_a_label TEXT NOT NULL DEFAULT '',
  option_b_label TEXT NOT NULL DEFAULT '',
  option_c_label TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_custom_items_inst
  ON custom_instrument_items(instrument_id, item_number);

CREATE TABLE IF NOT EXISTS rpl_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  academic_year TEXT NOT NULL,
  semester TEXT NOT NULL DEFAULT '',
  target_class TEXT NOT NULL,
  service_component TEXT NOT NULL,
  komponen_pop TEXT NOT NULL DEFAULT 'Layanan Dasar',
  service_domain TEXT NOT NULL,
  topic TEXT NOT NULL,
  skkpd_goal TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL,
  media TEXT NOT NULL,
  steps_json TEXT NOT NULL DEFAULT '{}',
  lkpd_text TEXT NOT NULL DEFAULT '',
  evaluation_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft',
  tanggal_rencana TEXT,
  waktu_mulai TEXT,
  waktu_selesai TEXT,
  tanggal_realisasi TEXT,
  catatan_evaluasi TEXT,
  google_event_id TEXT,
  last_synced_at TEXT,
  satuan_pendidikan TEXT NOT NULL DEFAULT '',
  kelas_semester TEXT NOT NULL DEFAULT '',
  jenis_layanan TEXT NOT NULL DEFAULT 'Bimbingan Klasikal',
  alokasi_waktu TEXT NOT NULL DEFAULT '2 JP x @ 45 Menit',
  tanggal_pelaksanaan TEXT NOT NULL DEFAULT '',
  status_pelaksanaan TEXT NOT NULL DEFAULT 'Rencana',
  counselor_id TEXT,
  identifikasi_layanan TEXT NOT NULL DEFAULT '',
  dimensi_profil_lulusan TEXT NOT NULL DEFAULT '[]',
  capaian_layanan TEXT NOT NULL DEFAULT '',
  tujuan_umum TEXT NOT NULL DEFAULT '',
  tujuan_khusus TEXT NOT NULL DEFAULT '',
  praktik_pedagogis TEXT NOT NULL DEFAULT '',
  mitra_layanan TEXT NOT NULL DEFAULT '',
  lingkungan_ruang_fisik TEXT NOT NULL DEFAULT '',
  lingkungan_ruang_virtual TEXT NOT NULL DEFAULT '',
  lingkungan_budaya_belajar TEXT NOT NULL DEFAULT '',
  pemanfaatan_digital TEXT NOT NULL DEFAULT '',
  kegiatan_awal TEXT NOT NULL DEFAULT '',
  inti_memahami TEXT NOT NULL DEFAULT '',
  inti_mengaplikasi TEXT NOT NULL DEFAULT '',
  inti_merefleksi TEXT NOT NULL DEFAULT '',
  kegiatan_penutup TEXT NOT NULL DEFAULT '',
  asesmen_proses TEXT NOT NULL DEFAULT '',
  asesmen_hasil TEXT NOT NULL DEFAULT '',
  catatan_tindak_lanjut TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_rpl_period
  ON rpl_documents(academic_year, semester);

CREATE TABLE IF NOT EXISTS bk_journals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tanggal TEXT NOT NULL,
  waktu_jp TEXT NOT NULL DEFAULT '',
  bidang_layanan TEXT NOT NULL DEFAULT 'Pribadi',
  komponen_layanan TEXT NOT NULL DEFAULT 'Layanan Dasar',
  jenis_kegiatan TEXT NOT NULL,
  sasaran TEXT NOT NULL DEFAULT '',
  jumlah_peserta INTEGER NOT NULL DEFAULT 0,
  jumlah_laki INTEGER NOT NULL DEFAULT 0,
  jumlah_perempuan INTEGER NOT NULL DEFAULT 0,
  uraian_kegiatan TEXT NOT NULL DEFAULT '',
  hasil_tindak_lanjut TEXT NOT NULL DEFAULT '',
  source_type TEXT NOT NULL DEFAULT 'manual',
  source_id INTEGER,
  counselor_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_bk_journals_tanggal
  ON bk_journals(tanggal);

CREATE UNIQUE INDEX IF NOT EXISTS idx_bk_journals_source
  ON bk_journals(source_type, source_id)
  WHERE trim(source_type) <> '' AND source_type <> 'manual' AND source_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS bk_evaluations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rpl_id INTEGER REFERENCES rpl_documents(id) ON DELETE SET NULL,
  judul_program TEXT NOT NULL DEFAULT '',
  periode TEXT NOT NULL DEFAULT '',
  tanggal_evaluasi TEXT NOT NULL DEFAULT '',
  bidang_layanan TEXT NOT NULL DEFAULT 'Pribadi',
  komponen_layanan TEXT NOT NULL DEFAULT 'Layanan Dasar',
  sasaran TEXT NOT NULL DEFAULT '',
  proses_sintaks_json TEXT NOT NULL DEFAULT '{}',
  proses_kesesuaian_waktu INTEGER NOT NULL DEFAULT 3,
  proses_kesesuaian_media INTEGER NOT NULL DEFAULT 3,
  proses_antusiasme_siswa INTEGER NOT NULL DEFAULT 3,
  proses_persentase REAL NOT NULL DEFAULT 0,
  proses_catatan TEXT NOT NULL DEFAULT '',
  hasil_understanding_pct REAL NOT NULL DEFAULT 0,
  hasil_comfortable_pct REAL NOT NULL DEFAULT 0,
  hasil_action_pct REAL NOT NULL DEFAULT 0,
  hasil_ketuntasan_pct REAL NOT NULL DEFAULT 0,
  hasil_kategori TEXT NOT NULL DEFAULT 'Cukup',
  hasil_catatan TEXT NOT NULL DEFAULT '',
  analisis_hasil TEXT NOT NULL DEFAULT '',
  rekomendasi_tindak_lanjut TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_bk_evaluations_rpl
  ON bk_evaluations(rpl_id, tanggal_evaluasi);

CREATE TABLE IF NOT EXISTS counseling_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  session_date TEXT NOT NULL,
  session_number INTEGER NOT NULL DEFAULT 1,
  service_type TEXT NOT NULL,
  referral_source TEXT NOT NULL DEFAULT '',
  symptoms TEXT NOT NULL DEFAULT '' ,
  diagnosis TEXT NOT NULL DEFAULT '',
  counseling_approach TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  follow_up_plan TEXT NOT NULL DEFAULT '',
  next_session_date TEXT NOT NULL DEFAULT '',
  counselor_id TEXT,
  synced_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS student_inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_name TEXT NOT NULL,
  class_name TEXT NOT NULL,
  nisn TEXT NOT NULL DEFAULT '',
  nis TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  urgency TEXT NOT NULL DEFAULT 'Sedang',
  contact TEXT NOT NULL DEFAULT '',
  reported_at TEXT NOT NULL DEFAULT '',
  preferred_time TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Baru',
  synced_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS behavior_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  log_date TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 0,
  action_taken TEXT NOT NULL DEFAULT '',
  synced_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS home_visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  visit_date TEXT NOT NULL,
  attendees TEXT NOT NULL DEFAULT '',
  family_condition TEXT NOT NULL DEFAULT '',
  findings TEXT NOT NULL DEFAULT '',
  agreement TEXT NOT NULL DEFAULT '',
  photo_path TEXT NOT NULL DEFAULT '',
  synced_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS guest_book (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  visit_date TEXT NOT NULL,
  visitor_name TEXT NOT NULL,
  visitor_role TEXT NOT NULL,
  related_student_id INTEGER REFERENCES students(id) ON DELETE SET NULL,
  purpose TEXT NOT NULL DEFAULT '',
  follow_up TEXT NOT NULL DEFAULT '',
  synced_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS generated_letters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  letter_number TEXT NOT NULL,
  letter_type TEXT NOT NULL,
  student_id INTEGER REFERENCES students(id) ON DELETE SET NULL,
  issue_date TEXT NOT NULL,
  content_json TEXT NOT NULL DEFAULT '{}',
  synced_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bk_case_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_type TEXT NOT NULL CHECK (doc_type IN ('home_visit', 'case_conference', 'informed_consent', 'referral')),
  document_number TEXT NOT NULL,
  student_id INTEGER REFERENCES students(id) ON DELETE SET NULL,
  event_date TEXT NOT NULL DEFAULT '',
  event_time TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  summary TEXT NOT NULL DEFAULT '',
  counselor_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_bk_case_docs_type_date
  ON bk_case_documents(doc_type, event_date);

CREATE INDEX IF NOT EXISTS idx_bk_case_docs_student
  ON bk_case_documents(student_id, doc_type);

CREATE UNIQUE INDEX IF NOT EXISTS idx_bk_case_docs_number
  ON bk_case_documents(document_number)
  WHERE trim(document_number) <> '';

CREATE TABLE IF NOT EXISTS calendar_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'umum',
  source_table TEXT NOT NULL DEFAULT '',
  source_id INTEGER,
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL DEFAULT '',
  all_day INTEGER NOT NULL DEFAULT 0,
  location TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'terjadwal',
  google_event_id TEXT,
  external_uid TEXT NOT NULL DEFAULT '',
  sync_status TEXT NOT NULL DEFAULT 'local_only',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS calendar_integrations (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  mode TEXT NOT NULL DEFAULT 'none',
  credential_source TEXT NOT NULL DEFAULT 'env',
  credential_url TEXT NOT NULL DEFAULT '',
  credential_json TEXT NOT NULL DEFAULT '',
  client_id TEXT NOT NULL DEFAULT '',
  client_secret TEXT NOT NULL DEFAULT '',
  calendar_id TEXT NOT NULL DEFAULT 'primary',
  ical_url TEXT NOT NULL DEFAULT '',
  oauth_tokens_enc TEXT NOT NULL DEFAULT '',
  account_email TEXT NOT NULL DEFAULT '',
  connected INTEGER NOT NULL DEFAULT 0,
  auto_sync_enabled INTEGER NOT NULL DEFAULT 0,
  last_sync_at TEXT NOT NULL DEFAULT '',
  last_sync_error TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO calendar_integrations (id) VALUES (1);

CREATE TABLE IF NOT EXISTS bk_counselors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  nip TEXT DEFAULT '',
  role TEXT NOT NULL DEFAULT 'guru_bk' CHECK (role IN ('koordinator', 'guru_bk')),
  phone TEXT DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bk_class_assignments (
  id TEXT PRIMARY KEY,
  counselor_id TEXT NOT NULL,
  academic_year TEXT NOT NULL,
  class_name TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(academic_year, class_name)
);

CREATE INDEX IF NOT EXISTS idx_bk_class_assignments_counselor
  ON bk_class_assignments(counselor_id, academic_year);

CREATE TABLE IF NOT EXISTS alumni_tracer (
  student_id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'belum_terdata' CHECK (status IN ('kuliah', 'bekerja', 'wirausaha', 'kursus', 'belum_terdata')),
  institution_name TEXT NOT NULL DEFAULT '',
  major_or_role TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  relevance TEXT NOT NULL DEFAULT 'sesuai' CHECK (relevance IN ('sesuai', 'cukup', 'tidak_sesuai')),
  notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS spj_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_type TEXT NOT NULL CHECK (doc_type IN ('invoice', 'kuitansi')),
  doc_number TEXT NOT NULL,
  doc_date TEXT NOT NULL,
  school_name TEXT NOT NULL DEFAULT '',
  treasurer_name TEXT NOT NULL DEFAULT '',
  treasurer_nip TEXT NOT NULL DEFAULT '',
  principal_name TEXT NOT NULL DEFAULT '',
  principal_nip TEXT NOT NULL DEFAULT '',
  package_description TEXT NOT NULL DEFAULT '',
  amount_idr INTEGER NOT NULL DEFAULT 0,
  amount_words TEXT NOT NULL DEFAULT '',
  vendor_name TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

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
CREATE INDEX IF NOT EXISTS idx_promotion_snapshots_student ON student_promotion_snapshots(student_id, id DESC);
