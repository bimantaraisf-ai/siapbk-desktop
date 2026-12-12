import type {
  ByoiInstrumentType,
  EducationLevel,
  SchoolEducationLevel,
  ServiceComponent,
  ServiceDomain,
} from '../data/bkInstruments';

export type NavKey =
  | 'beranda'
  | 'siswa'
  | 'absensi'
  | 'asesmen'
  | 'program'
  | 'kalender'
  | 'layanan'
  | 'persuratan'
  | 'laporan'
  | 'kepala_sekolah'
  | 'pengaturan'
  | 'tentang';

export type BkCounselorRole = 'koordinator' | 'guru_bk';

export interface BkCounselor {
  id: string;
  name: string;
  nip: string;
  role: BkCounselorRole | string;
  phone: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SaveBkCounselorInput {
  id?: string | null;
  name: string;
  nip?: string;
  role?: BkCounselorRole | string;
  phone?: string;
  isActive?: boolean;
}

export interface BkClassAssignment {
  id: string;
  counselorId: string;
  counselorName: string;
  academicYear: string;
  className: string;
  createdAt: string;
}

export interface ClassAssignmentMatrixRow {
  className: string;
  gradeLevel: string;
  studentCount: number;
  assignmentId: string | null;
  counselorId: string | null;
  counselorName: string | null;
}

export interface PrincipalKeyMetrics {
  totalActiveStudents: number;
  totalClasses: number;
  activeCounselorsCount: number;
  unassignedClassesCount: number;
  totalServicesRealized: number;
  rplTotal: number;
  rplTerlaksana: number;
  rplTerjadwal: number;
  rplDraft: number;
  rplTertunda: number;
  rplCompletionPercent: number;
  earlyWarningStudentsCount: number;
  behaviorEarlyWarningCount?: number;
}

export interface CounselorWorkloadStat {
  counselorId: string;
  counselorName: string;
  role: string;
  assignedClassesCount: number;
  assignedStudentsCount: number;
  idealRatioMaxStudents: number;
  rplTotal: number;
  rplTerlaksana: number;
  journalServicesCount: number;
  counselingSessionsCount: number;
  followUpDocsCount: number;
}

export interface GradeLevelServiceStat {
  gradeLevel: string;
  classesCount: number;
  studentsCount: number;
  earlyWarningCount: number;
  rplTotal: number;
  rplTerlaksana: number;
  servicesRealizedCount: number;
}

export interface DomainDistributionStat {
  domain: string;
  rplCount: number;
  journalCount: number;
  akpdAffectedStudents: number;
}

export interface ComponentDistributionStat {
  component: string;
  rplCount: number;
  journalCount: number;
}

export interface TopAssessmentTrendItem {
  questionId: string;
  itemNumber: number;
  domain: string;
  topic: string;
  isCritical: boolean;
  respondentCount: number;
  percentage: number;
}

export interface FollowUpSummaryStat {
  homeVisitCount: number;
  caseConferenceCount: number;
  referralCount: number;
  informedConsentCount: number;
  totalFollowUps: number;
}

export interface PrincipalDashboardSummary {
  academicYear: string;
  semester: string;
  schoolName: string;
  educationLevel: string;
  principalName: string;
  principalNip: string;
  coordinatorName: string;
  keyMetrics: PrincipalKeyMetrics;
  counselorWorkloads: CounselorWorkloadStat[];
  gradeLevelStats: GradeLevelServiceStat[];
  domainDistribution: DomainDistributionStat[];
  componentDistribution: ComponentDistributionStat[];
  topAssessmentTrends: TopAssessmentTrendItem[];
  followUpSummary: FollowUpSummaryStat;
}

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
  education_level: SchoolEducationLevel;
  address: string;
  phone_email: string;
  logo_base64: string;
  institution_header_line1?: string;
  institution_header_line2?: string;
  school_phone?: string;
  school_email?: string;
  school_website?: string;
  logo_left_data_url?: string;
  logo_right_data_url?: string;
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
  active_academic_year?: string;
  updated_at?: string;
}

