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
  address TEXT NOT NULL DEFAULT '',
  parent_name TEXT NOT NULL DEFAULT '',
  parent_phone TEXT NOT NULL DEFAULT '',
  family_condition TEXT NOT NULL DEFAULT '',
  is_kip INTEGER NOT NULL DEFAULT 0,
  risk_flag INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'Aktif',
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
  criteria_question TEXT NOT NULL,
  max_choices INTEGER NOT NULL DEFAULT 3,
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
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_rpl_period
  ON rpl_documents(academic_year, semester);
CREATE INDEX IF NOT EXISTS idx_rpl_status
  ON rpl_documents(status, tanggal_rencana);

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
  synced_at TEXT NOT NULL DEFAULT ''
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
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS behavior_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  log_date TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 0,
  action_taken TEXT NOT NULL DEFAULT '',
  synced_at TEXT NOT NULL DEFAULT ''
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
  synced_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS guest_book (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  visit_date TEXT NOT NULL,
  visitor_name TEXT NOT NULL,
  visitor_role TEXT NOT NULL,
  related_student_id INTEGER REFERENCES students(id) ON DELETE SET NULL,
  purpose TEXT NOT NULL DEFAULT '',
  follow_up TEXT NOT NULL DEFAULT '',
  synced_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS generated_letters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  letter_number TEXT NOT NULL,
  letter_type TEXT NOT NULL,
  student_id INTEGER REFERENCES students(id) ON DELETE SET NULL,
  issue_date TEXT NOT NULL,
  content_json TEXT NOT NULL DEFAULT '{}',
  synced_at TEXT NOT NULL DEFAULT ''
);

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

CREATE INDEX IF NOT EXISTS idx_calendar_events_start
  ON calendar_events(start_at);
CREATE INDEX IF NOT EXISTS idx_calendar_events_source
  ON calendar_events(source_table, source_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_events_external_uid
  ON calendar_events(external_uid)
  WHERE trim(external_uid) <> '';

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
