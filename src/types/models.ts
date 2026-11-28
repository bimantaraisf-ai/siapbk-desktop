import type { ByoiInstrumentType, EducationLevel, ServiceComponent, ServiceDomain } from '../data/bkInstruments';

export type NavKey =
  | 'beranda'
  | 'siswa'
  | 'asesmen'
  | 'program'
  | 'layanan'
  | 'persuratan'
  | 'laporan'
  | 'pengaturan'
  | 'tentang';

export interface CounselorEntry {
  id: string;
  name: string;
  nip: string;
  classes: string;
}

export interface SchoolSettings {
  id: number;
  department_name: string;
  school_name: string;
  npsn: string;
  education_level: 'SMP' | 'SMA' | 'SMK';
  address: string;
  phone_email: string;
  logo_base64: string;
  principal_name: string;
  principal_nip: string;
  coordinator_name: string;
  counselor_name: string;
  counselor_nip: string;
  counselors_json: string;
  pin_hash: string;
  auto_lock_minutes: number;
  letter_counter: number;
  confirm_student_delete?: number;
  hide_sidebar_donation?: number;
  updated_at?: string;
}

export type StudentInterventionStatus = 'none' | 'in_progress' | 'completed';

export interface Student {
  id: number;
  nisn: string;
  nis?: string;
  full_name: string;
  gender: 'L' | 'P';
  class_name: string;
  grade_level: string;
  cohort_year?: string;
  birth_place_date: string;
  address: string;
  parent_name: string;
  parent_phone: string;
  family_condition: string;
  is_kip: number;
  risk_flag: number;
  status: 'Aktif' | 'Lulus' | 'Pindah';
  intervention_status?: StudentInterventionStatus;
  intervention_updated_at?: string;
  created_at?: string;
  updated_at?: string;
}

export interface AkpdQuestionRow {
  id: string;
  package_key: string;
  level: EducationLevel;
  grade_level: string;
  domain: ServiceDomain;
  item_number: number;
  statement: string;
  skkpd_aspect: string;
  default_rpl_topic: string;
  recommended_component: ServiceComponent;
  is_critical: number;
}

export interface AkpdResponse {
  id: number;
  academic_year: string;
  student_id: number;
  package_key?: string;
  answers_json: string;
  score_pribadi: number;
  score_sosial: number;
  score_belajar: number;
  score_karier: number;
  submitted_at: string;
}

export interface SociometryChoice {
  studentId: number;
  chosenIds: number[];
  rejectedIds: number[];
  positiveReason?: string;
  negativeReason?: string;
  submittedAt?: string;
}

export interface SociometrySession {
  id: number;
  academic_year: string;
  class_name: string;
  criteria_question: string;
  max_choices: number;
  weighting_mode?: 'equal' | 'rank';
  negative_enabled?: number;
  negative_criteria?: string;
  max_negative?: number;
  choices_json: string;
  created_at: string;
}

export interface OtherAssessment {
  id: number;
  student_id: number;
  assessment_type: ByoiInstrumentType;
  result_summary: string;
  detail_json: string;
  taken_at: string;
}

export interface CustomInstrumentRow {
  id: string;
  instrument_type: ByoiInstrumentType;
  title: string;
  mode: 'FULL' | 'LJD';
  scale_mode: string;
  is_active: number;
  item_count: number;
  open_questions_json: string;
  updated_at?: string;
}

export interface CustomInstrumentItemRow {
  id: string;
  instrument_id: string;
  item_number: number;
  domain_code: string;
  domain_label: string;
  statement: string;
  scoring_direction: 'positif' | 'negatif';
  option_a_label: string;
  option_b_label: string;
  option_c_label: string;
}

export interface RplSteps {
  apersepsi: string;
  inti: string;
  penutup: string;
  durasi: string;
}

export interface RplEvaluation {
  proses: string;
  hasil: string;
  status?: 'Direncanakan' | 'Terlaksana' | 'Perlu Perbaikan';
  revisionNote?: string;
}

export interface RplDocument {
  id: number;
  academic_year: string;
  semester: 'Ganjil' | 'Genap';
  target_class: string;
  service_component: ServiceComponent;
  service_domain: ServiceDomain;
  topic: string;
  skkpd_goal: string;
  purpose: string;
  method: string;
  media: string;
  steps_json: string;
  lkpd_text: string;
  evaluation_json: string;
  created_at: string;
}

export type CounselingServiceType =
  | 'Individu'
  | 'Kelompok'
  | 'Konsultasi'
  | 'Mediasi'
  | 'Advokasi';

export interface CounselingRecord {
  id: number;
  student_id: number;
  session_date: string;
  session_number: number;
  service_type: CounselingServiceType;
  referral_source: string;
  symptoms: string;
  diagnosis: string;
  counseling_approach: string;
  summary: string;
  follow_up_plan: string;
  next_session_date: string;
}

export type StudentInboxStatus = 'Baru' | 'Dijadwalkan' | 'Selesai';
export type InboxUrgency = 'Tinggi' | 'Sedang' | 'Rendah';

export interface StudentInboxItem {
  id: number;
  student_name: string;
  class_name: string;
  nisn?: string;
  nis?: string;
  category: string;
  message: string;
  urgency?: InboxUrgency;
  contact?: string;
  reported_at?: string;
  preferred_time: string;
  status: StudentInboxStatus;
  created_at: string;
}

export type BehaviorCategory = 'Pelanggaran' | 'Prestasi';

export interface BehaviorLog {
  id: number;
  student_id: number;
  log_date: string;
  category: BehaviorCategory;
  description: string;
  points: number;
  action_taken: string;
}

export interface HomeVisit {
  id: number;
  student_id: number;
  visit_date: string;
  attendees: string;
  family_condition: string;
  findings: string;
  agreement: string;
  photo_path: string;
}

export type VisitorRole = 'Orang Tua' | 'Wali Kelas' | 'Guru Mapel' | 'Tamu';

export interface GuestBookEntry {
  id: number;
  visit_date: string;
  visitor_name: string;
  visitor_role: VisitorRole;
  related_student_id: number | null;
  purpose: string;
  follow_up: string;
}

export type OfficialLetterType =
  | 'PANGGILAN_ORTU'
  | 'INFORMED_CONSENT'
  | 'HOME_VISIT'
  | 'KONFERENSI_KASUS'
  | 'ALIH_TANGAN'
  | 'REKOMENDASI';

export interface LetterContentPayload {
  title: string;
  subject: string;
  recipientLine: string;
  opening: string;
  details: Array<{ label: string; value: string }>;
  bodyParagraphs: string[];
  closing: string;
  includePrincipalSignature?: boolean;
  includeRecipientSignature?: boolean;
  recipientSignatureLabel?: string;
}

export interface GeneratedLetter {
  id: number;
  letter_number: string;
  letter_type: OfficialLetterType;
  student_id: number | null;
  issue_date: string;
  content_json: string;
}

export interface EarlyWarningItem {
  student: Student;
  reasons: string[];
  severity: 'high' | 'medium';
}

export interface Student360Detail {
  student: Student | null;
  akpdResponses: AkpdResponse[];
  otherAssessments: OtherAssessment[];
  counselingRecords: CounselingRecord[];
  behaviorLogs: BehaviorLog[];
  homeVisits: HomeVisit[];
  generatedLetters: GeneratedLetter[];
  guestBookEntries: GuestBookEntry[];
  sociometrySessions: SociometrySession[];
}