export type StudentInterventionStatus = 'none' | 'in_progress' | 'completed';
export type StudentStatus = 'active' | 'alumni' | 'Aktif' | 'Lulus' | 'Pindah';
export type ParentStatus = '' | 'Lengkap' | 'Pisah' | 'Meninggal';
export type LivingWith = '' | 'Orang Tua' | 'Wali' | 'Kost';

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
  birth_place?: string;
  birth_date?: string;
  address: string;
  parent_name: string;
  parent_phone: string;
  father_or_guardian_name?: string;
  mother_name?: string;
  father_or_guardian_wa?: string;
  mother_wa?: string;
  parent_status?: ParentStatus | string;
  living_with?: LivingWith | string;
  family_condition: string;
  is_kip: number;
  risk_flag: number;
  status: StudentStatus;
  graduation_year?: string | null;
  intervention_status?: StudentInterventionStatus;
  intervention_updated_at?: string;
  synced_at?: string;
  created_at?: string;
  updated_at?: string;
}

export interface StudentPromotionBatch {
  id: string;
  actionType: 'promote' | 'graduate' | string;
  academicYearBefore: string;
  academicYearAfter: string;
  summaryLabel: string;
  affectedCount: number;
  createdAt: string;
  rolledBackAt: string | null;
}

export interface RollbackPromotionResult {
  batchId: string;
  restoredCount: number;
  restoredAcademicYear: string;
}

export interface GraduateCohortResult {
  batchId: string | null;
  graduatedCount: number;
  cohortYear: string;
}

export interface AlumniRestorePreviewItem {
  studentId: number;
  fullName: string;
  currentClass: string;
  previousClass: string | null;
  previousGradeLevel: string | null;
  hasSnapshot: boolean;
}

export interface RestoreAlumniItemInput {
  studentId: number;
  targetClass?: string;
  targetGradeLevel?: string;
}

export interface RestoreAlumniResult {
  restoredCount: number;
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
  synced_at?: string;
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
  title?: string;
  criterion?: string;
  criteria_question: string;
  max_choices: number;
  session_date?: string;
  counselor_id?: string | null;
  weighting_mode?: 'equal' | 'rank';
  negative_enabled?: number;
  negative_criteria?: string;
  max_negative?: number;
  choices_json: string;
  synced_at?: string;
  created_at: string;
}

export interface OtherAssessment {
  id: number;
  student_id: number;
  assessment_type: ByoiInstrumentType;
  result_summary: string;
  detail_json: string;
  taken_at: string;
  synced_at?: string;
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

export type RplTrackerStatus = 'draft' | 'terjadwal' | 'terlaksana' | 'tertunda';

export type PopBkComponent =
  | 'Layanan Dasar'
  | 'Peminatan & Perencanaan Individual'
  | 'Layanan Responsif'
  | 'Dukungan Sistem';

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

export const DIMENSI_PROFIL_LULUSAN = [
  'Keimanan dan Ketakwaan terhadap Tuhan YME',
  'Kewargaan',
  'Kreativitas',
  'Penalaran Kritis',
  'Kolaborasi',
  'Kemandirian',
  'Kesehatan',
  'Komunikasi',
] as const;

export type DimensiProfilLulusan = (typeof DIMENSI_PROFIL_LULUSAN)[number];

export interface RplDocument {
  id: number;
  academic_year: string;
  semester: 'Ganjil' | 'Genap';
  target_class: string;
  service_component: ServiceComponent;
  komponen_pop?: PopBkComponent | string;
  service_domain: ServiceDomain;
  topic: string;
  skkpd_goal: string;
  purpose: string;
  method: string;
  media: string;
  steps_json: string;
  lkpd_text: string;
  evaluation_json: string;
  status?: RplTrackerStatus;
  tanggal_rencana?: string | null;
  waktu_mulai?: string | null;
  waktu_selesai?: string | null;
  tanggal_realisasi?: string | null;
  catatan_evaluasi?: string | null;
  google_event_id?: string | null;
  last_synced_at?: string | null;
  satuan_pendidikan?: string;
  kelas_semester?: string;
  jenis_layanan?: string;
  alokasi_waktu?: string;
  tanggal_pelaksanaan?: string;
  status_pelaksanaan?: 'Rencana' | 'Terlaksana' | string;
  identifikasi_layanan?: string;
  dimensi_profil_lulusan?: string;
  capaian_layanan?: string;
  tujuan_umum?: string;
  tujuan_khusus?: string;
  praktik_pedagogis?: string;
  mitra_layanan?: string;
  lingkungan_ruang_fisik?: string;
  lingkungan_ruang_virtual?: string;
  lingkungan_budaya_belajar?: string;
  pemanfaatan_digital?: string;
  kegiatan_awal?: string;
  inti_memahami?: string;
  inti_mengaplikasi?: string;
  inti_merefleksi?: string;
  kegiatan_penutup?: string;
  asesmen_proses?: string;
  asesmen_hasil?: string;
  catatan_tindak_lanjut?: string;
  counselor_id?: string | null;
  created_at: string;
}

export interface BkJournalEntry {
  id: number;
  tanggal: string;
  waktu_jp: string;
  bidang_layanan: ServiceDomain;
  komponen_layanan: string;
  jenis_kegiatan: string;
  sasaran: string;
  jumlah_peserta: number;
  jumlah_laki: number;
  jumlah_perempuan: number;
  uraian_kegiatan: string;
  hasil_tindak_lanjut: string;
  source_type: string;
  source_id: number | null;
  counselor_id?: string | null;
  created_at: string;
}

export interface ServiceActivityBucket {
  key: string;
  label: string;
  target: number;
  realisasi: number;
  siswaLaki: number;
  siswaPerempuan: number;
  siswaTotal: number;
  persentase: number;
}

export interface ServiceActivityReport {
  mode: 'Bulanan' | 'Semester Ganjil' | 'Semester Genap' | 'Tahun Pelajaran' | string;
  periodLabel: string;
  totalTarget: number;
  totalRealisasi: number;
  totalSiswaLaki: number;
  totalSiswaPerempuan: number;
  totalSiswa: number;
  overallPersentase: number;
  byBidang: ServiceActivityBucket[];
  byKomponen: ServiceActivityBucket[];
}

export interface BkEvaluationSyntaxChecklist {
  kegiatan_awal: boolean;
  inti_memahami: boolean;
  inti_mengaplikasi: boolean;
  inti_merefleksi: boolean;
  kegiatan_penutup: boolean;
}

export type BkEvaluationCategory = 'Sangat Baik' | 'Baik' | 'Cukup' | 'Perlu Perbaikan';

export interface BkEvaluationEntry {
  id: number;
  rpl_id: number | null;
  judul_program: string;
  periode: string;
  tanggal_evaluasi: string;
  bidang_layanan: ServiceDomain;
  komponen_layanan: string;
  sasaran: string;
  proses_sintaks_json: string;
  proses_kesesuaian_waktu: number;
  proses_kesesuaian_media: number;
  proses_antusiasme_siswa: number;
  proses_persentase: number;
  proses_catatan: string;
  hasil_understanding_pct: number;
  hasil_comfortable_pct: number;
  hasil_action_pct: number;
  hasil_ketuntasan_pct: number;
  hasil_kategori: BkEvaluationCategory | string;
  hasil_catatan: string;
  analisis_hasil: string;
  rekomendasi_tindak_lanjut: string;
  created_at: string;
  updated_at: string;
}

export interface TrackerBucketStat {
  key: string;
  label: string;
  total: number;
  terlaksana: number;
  terjadwal: number;
  draft: number;
  tertunda: number;
  percent: number;
}

export interface RplTrackerStats {
  total: number;
  terlaksana: number;
  terjadwal: number;
  draft: number;
  tertunda: number;
  completionPercent: number;
  byComponent: TrackerBucketStat[];
  byDomain: TrackerBucketStat[];
}

export type CalendarCategory = 'rpl' | 'layanan' | 'asesmen' | 'umum';
export type CalendarSyncStatus = 'local_only' | 'synced' | 'pending_push' | 'error' | 'pending_delete';
export type CalendarIntegrationMode = 'oauth_credential' | 'ical_link' | 'none';
export type CalendarCredentialSource = 'env' | 'url' | 'json' | 'manual';

export interface CalendarScheduleItem {
  uidKey: string;
  id: number | null;
  title: string;
  description: string;
  category: CalendarCategory;
  sourceTable: string;
  sourceId: number | null;
  startAt: string;
  endAt: string;
  allDay: boolean;
  location: string;
  status: string;
  googleEventId: string | null;
  syncStatus: CalendarSyncStatus;
  updatedAt: string;
  isExternalGoogle: boolean;
  metaBadge: string;
}

export interface CalendarIntegrationStatus {
  mode: CalendarIntegrationMode;
  credentialSource: CalendarCredentialSource;
  credentialUrl: string;
  hasCredentialJson: boolean;
  clientId: string;
  hasClientSecret: boolean;
  projectOauthAvailable: boolean;
  calendarId: string;
  icalUrl: string;
  accountEmail: string;
  connected: boolean;
  autoSyncEnabled: boolean;
  lastSyncAt: string;
  lastSyncError: string;
}

export interface CalendarSyncResult {
  pushedCount: number;
  pulledInserted: number;
  pulledUpdated: number;
  errorCount: number;
  syncedAt: string;
  message: string;
  status: CalendarIntegrationStatus;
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
  counselor_id?: string | null;
  synced_at?: string;
  updated_at?: string;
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
  synced_at?: string;
  created_at: string;
  updated_at?: string;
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
  synced_at?: string;
  updated_at?: string;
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
  synced_at?: string;
  updated_at?: string;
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
  synced_at?: string;
  updated_at?: string;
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
  synced_at?: string;
  updated_at?: string;
}

export type BkCaseDocType = 'home_visit' | 'case_conference' | 'informed_consent' | 'referral';

export interface CaseDocStudentSnapshot {
  studentName: string;
  studentNisn: string;
  studentClass: string;
  studentAddress: string;
  parentName: string;
}

export interface HomeVisitDocPayload extends CaseDocStudentSnapshot {
  counselorName: string;
  coCounselorName: string;
  familyMet: string;
  familyRelation: string;
  purpose: string;
  familyEnvironmentFindings: string;
  agreementPlan: string;
}

export interface CaseConferenceParticipant {
  name: string;
  role: string;
}

export interface CaseConferenceDocPayload extends CaseDocStudentSnapshot {
  chairperson: string;
  notetaker: string;
  participants: CaseConferenceParticipant[];
  problemDescription: string;
  participantInputs: string;
  jointDecision: string;
}

export interface InformedConsentDocPayload extends CaseDocStudentSnapshot {
  parentRelation: string;
  parentPhone: string;
  counselorName: string;
  serviceScope: string;
  rightsStatement: string;
  confidentialityClause: string;
  consentStatus: 'Setuju' | 'Tidak Setuju';
  notes: string;
}

export interface ReferralDocPayload extends CaseDocStudentSnapshot {
  targetAgency: string;
  targetRecipientName: string;
  referralNeedDescription: string;
  priorBkServices: string;
  attachedDocuments: string;
  parentConsentConfirmed: boolean;
  parentConsentNote: string;
  counselorName: string;
}

export type BkCaseDocPayload =
  | HomeVisitDocPayload
  | CaseConferenceDocPayload
  | InformedConsentDocPayload
  | ReferralDocPayload;

export interface BkCaseDocument {
  id: number;
  doc_type: BkCaseDocType;
  document_number: string;
  student_id: number | null;
  event_date: string;
  event_time: string;
  location: string;
  payload_json: string;
  summary: string;
  counselor_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface SaveBkCaseDocumentInput {
  id?: number | null;
  doc_type: BkCaseDocType;
  document_number?: string;
  student_id: number | null;
  event_date: string;
  event_time: string;
  location: string;
  payload_json: string;
  summary?: string;
  counselor_id?: string | null;
  sync_to_journal?: boolean;
}

export interface SaveBkCaseDocumentResult {
  document: BkCaseDocument;
  journalEntry: BkJournalEntry | null;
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

export interface SaveSchoolLetterheadInput {
  departmentName: string;
  schoolName: string;
  npsn: string;
  educationLevel: string;
  address: string;
  phoneEmail: string;
  logoBase64: string;
  institutionHeaderLine1: string;
  institutionHeaderLine2: string;
  schoolPhone: string;
  schoolEmail: string;
  schoolWebsite: string;
  logoLeftDataUrl: string;
  logoRightDataUrl: string;
  principalName: string;
  principalNip: string;
  coordinatorName: string;
  counselorName: string;
  counselorNip: string;
  autoLockMinutes?: number;
  confirmStudentDelete?: number;
  hideSidebarDonation?: number;
  activeAcademicYear?: string;
}

export interface CreateSociometrySessionV2Input {
  academicYear: string;
  className: string;
  title: string;
  criterion: string;
  maxChoices?: number;
  sessionDate?: string;
  counselorId?: string | null;
  weightingMode?: 'equal' | 'rank';
  negativeEnabled?: boolean;
  negativeCriteria?: string;
  maxNegative?: number;
}

export interface SociometryChoiceV2Input {
  chooserStudentId: number;
  positiveChosenIds: number[];
  negativeChosenIds?: number[];
  positiveReason?: string;
  negativeReason?: string;
}

export interface SaveSociometryChoicesV2Input {
  sessionId: number;
  entries: SociometryChoiceV2Input[];
}

export interface SociometryStudentScore {
  studentId: number;
  fullName: string;
  nisn: string;
  className: string;
  positiveReceived: number;
  negativeReceived: number;
  weightedScore: number;
  choiceStatusIndex: number;
  category: 'Star' | 'Isolated' | 'Rejected' | 'Neglected' | 'Average' | string;
  outgoingPositiveIds: number[];
}

export interface SociometryMutualPair {
  studentAId: number;
  studentAName: string;
  studentBId: number;
  studentBName: string;
}

export interface SociometryAnalysisResult {
  sessionId: number;
  academicYear: string;
  className: string;
  title: string;
  criterion: string;
  sessionDate: string;
  maxChoices: number;
  totalStudents: number;
  respondentsCount: number;
  hasNegativeChoices: boolean;
  stars: SociometryStudentScore[];
  isolates: SociometryStudentScore[];
  mutualPairs: SociometryMutualPair[];
  studentScores: SociometryStudentScore[];
}

export type AlumniTracerStatus = 'kuliah' | 'bekerja' | 'wirausaha' | 'kursus' | 'belum_terdata';
export type AlumniTracerRelevance = 'sesuai' | 'cukup' | 'tidak_sesuai';

export interface AlumniTracerRow {
  studentId: string;
  fullName: string;
  nisn: string;
  className: string;
  graduationYear: string;
  status: AlumniTracerStatus | string;
  institutionName: string;
  majorOrRole: string;
  city: string;
  relevance: AlumniTracerRelevance | string;
  notes: string;
  updatedAt: string;
}

export interface SaveAlumniTracerInput {
  studentId: string;
  status: AlumniTracerStatus | string;
  institutionName: string;
  majorOrRole: string;
  city: string;
  relevance: AlumniTracerRelevance | string;
  notes: string;
}

export interface AlumniTracerSummary {
  graduationYear: string;
  totalAlumni: number;
  trackedCount: number;
  kuliahCount: number;
  bekerjaCount: number;
  wirausahaCount: number;
  kursusCount: number;
  belumTerdataCount: number;
  kuliahPct: number;
  bekerjaPct: number;
  wirausahaPct: number;
  kursusPct: number;
  belumTerdataPct: number;
}

export type SpjDocType = 'invoice' | 'kuitansi';

export interface SpjDocument {
  id: number;
  docType: SpjDocType | string;
  docNumber: string;
  docDate: string;
  schoolName: string;
  treasurerName: string;
  treasurerNip: string;
  principalName: string;
  principalNip: string;
  packageDescription: string;
  amountIdr: number;
  amountWords: string;
  vendorName: string;
  notes: string;
  createdAt: string;
}

export interface SaveSpjDocumentInput {
  id?: number | null;
  docType: SpjDocType | string;
  docNumber: string;
  docDate: string;
  schoolName: string;
  treasurerName: string;
  treasurerNip: string;
  principalName: string;
  principalNip: string;
  packageDescription: string;
  amountIdr: number;
  amountWords?: string;
  vendorName: string;
  notes: string;
}

export type AttendanceStatus = 'hadir' | 'terlambat' | 'izin' | 'sakit' | 'alpa';
export type BehaviorPointCategory = 'pelanggaran' | 'prestasi';

export interface AttendanceEntryInput {
  studentId?: number | null;
  studentUuid?: string | null;
  academicYear?: string | null;
  logDate: string;
  checkInTime?: string | null;
  status: AttendanceStatus | string;
  recordedByCounselorId?: string | null;
  recordedByDevice?: string | null;
  notes?: string | null;
}

export interface AttendanceLog {
  id: string;
  studentId: number;
  studentUuid: string;
  studentName: string;
  nisn: string;
  className: string;
  academicYear: string;
  logDate: string;
  checkInTime?: string | null;
  status: AttendanceStatus | string;
  recordedByCounselorId?: string | null;
  recordedByDevice: string;
  notes?: string | null;
  updatedAt: string;
}

export interface ListAttendanceFilter {
  academicYear?: string | null;
  logDate?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  className?: string | null;
  counselorId?: string | null;
}

export interface AddBehaviorPointInput {
  studentId?: number | null;
  studentUuid?: string | null;
  academicYear?: string | null;
  occurredAt?: string | null;
  category: BehaviorPointCategory | string;
  title: string;
  points: number;
  notes?: string | null;
  recordedByCounselorId?: string | null;
  recordedByDevice?: string | null;
  shareWithParent?: boolean;
}

export interface BehaviorPoint {
  id: string;
  studentId: number;
  studentUuid: string;
  studentName: string;
  nisn: string;
  className: string;
  academicYear: string;
  occurredAt: string;
  category: BehaviorPointCategory | string;
  title: string;
  points: number;
  notes?: string | null;
  recordedByCounselorId?: string | null;
  recordedByDevice: string;
  shareWithParent: boolean;
  updatedAt: string;
}

export interface ListBehaviorPointsFilter {
  academicYear?: string | null;
  studentId?: number | null;
  className?: string | null;
  category?: BehaviorPointCategory | string | null;
  counselorId?: string | null;
}

export interface AttendancePointsSummaryFilter {
  academicYear?: string | null;
  className?: string | null;
  counselorId?: string | null;
  referenceDate?: string | null;
}

export interface EarlyWarningStudent {
  studentId: number;
  studentUuid: string;
  studentName: string;
  className: string;
  hadirCount: number;
  terlambatCount: number;
  izinCount: number;
  sakitCount: number;
  alpaCount: number;
  recent30dLateOrAlpa: number;
  achievementPoints: number;
  violationPoints: number;
  netPoints: number;
  isEarlyWarning: boolean;
  warningReasons: string[];
}

export interface ClassAttendancePointSummary {
  className: string;
  studentCount: number;
  hadirCount: number;
  terlambatCount: number;
  izinCount: number;
  sakitCount: number;
  alpaCount: number;
  achievementPoints: number;
  violationPoints: number;
  earlyWarningCount: number;
}

export interface AttendancePointsSummary {
  academicYear: string;
  referenceDate: string;
  totalStudents: number;
  earlyWarningCount: number;
  studentSummaries: EarlyWarningStudent[];
  classSummaries: ClassAttendancePointSummary[];
  earlyWarningStudents: EarlyWarningStudent[];
}

export interface StudentQrCard {
  studentId: number;
  studentUuid: string;
  nisn: string;
  fullName: string;
  className: string;
  qrPayload: string;
}

export type ProSyncLicenseStatus = 'free' | 'active' | 'grace' | 'expired' | 'suspended';

export interface CloudDeviceQuota {
  desktopActive: number;
  mobileActive: number;
  maxDesktopDevices: number;
  maxMobileDevices: number;
}

export interface ProSyncResult {
  pushedSchoolProfile: number;
  pushedCounselors: number;
  pushedStudents: number;
  pushedAttendance: number;
  pushedBehaviorPoints: number;
  pushedE2eeBkDeltas: number;
  pushedParentPortalViews: number;
  pulledAttendanceApplied: number;
  pulledAttendanceSkipped: number;
  pulledBehaviorApplied: number;
  pulledBehaviorSkipped: number;
  pulledE2eeApplied: number;
  pulledE2eeSkipped: number;
  gracePeriod: boolean;
  syncedAt: string;
}

export interface ProSyncStatus {
  apiBaseUrl: string;
  connected: boolean;
  schoolId: string | null;
  npsn: string | null;
  schoolCode: string | null;
  schoolName: string | null;
  deviceId: string | null;
  deviceName: string | null;
  role: string | null;
  plan: string | null;
  licenseStatus: ProSyncLicenseStatus | string;
  expiresAt: string | null;
  gracePeriod: boolean;
  daysRemaining: number | null;
  graceDaysRemaining: number | null;
  devices: CloudDeviceQuota | null;
  hasE2eeKey: boolean;
  lastPushAt: string | null;
  lastPullAt: string | null;
  lastSyncSummary: ProSyncResult | null;
  remoteRefreshed: boolean;
  offlineFallback: boolean;
  remoteError: string | null;
  updatedAt: string;
}

export interface CloudPairingQrPayload {
  v: number;
  mode: string;
  api_url: string;
  ticket: string;
  school_code: string;
  role: string;
  e2ee_key?: string;
}

export interface CloudPairingTicket {
  ticketCode: string;
  role: 'counselor' | 'piket' | string;
  counselorId: string | null;
  expiresAt: string;
  qrPayload: CloudPairingQrPayload;
  qrPayloadJson: string;
}

export interface CloudPairedDevice {
  schoolId: string;
  deviceId: string;
  deviceName: string;
  deviceType: 'desktop' | 'mobile' | string;
  role: 'coordinator' | 'counselor' | 'piket' | string;
  counselorId: string | null;
  isRevoked: boolean;
  lastSeenAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ParentPortalCard {
  schoolName: string;
  schoolNpsn: string;
  schoolCode: string;
  studentId: number;
  studentUuid: string;
  nisn: string;
  fullName: string;
  className: string;
  parentPhone: string | null;
  portalToken: string | null;
  accessPin: string | null;
  portalUrl: string | null;
  tokenVersion: number;
  isActive: boolean;
  sharedParentNote: string | null;
  shareParentNote: boolean;
}

export interface GenerateParentPortalBatchInput {
  className?: string | null;
  studentIds?: number[] | null;
  counselorId?: string | null;
  academicYear?: string | null;
}

export interface GenerateParentPortalBatchResult {
  createdCount: number;
  skippedExistingCount: number;
  skippedAlumniCount: number;
  cards: ParentPortalCard[];
}
