import {
  AUM_PTSDL_DOMAINS,
  AUM_PTSDL_SCALE,
  RIASEC_CAREER_MAP,
  VAK_RECOMMENDATIONS,
  type AumDomainCode,
  type AumScaleCode,
  type ByoiInstrumentType,
  type ServiceComponent,
  type ServiceDomain,
} from '../data/bkInstruments';
import type {
  AkpdQuestionRow,
  AkpdResponse,
  BehaviorLog,
  BkCaseDocPayload,
  BkCaseDocType,
  BkEvaluationCategory,
  BkJournalEntry,
  CaseConferenceDocPayload,
  CounselingRecord,
  CustomInstrumentItemRow,
  DimensiProfilLulusan,
  EarlyWarningItem,
  GuestBookEntry,
  HomeVisit,
  HomeVisitDocPayload,
  InformedConsentDocPayload,
  LetterContentPayload,
  OfficialLetterType,
  ReferralDocPayload,
  RplDocument,
  RplEvaluation,
  RplSteps,
  SchoolSettings,
  ServiceActivityBucket,
  ServiceActivityReport,
  SociometryChoice,
  SociometrySession,
  Student,
  Student360Detail,
  StudentInterventionStatus,
  ParentStatus,
  LivingWith,
} from '../types/models';

export function normalizePhoneNumber(raw?: string | null): string {
  const cleaned = (raw ?? '').trim();
  if (!cleaned || cleaned === '-' || cleaned === '—') return '';
  const hasPlus = cleaned.startsWith('+');
  const digits = cleaned.replace(/[^0-9]/g, '');
  if (!digits) return '';
  return hasPlus ? `+${digits}` : digits;
}

export function normalizeParentStatus(raw?: string | null): ParentStatus {
  const low = (raw ?? '').trim().toLowerCase();
  if (!low) return '';
  if (low.includes('lengkap') || low === 'utuh') return 'Lengkap';
  if (low.includes('pisah') || low.includes('cerai')) return 'Pisah';
  if (
    low.includes('meninggal') ||
    low.includes('wafat') ||
    low.includes('yatim') ||
    low.includes('piatu') ||
    low.includes('almarhum')
  ) {
    return 'Meninggal';
  }
  return '';
}

export function normalizeLivingWith(raw?: string | null): LivingWith {
  const low = (raw ?? '').trim().toLowerCase();
  if (!low) return '';
  if (low.includes('orang tua') || low.includes('ortu') || low.includes('orangtua')) {
    return 'Orang Tua';
  }
  if (low.includes('wali') || low.includes('saudara') || low.includes('kakek') || low.includes('nenek')) {
    return 'Wali';
  }
  if (low.includes('kost') || low.includes('kos') || low.includes('asrama') || low.includes('pondok')) {
    return 'Kost';
  }
  return '';
}

export function composeBirthPlaceDate(
  birthPlace?: string | null,
  birthDate?: string | null,
  fallback?: string | null,
): string {
  const p = (birthPlace ?? '').trim();
  const d = (birthDate ?? '').trim();
  if (p && d) return `${p}, ${d}`;
  if (p) return p;
  if (d) return d;
  return (fallback ?? '').trim();
}

export function splitBirthPlaceDate(raw?: string | null): {
  birthPlace: string;
  birthDate: string;
} {
  const text = (raw ?? '').trim();
  if (!text) return { birthPlace: '', birthDate: '' };
  const idx = text.lastIndexOf(',');
  if (idx > 0) {
    return {
      birthPlace: text.slice(0, idx).trim(),
      birthDate: normalizeIsoDateLike(text.slice(idx + 1).trim()),
    };
  }
  const iso = normalizeIsoDateLike(text);
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    return { birthPlace: '', birthDate: iso };
  }
  return { birthPlace: text, birthDate: '' };
}

function normalizeIsoDateLike(raw: string): string {
  const t = raw.trim();
  if (!t) return '';
  const iso = t.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})$/);
  if (iso) {
    const [, y, m, d] = iso;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  const dmy = t.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/);
  if (dmy) {
    let day = Number(dmy[1]);
    let month = Number(dmy[2]);
    const year = dmy[3];
    if (day <= 12 && month > 12) [day, month] = [month, day];
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  const idMonths: Record<string, string> = {
    januari: '01', jan: '01', january: '01',
    februari: '02', feb: '02', february: '02',
    maret: '03', mar: '03', march: '03',
    april: '04', apr: '04',
    mei: '05', may: '05',
    juni: '06', jun: '06', june: '06',
    juli: '07', jul: '07', july: '07',
    agustus: '08', agu: '08', ags: '08', aug: '08', august: '08',
    september: '09', sep: '09', sept: '09',
    oktober: '10', okt: '10', oct: '10', october: '10',
    november: '11', nov: '11',
    desember: '12', des: '12', dec: '12', december: '12',
  };
  const named = t.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
  if (named) {
    const mCode = idMonths[named[2].toLowerCase()];
    if (mCode) return `${named[3]}-${mCode}-${named[1].padStart(2, '0')}`;
  }
  return t;
}

export function resolvePrimaryParentContact(student?: Partial<Student> | null): {
  fatherName: string;
  motherName: string;
  fatherWa: string;
  motherWa: string;
  primaryName: string;
  primaryPhone: string;
} {
  const fatherName =
    (student?.father_or_guardian_name ?? '').trim() || (student?.parent_name ?? '').trim();
  const motherName = (student?.mother_name ?? '').trim();
  const fatherWa =
    (student?.father_or_guardian_wa ?? '').trim() || (student?.parent_phone ?? '').trim();
  const motherWa = (student?.mother_wa ?? '').trim();
  return {
    fatherName,
    motherName,
    fatherWa,
    motherWa,
    primaryName: fatherName || motherName || (student?.parent_name ?? '').trim(),
    primaryPhone: fatherWa || motherWa || (student?.parent_phone ?? '').trim(),
  };
}

export const INTERVENTION_STATUS_OPTIONS: Array<{
  value: StudentInterventionStatus;
  label: string;
  description: string;
}> = [
  {
    value: 'none',
    label: 'Tidak Ada Intervensi',
    description: 'Status bawaan bagi siswa tanpa catatan tindak lanjut khusus.',
  },
  {
    value: 'in_progress',
    label: 'Sedang Intervensi',
    description: 'Siswa sedang menjalani pendampingan, konseling, atau pemantauan aktif.',
  },
  {
    value: 'completed',
    label: 'Intervensi Selesai',
    description: 'Rangkaian pendampingan telah tuntas dan kondisi siswa membaik.',
  },
];

export function normalizeInterventionStatus(raw?: string | null): StudentInterventionStatus {
  if (raw === 'in_progress' || raw === 'completed') return raw;
  return 'none';
}

export function isStudentActive(
  student: Pick<Student, 'status'> | { status?: string | null },
): boolean {
  const s = String(student.status ?? '').trim().toLowerCase();
  return s === 'active' || s === 'aktif' || s === '';
}

export function getStudentStatusLabel(
  student: Pick<Student, 'status' | 'graduation_year'>,
): string {
  if (isStudentActive(student)) return 'Aktif';
  const gy = (student.graduation_year ?? '').trim();
  return gy ? `Alumni ${gy}` : 'Alumni';
}

export function suggestNextGradeAndClass(
  className: string,
  gradeLevel?: string,
): { nextClass: string; nextGrade: string; isTerminalGrade: boolean } {
  const rawClass = className.trim();
  const rawGrade = (gradeLevel ?? '').trim().toUpperCase();

  // Roman numerals (SMA: XII/XI/X, SMP: IX/VIII/VII, SD: VI/V/IV/III/II/I)
  const romanMatch = rawClass.match(/^(XII|XI|X|VIII|VII|IX|VI|IV|V|III|II|I)(.*)$/i);
  if (romanMatch) {
    const cur = romanMatch[1].toUpperCase();
    const rest = romanMatch[2] ?? '';
    const romanNext: Record<string, string | null> = {
      I: 'II',
      II: 'III',
      III: 'IV',
      IV: 'V',
      V: 'VI',
      VI: null,
      VII: 'VIII',
      VIII: 'IX',
      IX: null,
      X: 'XI',
      XI: 'XII',
      XII: null,
    };
    const next = romanNext[cur];
    if (!next) {
      return { nextClass: rawClass, nextGrade: cur, isTerminalGrade: true };
    }
    return { nextClass: `${next}${rest}`, nextGrade: next, isTerminalGrade: false };
  }

  // Numeric grades (12..1)
  const numMatch = rawClass.match(/^(12|11|10|[1-9])(.*)$/);
  if (numMatch) {
    const curNum = Number(numMatch[1]);
    const rest = numMatch[2] ?? '';
    if (curNum === 6 || curNum === 9 || curNum === 12) {
      return { nextClass: rawClass, nextGrade: String(curNum), isTerminalGrade: true };
    }
    const next = String(curNum + 1);
    return { nextClass: `${next}${rest}`, nextGrade: next, isTerminalGrade: false };
  }

  const terminalGrades = new Set(['6', '9', '12', 'VI', 'IX', 'XII']);
  return {
    nextClass: rawClass,
    nextGrade: rawGrade,
    isTerminalGrade: terminalGrades.has(rawGrade),
  };
}

export type StudentConditionFilterKey =
  | 'kip'
  | 'living_kost'
  | 'living_wali'
  | 'parent_pisah'
  | 'parent_meninggal';

export const STUDENT_CONDITION_FILTERS: Array<{
  key: StudentConditionFilterKey;
  label: string;
  category: 'kip' | 'living' | 'parent_status';
}> = [
  { key: 'kip', label: 'Penerima KIP', category: 'kip' },
  { key: 'living_kost', label: 'Tinggal di Kost', category: 'living' },
  { key: 'living_wali', label: 'Tinggal dgn Wali', category: 'living' },
  { key: 'parent_pisah', label: 'Ortu Pisah', category: 'parent_status' },
  { key: 'parent_meninggal', label: 'Ortu Meninggal', category: 'parent_status' },
];

export function matchesStudentConditionFilters(
  student: Pick<Student, 'is_kip' | 'living_with' | 'parent_status'>,
  activeConditions: ReadonlySet<StudentConditionFilterKey> | readonly StudentConditionFilterKey[],
): boolean {
  const activeSet =
    activeConditions instanceof Set ? activeConditions : new Set(activeConditions);
  if (activeSet.size === 0) return true;

  if (activeSet.has('kip') && student.is_kip !== 1) {
    return false;
  }

  const livingTargets: string[] = [];
  if (activeSet.has('living_kost')) livingTargets.push('Kost');
  if (activeSet.has('living_wali')) livingTargets.push('Wali');
  if (livingTargets.length > 0) {
    const living = normalizeLivingWith(student.living_with);
    if (!livingTargets.includes(living)) return false;
  }

  const parentTargets: string[] = [];
  if (activeSet.has('parent_pisah')) parentTargets.push('Pisah');
  if (activeSet.has('parent_meninggal')) parentTargets.push('Meninggal');
  if (parentTargets.length > 0) {
    const pStatus = normalizeParentStatus(student.parent_status);
    if (!parentTargets.includes(pStatus)) return false;
  }

  return true;
}

export function countStudentConditionFilters(
  students: ReadonlyArray<Pick<Student, 'is_kip' | 'living_with' | 'parent_status'>>,
): Record<StudentConditionFilterKey, number> {
  const counts: Record<StudentConditionFilterKey, number> = {
    kip: 0,
    living_kost: 0,
    living_wali: 0,
    parent_pisah: 0,
    parent_meninggal: 0,
  };
  for (const s of students) {
    if (s.is_kip === 1) counts.kip += 1;
    const living = normalizeLivingWith(s.living_with);
    if (living === 'Kost') counts.living_kost += 1;
    else if (living === 'Wali') counts.living_wali += 1;
    const pStatus = normalizeParentStatus(s.parent_status);
    if (pStatus === 'Pisah') counts.parent_pisah += 1;
    else if (pStatus === 'Meninggal') counts.parent_meninggal += 1;
  }
  return counts;
}

export function getVisibleStudentBadges(
  student: Pick<
    Student,
    'status' | 'graduation_year' | 'is_kip' | 'intervention_status' | 'living_with' | 'parent_status'
  >,
  warning?: Pick<EarlyWarningItem, 'severity'>,
  activeConditionFilters?: ReadonlySet<StudentConditionFilterKey> | readonly StudentConditionFilterKey[],
): Array<{
  kind: 'status' | 'ews' | 'intervention' | 'kip' | 'condition';
  label: string;
  tone: 'success' | 'neutral' | 'danger' | 'warning' | 'teal';
}> {
  const badges: Array<{
    kind: 'status' | 'ews' | 'intervention' | 'kip' | 'condition';
    label: string;
    tone: 'success' | 'neutral' | 'danger' | 'warning' | 'teal';
  }> = [
    {
      kind: 'status',
      label: getStudentStatusLabel(student),
      tone: isStudentActive(student) ? 'success' : 'neutral',
    },
  ];
  if (warning) {
    badges.push({
      kind: 'ews',
      label: warning.severity === 'high' ? 'EWS Tinggi' : 'EWS Pantau',
      tone: warning.severity === 'high' ? 'danger' : 'warning',
    });
  }
  const intv = normalizeInterventionStatus(student.intervention_status);
  if (intv === 'in_progress') {
    badges.push({ kind: 'intervention', label: 'Sedang Intervensi', tone: 'warning' });
  } else if (intv === 'completed') {
    badges.push({ kind: 'intervention', label: 'Intervensi Selesai', tone: 'teal' });
  }
  if (student.is_kip === 1) {
    badges.push({ kind: 'kip', label: 'KIP', tone: 'teal' });
  }

  const activeSet =
    activeConditionFilters instanceof Set
      ? activeConditionFilters
      : new Set(activeConditionFilters ?? []);
  let extraTags = 0;
  const living = normalizeLivingWith(student.living_with);
  if (
    (activeSet.has('living_kost') && living === 'Kost') ||
    (activeSet.has('living_wali') && living === 'Wali')
  ) {
    badges.push({ kind: 'condition', label: living, tone: 'neutral' });
    extraTags += 1;
  }
  const pStatus = normalizeParentStatus(student.parent_status);
  if (
    extraTags < 2 &&
    ((activeSet.has('parent_pisah') && pStatus === 'Pisah') ||
      (activeSet.has('parent_meninggal') && pStatus === 'Meninggal'))
  ) {
    badges.push({ kind: 'condition', label: `Ortu ${pStatus}`, tone: 'neutral' });
  }

  return badges;
}

export interface AkpdDomainScores {
  pribadi: number;
  sosial: number;
  belajar: number;
  karier: number;
}

export interface AkpdTopicRank {
  questionId: string;
  itemNumber: number;
  domain: ServiceDomain;
  statement: string;
  skkpdAspect: string;
  topic: string;
  recommendedComponent: ServiceComponent;
  isCritical: boolean;
  count: number;
  /** Bobot Relatif POP BK (% terhadap total jawaban Ya kelas) — dasar Prota/Promes */
  relativeWeight: number;
  /** Proporsi Siswa Terdampak (% terhadap jumlah responden kelas) */
  percentage: number;
}

export interface AkpdClassAnalysis {
  respondentCount: number;
  totalYesCount: number;
  domainStats: {
    domain: ServiceDomain;
    totalChecked: number;
    maxPossible: number;
    percentage: number;
    relativeWeight: number;
  }[];
  rankedTopics: AkpdTopicRank[];
}

export type SociometryCategory = 'Star' | 'Average' | 'Neglected' | 'Isolated' | 'Rejected';

export interface SociometryNodeResult {
  student: Student;
  chosenCount: number;
  weightedScore: number;
  rejectedCount: number;
  outgoingCount: number;
  hasSubmitted: boolean;
  ip: number;
  ir: number;
  netScore: number;
  category: SociometryCategory;
  chosenByNames: string[];
  x: number;
  y: number;
}

export interface SociometryEdge {
  fromId: number;
  toId: number;
  kind: 'positive' | 'negative';
  rank: number;
  weight: number;
  reason?: string;
}

export interface SociometryMutualPair {
  aId: number;
  bId: number;
  aName: string;
  bName: string;
}

export interface SociometryClique {
  memberIds: number[];
  memberNames: string[];
}

export interface SociometryAnalysis {
  nodes: SociometryNodeResult[];
  edges: SociometryEdge[];
  summary: Record<SociometryCategory, number>;
  respondentCount: number;
  cohesionIndex: number;
  mutualPairs: SociometryMutualPair[];
  cliques: SociometryClique[];
  weightingMode: 'equal' | 'rank';
  negativeActive: boolean;
}

export interface ProtaPromesEntry {
  id: string;
  component: ServiceComponent;
  domain: ServiceDomain;
  topic: string;
  skkpdAspect: string;
  semester: 'Ganjil' | 'Genap';
  month: string;
  targetGroup: string;
  priorityPercentage: number;
  isCritical: boolean;
}

export function normalizePhoneToId(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  if (digits.startsWith('62')) return digits;
  if (digits.startsWith('8')) return `62${digits}`;
  return digits;
}

export function fillWhatsAppTemplate(
  template: string,
  vars: {
    nama_ortu: string;
    nama_siswa: string;
    kelas: string;
    nama_sekolah: string;
    hari_tanggal?: string;
    jam?: string;
  },
): string {
  return template
    .replace(/\{nama_ortu\}/g, vars.nama_ortu || 'Bapak/Ibu Orang Tua/Wali')
    .replace(/\{nama_siswa\}/g, vars.nama_siswa)
    .replace(/\{kelas\}/g, vars.kelas)
    .replace(/\{nama_sekolah\}/g, vars.nama_sekolah || 'Sekolah')
    .replace(/\{hari_tanggal\}/g, vars.hari_tanggal || 'Senin mendatang')
    .replace(/\{jam\}/g, vars.jam || '09.00');
}

export function buildWhatsAppUrl(rawPhone: string, message: string): string {
  const phone = normalizePhoneToId(rawPhone);
  const text = encodeURIComponent(message);
  return phone ? `https://wa.me/${phone}?text=${text}` : `https://wa.me/?text=${text}`;
}

export function computeAkpdScores(answerIds: string[], questions: AkpdQuestionRow[]): AkpdDomainScores {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const scores: AkpdDomainScores = { pribadi: 0, sosial: 0, belajar: 0, karier: 0 };
  for (const id of new Set(answerIds)) {
    const q = byId.get(id);
    if (!q) continue;
    if (q.domain === 'Pribadi') scores.pribadi += 1;
    else if (q.domain === 'Sosial') scores.sosial += 1;
    else if (q.domain === 'Belajar') scores.belajar += 1;
    else if (q.domain === 'Karier') scores.karier += 1;
  }
  return scores;
}

export const AKPD_SERVICE_DOMAINS: readonly ServiceDomain[] = ['Pribadi', 'Sosial', 'Belajar', 'Karier'];

export interface StudentAkpdDomainSummary {
  domain: ServiceDomain;
  score: number;
  domainQuestionCount: number;
  sharePercent: number;
  saturationPercent: number | null;
  isTop: boolean;
  items: Array<{ id: string; itemNumber?: number; statement: string }>;
}

export interface StudentAkpdSummary {
  checkedIds: string[];
  totalScore: number;
  topDomains: ServiceDomain[];
  domains: StudentAkpdDomainSummary[];
}

function truncateText(text: string, maxChars: number): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function summarizeStudentAkpdResponse(
  response: AkpdResponse,
  questions: AkpdQuestionRow[] = [],
): StudentAkpdSummary {
  let checkedIds: string[] = [];
  try {
    const parsed = JSON.parse(response.answers_json);
    if (Array.isArray(parsed)) checkedIds = Array.from(new Set(parsed.map(String)));
  } catch {
    checkedIds = [];
  }

  const qMap = new Map(questions.map((q) => [q.id, q]));
  const inferredPkg =
    response.package_key ||
    checkedIds.map((id) => qMap.get(id)?.package_key).find((k): k is string => Boolean(k)) ||
    '';
  const pkgQuestions = inferredPkg
    ? questions.filter((q) => q.package_key === inferredPkg)
    : questions;

  const itemsByDomain: Record<ServiceDomain, Array<{ id: string; itemNumber?: number; statement: string }>> = {
    Pribadi: [],
    Sosial: [],
    Belajar: [],
    Karier: [],
  };
  for (const qid of checkedIds) {
    const q = qMap.get(qid);
    if (!q) continue;
    itemsByDomain[q.domain].push({
      id: qid,
      itemNumber: q.item_number,
      statement: q.statement,
    });
  }
  for (const domain of AKPD_SERVICE_DOMAINS) {
    itemsByDomain[domain].sort((a, b) => (a.itemNumber ?? 9999) - (b.itemNumber ?? 9999));
  }

  const scoreMap: Record<ServiceDomain, number> = {
    Pribadi: response.score_pribadi || 0,
    Sosial: response.score_sosial || 0,
    Belajar: response.score_belajar || 0,
    Karier: response.score_karier || 0,
  };
  const totalScore = AKPD_SERVICE_DOMAINS.reduce((sum, d) => sum + scoreMap[d], 0);
  const maxScore = Math.max(0, ...AKPD_SERVICE_DOMAINS.map((d) => scoreMap[d]));

  const domains: StudentAkpdDomainSummary[] = AKPD_SERVICE_DOMAINS.map((domain) => {
    const score = scoreMap[domain];
    const domainQuestionCount = pkgQuestions.filter((q) => q.domain === domain).length;
    return {
      domain,
      score,
      domainQuestionCount,
      sharePercent: totalScore > 0 ? Math.round((score / totalScore) * 100) : 0,
      saturationPercent:
        domainQuestionCount > 0 ? Math.round((score / domainQuestionCount) * 100) : null,
      isTop: maxScore > 0 && score === maxScore,
      items: itemsByDomain[domain],
    };
  });

  return {
    checkedIds,
    totalScore,
    topDomains: domains.filter((d) => d.isTop).map((d) => d.domain),
    domains,
  };
}

export function formatAkpdSummaryLines(
  summary: StudentAkpdSummary,
  options?: { maxItemsPerDomain?: number; maxStatementChars?: number },
): string[] {
  const maxItemsPerDomain = options?.maxItemsPerDomain ?? 2;
  const maxStatementChars = options?.maxStatementChars ?? 64;
  const activeDomains = summary.domains
    .filter((d) => d.score > 0 || d.items.length > 0)
    .slice()
    .sort((a, b) => b.score - a.score);

  if (activeDomains.length === 0) {
    return ['Belum ada butir kebutuhan spesifik yang dipilih.'];
  }

  return activeDomains.map((d) => {
    const priorityTag = d.isTop ? ' • Prioritas' : '';
    const header = `• ${d.domain} (${d.score} butir, ${d.sharePercent}%${priorityTag})`;
    if (d.items.length === 0) return header;
    const shown = d.items
      .slice(0, maxItemsPerDomain)
      .map((it) => `${it.itemNumber ? `#${it.itemNumber} ` : ''}${truncateText(it.statement, maxStatementChars)}`);
    const extraCount = d.items.length - shown.length;
    return `${header}: ${shown.join('; ')}${extraCount > 0 ? ` (+${extraCount} butir lainnya)` : ''}`;
  });
}

export function analyzeAkpdClass(
  questions: AkpdQuestionRow[],
  responses: AkpdResponse[],
): AkpdClassAnalysis {
  const respondentCount = responses.length;
  const questionIdSet = new Set(questions.map((q) => q.id));
  const counts = new Map<string, number>();
  for (const resp of responses) {
    let ids: string[] = [];
    try {
      ids = JSON.parse(resp.answers_json) as string[];
    } catch {
      ids = [];
    }
    for (const qId of new Set(ids)) {
      if (!questionIdSet.has(qId)) continue;
      counts.set(qId, (counts.get(qId) ?? 0) + 1);
    }
  }

  const totalYesCount = questions.reduce((sum, q) => sum + (counts.get(q.id) ?? 0), 0);
  const domains: ServiceDomain[] = ['Pribadi', 'Sosial', 'Belajar', 'Karier'];
  const domainStats = domains.map((domain) => {
    const domainQs = questions.filter((q) => q.domain === domain);
    const totalChecked = domainQs.reduce((sum, q) => sum + (counts.get(q.id) ?? 0), 0);
    const maxPossible = domainQs.length * respondentCount;
    const percentage = maxPossible > 0 ? Math.round((totalChecked / maxPossible) * 1000) / 10 : 0;
    const relativeWeight = totalYesCount > 0 ? Math.round((totalChecked / totalYesCount) * 1000) / 10 : 0;
    return { domain, totalChecked, maxPossible, percentage, relativeWeight };
  });

  const rankedTopics: AkpdTopicRank[] = questions
    .map((q) => {
      const count = counts.get(q.id) ?? 0;
      const percentage = respondentCount > 0 ? Math.round((count / respondentCount) * 1000) / 10 : 0;
      const relativeWeight = totalYesCount > 0 ? Math.round((count / totalYesCount) * 1000) / 10 : 0;
      return {
        questionId: q.id,
        itemNumber: q.item_number,
        domain: q.domain,
        statement: q.statement,
        skkpdAspect: q.skkpd_aspect,
        topic: q.default_rpl_topic,
        recommendedComponent: q.recommended_component,
        isCritical: q.is_critical === 1,
        count,
        relativeWeight,
        percentage,
      };
    })
    .sort((a, b) => b.count - a.count || Number(b.isCritical) - Number(a.isCritical) || a.itemNumber - b.itemNumber);

  return { respondentCount, totalYesCount, domainStats, rankedTopics };
}

export function validateSociometryChoice(input: {
  studentId: number;
  chosenIds: number[];
  rejectedIds?: number[];
  classStudentIds: Set<number>;
  maxChoices: number;
  negativeEnabled: boolean;
  maxNegative: number;
}): { chosenIds: number[]; rejectedIds: number[]; error?: string } {
  if (!input.classStudentIds.has(input.studentId)) {
    return { chosenIds: [], rejectedIds: [], error: 'Siswa pengisi tidak terdaftar pada kelas sesi ini.' };
  }
  const negRaw = input.rejectedIds ?? [];
  if (!input.negativeEnabled && negRaw.length > 0) {
    return { chosenIds: [], rejectedIds: [], error: 'Pilihan negatif sedang dinonaktifkan oleh Guru BK.' };
  }
  if (input.chosenIds.length === 0) {
    return { chosenIds: [], rejectedIds: [], error: 'Pilih minimal 1 teman sekelas.' };
  }
  if (input.chosenIds.length > input.maxChoices) {
    return { chosenIds: [], rejectedIds: [], error: `Pilihan positif maksimal ${input.maxChoices} siswa.` };
  }
  if (negRaw.length > input.maxNegative) {
    return { chosenIds: [], rejectedIds: [], error: `Pilihan negatif maksimal ${input.maxNegative} siswa.` };
  }
  if (input.chosenIds.includes(input.studentId) || negRaw.includes(input.studentId)) {
    return { chosenIds: [], rejectedIds: [], error: 'Tidak diperbolehkan memilih diri sendiri.' };
  }
  if (new Set(input.chosenIds).size !== input.chosenIds.length) {
    return { chosenIds: [], rejectedIds: [], error: 'Pilihan teman positif tidak boleh ganda.' };
  }
  if (new Set(negRaw).size !== negRaw.length) {
    return { chosenIds: [], rejectedIds: [], error: 'Pilihan teman negatif tidak boleh ganda.' };
  }
  const allTargets = [...input.chosenIds, ...negRaw];
  if (allTargets.some((id) => !input.classStudentIds.has(id))) {
    return { chosenIds: [], rejectedIds: [], error: 'Semua teman yang dipilih harus berasal dari kelas yang sama.' };
  }
  const posSet = new Set(input.chosenIds);
  if (negRaw.some((id) => posSet.has(id))) {
    return { chosenIds: [], rejectedIds: [], error: 'Siswa yang sama tidak boleh dipilih sekaligus positif dan negatif.' };
  }
  return { chosenIds: [...input.chosenIds], rejectedIds: [...negRaw] };
}

const RANK_WEIGHTS = [3, 2, 1];

export function analyzeSociometry(
  classStudents: Student[],
  choices: SociometryChoice[],
  options?: { weightingMode?: 'equal' | 'rank'; negativeEnabled?: boolean },
): SociometryAnalysis {
  const n = classStudents.length;
  const weightingMode: 'equal' | 'rank' = options?.weightingMode ?? 'equal';
  const negativeActive =
    options?.negativeEnabled ?? choices.some((c) => (c.rejectedIds?.length ?? 0) > 0);
  const studentMap = new Map(classStudents.map((s) => [s.id, s]));
  const chosenCount = new Map<number, number>();
  const weightedScoreMap = new Map<number, number>();
  const rejectedCount = new Map<number, number>();
  const outgoingCount = new Map<number, number>();
  const respondentIds = new Set<number>();
  const chosenBy = new Map<number, string[]>();
  const positiveTargetsByFrom = new Map<number, Set<number>>();
  const edges: SociometryEdge[] = [];

  for (const row of choices) {
    if (!studentMap.has(row.studentId)) continue;
    const uniquePos: number[] = [];
    for (const id of row.chosenIds) {
      if (id !== row.studentId && studentMap.has(id) && !uniquePos.includes(id)) {
        uniquePos.push(id);
      }
    }
    const posSet = new Set(uniquePos);
    const uniqueNeg: number[] = [];
    if (negativeActive) {
      for (const id of row.rejectedIds ?? []) {
        if (id !== row.studentId && studentMap.has(id) && !posSet.has(id) && !uniqueNeg.includes(id)) {
          uniqueNeg.push(id);
        }
      }
    }

    if (uniquePos.length > 0 || uniqueNeg.length > 0) {
      respondentIds.add(row.studentId);
    }
    outgoingCount.set(row.studentId, uniquePos.length);
    positiveTargetsByFrom.set(row.studentId, posSet);

    const chooserName = studentMap.get(row.studentId)?.full_name ?? '';
    uniquePos.forEach((targetId, idx) => {
      const weight = weightingMode === 'rank' ? (RANK_WEIGHTS[idx] ?? 1) : 1;
      chosenCount.set(targetId, (chosenCount.get(targetId) ?? 0) + 1);
      weightedScoreMap.set(targetId, (weightedScoreMap.get(targetId) ?? 0) + weight);
      chosenBy.set(targetId, [...(chosenBy.get(targetId) ?? []), chooserName]);
      edges.push({
        fromId: row.studentId,
        toId: targetId,
        kind: 'positive',
        rank: idx + 1,
        weight,
        reason: row.positiveReason,
      });
    });

    uniqueNeg.forEach((targetId, idx) => {
      rejectedCount.set(targetId, (rejectedCount.get(targetId) ?? 0) + 1);
      edges.push({
        fromId: row.studentId,
        toId: targetId,
        kind: 'negative',
        rank: idx + 1,
        weight: 1,
        reason: row.negativeReason,
      });
    });
  }

  // Hitung pasangan mutual (A <-> B) dan klik (subgrup mutual minimal 3 siswa)
  const mutualPairs: SociometryMutualPair[] = [];
  const mutualAdj = new Map<number, Set<number>>(classStudents.map((s) => [s.id, new Set<number>()]));
  for (let i = 0; i < classStudents.length; i += 1) {
    for (let j = i + 1; j < classStudents.length; j += 1) {
      const a = classStudents[i];
      const b = classStudents[j];
      const aLikesB = positiveTargetsByFrom.get(a.id)?.has(b.id) ?? false;
      const bLikesA = positiveTargetsByFrom.get(b.id)?.has(a.id) ?? false;
      if (aLikesB && bLikesA) {
        mutualPairs.push({ aId: a.id, bId: b.id, aName: a.full_name, bName: b.full_name });
        mutualAdj.get(a.id)?.add(b.id);
        mutualAdj.get(b.id)?.add(a.id);
      }
    }
  }

  const cliques: SociometryClique[] = [];
  const bronKerbosch = (r: number[], p: number[], x: number[]) => {
    if (p.length === 0 && x.length === 0) {
      if (r.length >= 3) {
        cliques.push({
          memberIds: r,
          memberNames: r.map((id) => studentMap.get(id)?.full_name ?? ''),
        });
      }
      return;
    }
    const pCopy = [...p];
    for (const v of pCopy) {
      const nbrs = mutualAdj.get(v) ?? new Set<number>();
      bronKerbosch(
        [...r, v],
        p.filter((u) => nbrs.has(u)),
        x.filter((u) => nbrs.has(u)),
      );
      p = p.filter((u) => u !== v);
      x.push(v);
    }
  };
  bronKerbosch(
    [],
    classStudents.map((s) => s.id),
    [],
  );

  const cohesionIndex = n > 1 ? Math.round(((2 * mutualPairs.length) / (n * (n - 1))) * 1000) / 1000 : 0;
  const starThreshold = Math.max(3, Math.ceil(n * 0.25));
  const summary: Record<SociometryCategory, number> = {
    Star: 0,
    Average: 0,
    Neglected: 0,
    Isolated: 0,
    Rejected: 0,
  };

  const classified = classStudents.map((student) => {
    const pos = chosenCount.get(student.id) ?? 0;
    const weighted = weightedScoreMap.get(student.id) ?? 0;
    const neg = rejectedCount.get(student.id) ?? 0;
    const out = outgoingCount.get(student.id) ?? 0;
    const ip = n > 1 ? Math.round((pos / (n - 1)) * 1000) / 1000 : 0;
    const ir = negativeActive && n > 1 ? Math.round((neg / (n - 1)) * 1000) / 1000 : 0;

    let category: SociometryCategory = 'Average';
    if (negativeActive && ((neg >= 2 && neg > pos) || (neg >= 1 && pos === 0))) {
      category = 'Rejected';
    } else if (pos === 0 && neg === 0) {
      category = 'Isolated';
    } else if (pos >= starThreshold && neg <= 1) {
      category = 'Star';
    } else if (pos === 1 && neg === 0 && n >= 4) {
      category = 'Neglected';
    }

    summary[category] += 1;
    return {
      student,
      chosenCount: pos,
      weightedScore: weighted,
      rejectedCount: neg,
      outgoingCount: out,
      hasSubmitted: respondentIds.has(student.id),
      ip,
      ir,
      netScore: weighted - neg,
      category,
      chosenByNames: chosenBy.get(student.id) ?? [],
    };
  });

  // Susun koordinat SVG konsentris: Star di tengah, Average di cincin tengah, lainnya di cincin luar.
  const center = { x: 300, y: 230 };
  const rings: Record<SociometryCategory, typeof classified> = {
    Star: classified.filter((c) => c.category === 'Star'),
    Average: classified.filter((c) => c.category === 'Average'),
    Neglected: classified.filter((c) => c.category === 'Neglected'),
    Isolated: classified.filter((c) => c.category === 'Isolated'),
    Rejected: classified.filter((c) => c.category === 'Rejected'),
  };

  const outer = [...rings.Neglected, ...rings.Isolated, ...rings.Rejected];
  const positioned = new Map<number, { x: number; y: number }>();

  const placeRing = (items: typeof classified, rx: number, ry: number, angleOffset = 0) => {
    if (items.length === 0) return;
    if (items.length === 1 && rx < 90) {
      positioned.set(items[0].student.id, { x: center.x, y: center.y });
      return;
    }
    items.forEach((item, idx) => {
      const angle = angleOffset + (2 * Math.PI * idx) / items.length;
      positioned.set(item.student.id, {
        x: Math.round(center.x + rx * Math.cos(angle)),
        y: Math.round(center.y + ry * Math.sin(angle)),
      });
    });
  };

  placeRing(rings.Star, 58, 48, -Math.PI / 2);
  placeRing(rings.Average, 145, 118, -Math.PI / 2 + 0.3);
  placeRing(outer, 235, 178, -Math.PI / 2 + 0.15);

  const nodes: SociometryNodeResult[] = classified.map((item) => {
    const coords = positioned.get(item.student.id) ?? center;
    return { ...item, x: coords.x, y: coords.y };
  });

  return {
    nodes,
    edges,
    summary,
    respondentCount: respondentIds.size,
    cohesionIndex,
    mutualPairs,
    cliques,
    weightingMode,
    negativeActive,
  };
}

export function scoreVakAssessment(
  items: CustomInstrumentItemRow[],
  answers: Record<string, string | number>,
) {
  const scores: Record<'Visual' | 'Auditori' | 'Kinestetik', number> = {
    Visual: 0,
    Auditori: 0,
    Kinestetik: 0,
  };
  for (const q of items) {
    const raw = answers[q.id];
    if (raw === undefined || raw === null || raw === '') continue;
    if (q.domain_code === 'ABC') {
      const s = String(raw).trim().toUpperCase();
      if (s === 'A' || s === 'V' || s === '0') scores.Visual += 1;
      else if (s === 'B' || s === '1') scores.Auditori += 1;
      else if (s === 'C' || s === 'K' || s === '2') scores.Kinestetik += 1;
    } else if (q.domain_code === 'Visual' || q.domain_code === 'Auditori' || q.domain_code === 'Kinestetik') {
      scores[q.domain_code] += Number(raw) || 0;
    }
  }
  const sorted = (Object.entries(scores) as ['Visual' | 'Auditori' | 'Kinestetik', number][]).sort(
    (a, b) => b[1] - a[1],
  );
  const topScore = sorted[0][1];
  const dominants = sorted.filter(([, s]) => s === topScore).map(([style]) => style);
  const summary =
    topScore === 0
      ? 'Belum ada preferensi menonjol'
      : dominants.length > 1
        ? `Kombinasi ${dominants.join(' & ')}`
        : `Dominan ${dominants[0]}`;

  return {
    scores,
    dominants,
    summary,
    recommendation: dominants.map((d) => `${d}: ${VAK_RECOMMENDATIONS[d]}`).join(' '),
  };
}

export function scoreRiasecAssessment(
  items: CustomInstrumentItemRow[],
  answers: Record<string, number | string>,
) {
  const scores: Record<'R' | 'I' | 'A' | 'S' | 'E' | 'C', number> = {
    R: 0,
    I: 0,
    A: 0,
    S: 0,
    E: 0,
    C: 0,
  };
  for (const q of items) {
    const code = q.domain_code as keyof typeof scores;
    if (!(code in scores)) continue;
    const raw = answers[q.id];
    const num = typeof raw === 'string' && raw.toUpperCase() === 'YA' ? 1 : Number(raw) || 0;
    scores[code] += num;
  }
  const ranked = (Object.entries(scores) as ['R' | 'I' | 'A' | 'S' | 'E' | 'C', number][])
    .sort((a, b) => b[1] - a[1])
    .map(([code, score]) => ({
      code,
      score,
      ...RIASEC_CAREER_MAP[code],
    }));

  const hollandCode = ranked
    .slice(0, 3)
    .map((r) => r.code)
    .join('');

  return {
    scores,
    ranked,
    hollandCode,
    summary: `Kode Holland ${hollandCode} (${ranked[0].title})`,
  };
}

export function scoreDcmAssessment(items: CustomInstrumentItemRow[], checkedIds: string[]) {
  const checkedSet = new Set(checkedIds);
  const domainGroups = new Map<string, { code: string; total: number; checked: number }>();
  for (const item of items) {
    const label = item.domain_label || item.domain_code;
    const prev = domainGroups.get(label) ?? { code: item.domain_code, total: 0, checked: 0 };
    prev.total += 1;
    if (checkedSet.has(item.id)) prev.checked += 1;
    domainGroups.set(label, prev);
  }
  const breakdown = Array.from(domainGroups.entries())
    .map(([domain, stat]) => ({
      domain,
      code: stat.code,
      checked: stat.checked,
      total: stat.total,
      percentage: stat.total > 0 ? Math.round((stat.checked / stat.total) * 100) : 0,
    }))
    .sort((a, b) => b.percentage - a.percentage || b.checked - a.checked);

  const top = breakdown.filter((b) => b.checked > 0).slice(0, 2);
  const summary =
    top.length === 0
      ? `0/${items.length} butir masalah (Kondisi stabil)`
      : `${checkedSet.size}/${items.length} butir — Fokus: ${top.map((t) => t.domain).join(', ')}`;

  return {
    totalChecked: checkedSet.size,
    totalItems: items.length,
    breakdown,
    summary,
  };
}

export function scoreAumPtsdlAssessment(
  items: CustomInstrumentItemRow[],
  answers: Record<string, AumScaleCode | number>,
  openAnswers: string[] = [],
) {
  const scaleRawByCode = new Map(AUM_PTSDL_SCALE.map((s) => [s.code, s.rawValue]));
  const stats = new Map<AumDomainCode, { score: number; maxScore: number; itemCount: number }>(
    AUM_PTSDL_DOMAINS.map((d) => [d.code, { score: 0, maxScore: 0, itemCount: 0 }]),
  );

  for (const item of items) {
    const code = item.domain_code as AumDomainCode;
    const bucket = stats.get(code);
    if (!bucket) continue;
    bucket.itemCount += 1;
    bucket.maxScore += 4;
    const ans = answers[item.id];
    if (ans === undefined || ans === null) continue;
    let raw = typeof ans === 'number' ? Math.max(0, Math.min(4, Math.round(ans))) : (scaleRawByCode.get(String(ans).toUpperCase() as AumScaleCode) ?? 0);
    if (item.scoring_direction === 'negatif') {
      raw = 4 - raw;
    }
    bucket.score += raw;
  }

  const domains = AUM_PTSDL_DOMAINS.map((meta) => {
    const st = stats.get(meta.code) ?? { score: 0, maxScore: 0, itemCount: 0 };
    const percentage = st.maxScore > 0 ? Math.round((st.score / st.maxScore) * 100) : 0;
    return {
      code: meta.code,
      label: meta.label,
      score: st.score,
      maxScore: st.maxScore,
      itemCount: st.itemCount,
      percentage,
    };
  });

  const totalScore = domains.reduce((s, d) => s + d.score, 0);
  const maxTotalScore = domains.reduce((s, d) => s + d.maxScore, 0);
  const overallPercentage = maxTotalScore > 0 ? Math.round((totalScore / maxTotalScore) * 100) : 0;
  const weakDomains = domains
    .filter((d) => d.itemCount > 0)
    .slice()
    .sort((a, b) => a.percentage - b.percentage);
  const priorityLabel =
    weakDomains.length > 0 ? `${weakDomains[0].code} (${weakDomains[0].percentage}%)` : '-';

  return {
    domains,
    totalScore,
    maxTotalScore,
    overallPercentage,
    priorityDomain: weakDomains[0]?.code ?? null,
    openAnswers: openAnswers.map((t) => t.trim()),
    summary: `Skor Mutu Belajar ${overallPercentage}% (${totalScore}/${maxTotalScore}) — Prioritas Pembinaan: ${priorityLabel}`,
  };
}

export function buildManualRecapDetail(
  type: ByoiInstrumentType,
  domainScores: Record<string, number>,
  note = '',
): { summary: string; detail: Record<string, unknown> } {
  const cleanNote = note.trim();
  if (type === 'VAK') {
    const scores = {
      Visual: Number(domainScores.Visual ?? 0),
      Auditori: Number(domainScores.Auditori ?? 0),
      Kinestetik: Number(domainScores.Kinestetik ?? 0),
    };
    const sorted = (Object.entries(scores) as ['Visual' | 'Auditori' | 'Kinestetik', number][]).sort((a, b) => b[1] - a[1]);
    const dom = sorted[0][0];
    return {
      summary: `Rekap Manual — Dominan ${dom} (V:${scores.Visual} A:${scores.Auditori} K:${scores.Kinestetik})`,
      detail: { manual: true, scores, dominants: [dom], recommendation: VAK_RECOMMENDATIONS[dom], note: cleanNote },
    };
  }
  if (type === 'RIASEC') {
    const codes = ['R', 'I', 'A', 'S', 'E', 'C'] as const;
    const scores = Object.fromEntries(codes.map((c) => [c, Number(domainScores[c] ?? 0)])) as Record<
      (typeof codes)[number],
      number
    >;
    const ranked = codes
      .map((code) => ({ code, score: scores[code], ...RIASEC_CAREER_MAP[code] }))
      .sort((a, b) => b.score - a.score);
    const hollandCode = ranked.slice(0, 3).map((r) => r.code).join('');
    return {
      summary: `Rekap Manual — Kode Holland ${hollandCode} (${ranked[0].title})`,
      detail: { manual: true, scores, ranked, hollandCode, note: cleanNote },
    };
  }
  if (type === 'AUM_PTSDL') {
    const codes: AumDomainCode[] = ['P', 'T', 'S', 'D', 'L'];
    const scores = Object.fromEntries(codes.map((c) => [c, Number(domainScores[c] ?? 0)]));
    const total = codes.reduce((s, c) => s + scores[c], 0);
    return {
      summary: `Rekap Manual AUM PTSDL — Total Skor ${total} (P:${scores.P} T:${scores.T} S:${scores.S} D:${scores.D} L:${scores.L})`,
      detail: { manual: true, scores, totalScore: total, note: cleanNote },
    };
  }
  const entries = Object.entries(domainScores).sort((a, b) => b[1] - a[1]);
  const totalChecked = entries.reduce((s, [, v]) => s + (Number(v) || 0), 0);
  const top = entries.filter(([, v]) => v > 0).slice(0, 2).map(([k]) => k);
  return {
    summary: `Rekap Manual DCM — Total ${totalChecked} butir${top.length ? ` (${top.join(', ')})` : ''}`,
    detail: { manual: true, domainScores, totalChecked, note: cleanNote },
  };
}

export function computeEarlyWarnings(input: {
  students: Student[];
  akpdResponses: AkpdResponse[];
  akpdQuestions: AkpdQuestionRow[];
  sociometrySessions: SociometrySession[];
  behaviorLogs?: { student_id: number; category: string; description: string; points: number }[];
}): EarlyWarningItem[] {
  const criticalMap = new Map(
    input.akpdQuestions.filter((q) => q.is_critical === 1).map((q) => [q.id, q]),
  );

  // Ambil respons AKPD terbaru per siswa
  const latestAkpdByStudent = new Map<number, AkpdResponse>();
  for (const r of input.akpdResponses) {
    const prev = latestAkpdByStudent.get(r.student_id);
    if (!prev || r.submitted_at >= prev.submitted_at) {
      latestAkpdByStudent.set(r.student_id, r);
    }
  }

  // Ambil sesi sosiometri terbaru per kelas
  const latestSocByClass = new Map<string, SociometrySession>();
  for (const s of input.sociometrySessions) {
    const prev = latestSocByClass.get(s.class_name);
    if (!prev || s.created_at >= prev.created_at) {
      latestSocByClass.set(s.class_name, s);
    }
  }

  const socStatusByStudent = new Map<number, SociometryCategory>();
  for (const [className, session] of latestSocByClass.entries()) {
    const classStudents = input.students.filter(
      (st) => st.class_name === className && isStudentActive(st),
    );
    if (classStudents.length === 0) continue;
    let parsed: SociometryChoice[] = [];
    try {
      parsed = JSON.parse(session.choices_json) as SociometryChoice[];
    } catch {
      parsed = [];
    }
    if (parsed.length === 0) continue;
    const analysis = analyzeSociometry(classStudents, parsed, {
      weightingMode: session.weighting_mode ?? 'equal',
      negativeEnabled: session.negative_enabled === 1 ? true : undefined,
    });
    for (const node of analysis.nodes) {
      socStatusByStudent.set(node.student.id, node.category);
    }
  }

  const behaviorStats = new Map<number, { points: number; alpaCount: number }>();
  for (const log of input.behaviorLogs ?? []) {
    if (log.category !== 'Pelanggaran') continue;
    const prev = behaviorStats.get(log.student_id) ?? { points: 0, alpaCount: 0 };
    // Poin pelanggaran dapat disimpan sebagai angka negatif maupun besaran positif.
    prev.points += Math.abs(log.points);
    if (/\balpa\b|tanpa keterangan|bolos/i.test(log.description)) prev.alpaCount += 1;
    behaviorStats.set(log.student_id, prev);
  }

  const warnings: EarlyWarningItem[] = [];
  for (const student of input.students) {
    if (!isStudentActive(student)) continue;
    const reasons: string[] = [];
    let severity: 'high' | 'medium' = 'medium';

    if (student.risk_flag === 1) {
      reasons.push('Ditandai prioritas pendampingan oleh Guru BK');
    }

    const akpd = latestAkpdByStudent.get(student.id);
    if (akpd) {
      let ids: string[] = [];
      try {
        ids = JSON.parse(akpd.answers_json) as string[];
      } catch {
        ids = [];
      }
      const critHits = ids.map((id) => criticalMap.get(id)).filter((q): q is AkpdQuestionRow => Boolean(q));
      if (critHits.length > 0) {
        severity = 'high';
        reasons.push(`Butir krisis AKPD (${critHits.map((c) => c.id).join(', ')})`);
      }
    }

    const socCat = socStatusByStudent.get(student.id);
    if (socCat === 'Rejected' || socCat === 'Isolated') {
      severity = 'high';
      reasons.push(`Sosiometri kelas: ${socCat === 'Rejected' ? 'Ditolak (Rejected)' : 'Terisolir (Isolated)'}`);
    }

    const beh = behaviorStats.get(student.id);
    if (beh) {
      if (beh.alpaCount >= 3) {
        severity = 'high';
        reasons.push(`Ketidakhadiran tanpa keterangan (${beh.alpaCount} kali)`);
      }
      if (beh.points >= 50) {
        severity = 'high';
        reasons.push(`Akumulasi poin pelanggaran (${beh.points} poin)`);
      }
    }

    if (reasons.length > 0) {
      warnings.push({ student, reasons, severity });
    }
  }

  return warnings.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'high' ? -1 : 1;
    return b.reasons.length - a.reasons.length || a.student.full_name.localeCompare(b.student.full_name);
  });
}

const GANJIL_MONTHS = ['Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const GENAP_MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni'];

export function generateProtaPromes(rankedTopics: AkpdTopicRank[], targetClass: string): ProtaPromesEntry[] {
  const active = rankedTopics.filter((t) => t.count > 0);
  const source = active.length > 0 ? active.slice(0, 12) : rankedTopics.slice(0, 8);

  const entries: ProtaPromesEntry[] = source.map((item, idx) => {
    const semester: 'Ganjil' | 'Genap' = idx % 2 === 0 ? 'Ganjil' : 'Genap';
    const months = semester === 'Ganjil' ? GANJIL_MONTHS : GENAP_MONTHS;
    const month = months[Math.floor(idx / 2) % months.length];
    return {
      id: `PROTA-${item.questionId}`,
      component: item.recommendedComponent,
      domain: item.domain,
      topic: item.topic,
      skkpdAspect: item.skkpdAspect,
      semester,
      month,
      targetGroup: item.recommendedComponent === 'Layanan Responsif' ? `Siswa Prioritas (${targetClass})` : targetClass,
      priorityPercentage: item.relativeWeight || item.percentage,
      isCritical: item.isCritical,
    };
  });

  // Pastikan komponen Dukungan Sistem selalu terwakili pada siklus administrasi & kolaborasi wali kelas.
  if (!entries.some((e) => e.component === 'Dukungan Sistem')) {
    entries.push({
      id: 'PROTA-DUKUNGAN-1',
      component: 'Dukungan Sistem',
      domain: 'Belajar',
      topic: 'Kolaborasi Guru BK, Wali Kelas, dan Orang Tua dalam Evaluasi Perkembangan Siswa',
      skkpdAspect: '7. Pengembangan Diri',
      semester: 'Genap',
      month: 'Juni',
      targetGroup: `Wali Kelas & Ortu (${targetClass})`,
      priorityPercentage: 0,
      isCritical: false,
    });
  }

  return entries;
}

export function parseDimensiProfilLulusan(raw?: string | null): DimensiProfilLulusan[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map(String) as DimensiProfilLulusan[] : [];
  } catch {
    return [];
  }
}

export function generateRplDraft(params: {
  topic: string;
  domain: ServiceDomain;
  component: ServiceComponent;
  skkpdGoal: string;
  targetClass: string;
  academicYear: string;
  semester: 'Ganjil' | 'Genap';
}): {
  purpose: string;
  method: string;
  media: string;
  steps: RplSteps;
  lkpdText: string;
  evaluation: RplEvaluation;
  jenisLayanan: string;
  alokasiWaktu: string;
  identifikasiLayanan: string;
  dimensiProfilLulusan: DimensiProfilLulusan[];
  tujuanKhusus: string;
  praktikPedagogis: string;
  mitraLayanan: string;
  lingkunganRuangFisik: string;
  lingkunganRuangVirtual: string;
  lingkunganBudayaBelajar: string;
  pemanfaatanDigital: string;
  kegiatanAwal: string;
  intiMemahami: string;
  intiMengaplikasi: string;
  intiMerefleksi: string;
  kegiatanPenutup: string;
  asesmenProses: string;
  asesmenHasil: string;
  catatanTindakLanjut: string;
} {
  const isResponsif = params.component === 'Layanan Responsif';
  const jenisLayanan = isResponsif ? 'Konseling / Layanan Responsif' : 'Bimbingan Klasikal';
  const alokasiWaktu = '2 JP x @ 45 Menit';
  const method = isResponsif
    ? 'Konseling / Diskusi Reflektif Kelompok Kecil, Role-Play, dan Kontrak Perilaku'
    : 'Diskusi Kelompok, Pemodelan (Modelling), dan Analisis Kasus';
  const media = 'Slide Presentasi, Lembar Kerja Peserta Didik (LKPD), Kartu Kasus';
  const purpose = `Peserta didik kelas ${params.targetClass} mampu memahami, merefleksikan, dan menerapkan strategi praktis terkait "${params.topic}" selaras dengan capaian ${params.skkpdGoal}.`;
  const tujuanKhusus =
    `1. Peserta didik mampu menganalisis situasi nyata dan kebutuhan diri terkait "${params.topic}".\n` +
    `2. Peserta didik mampu berkolaborasi menemukan alternatif sikap dan solusi positif bersama kelompok.\n` +
    `3. Peserta didik mampu mempraktikkan langkah aksi nyata terkait "${params.topic}" dalam kehidupan sehari-hari.`;

  const identifikasiLayanan =
    `Materi "${params.topic}" mencakup pengetahuan faktual, konseptual, dan praktik yang dirancang sesuai kebutuhan serta kesiapan peserta didik kelas ${params.targetClass} pada bidang ${params.domain}.`;
  const dimensiProfilLulusan: DimensiProfilLulusan[] = [
    'Penalaran Kritis',
    'Kolaborasi',
    'Kemandirian',
    'Komunikasi',
  ];
  const praktikPedagogis = `${method}. Dengan media: ${media}.`;
  const mitraLayanan = 'Wali Kelas, Guru Mata Pelajaran, dan Rekan Sejawat';
  const lingkunganRuangFisik = `Ruang kelas ${params.targetClass} / Ruang Bimbingan dan Konseling`;
  const lingkunganRuangVirtual = 'Grup WhatsApp kelas / LMS sekolah untuk diskusi lanjutan dan pengumpulan umpan balik';
  const lingkunganBudayaBelajar = 'Aktif, Berkesadaran, Berpartisipasi, dan Kolaboratif';
  const pemanfaatanDigital = 'Slide interaktif dan formulir digital (Google Form / QR Evaluasi) untuk asesmen akhir';

  const kegiatanAwal =
    '1. Memberikan salam/sapaan hangat, mengecek kehadiran & kesiapan peserta didik, lalu mengajak berdoa.\n' +
    `2. Guru BK memberikan pengantar singkat tentang tujuan layanan terkait "${params.topic}".\n` +
    '3. Membina hubungan baik dan mencairkan suasana kelas melalui ice breaking yang menggembirakan.';
  const intiMemahami =
    '1. Menyajikan Situasi Pemantik: Guru BK menayangkan slide/gambar situasi nyata terkait "' +
    params.topic +
    '" untuk diamati dan dianalisis peserta didik.\n' +
    '2. Membentuk kelompok kecil sesuai kesiapan dan gaya belajar peserta didik.';
  const intiMengaplikasi =
    '3. Mengkolaborasi: Guru BK membagikan LKPD/kartu kasus; tiap kelompok menganalisis dan mengaitkan dengan konsep materi.\n' +
    '4. Mengkomunikasikan: Setiap kelompok mempresentasikan hasil analisis, kelompok lain menanggapi/bertanya, dan Guru BK mengklarifikasi.';
  const intiMerefleksi =
    '5. Memodelkan: Guru BK memfasilitasi 1–2 peserta didik untuk memodelkan contoh perilaku/keterampilan positif.\n' +
    '6. Latihan berpasangan: Peserta didik berlatih meniru model secara berpasangan dan Guru BK memberi penguatan serta apresiasi.';
  const kegiatanPenutup =
    '1. Guru BK mengajak peserta didik melakukan refleksi sadar atas pengalaman dan pemahaman baru yang diperoleh.\n' +
    '2. Peserta didik menuliskan satu komitmen tindakan nyata dan mengisi evaluasi singkat.\n' +
    '3. Guru BK menyampaikan rencana layanan berikutnya dan menutup kegiatan dengan doa serta salam.';

  const steps: RplSteps = {
    durasi: alokasiWaktu,
    apersepsi: kegiatanAwal,
    inti: `${intiMemahami}\n\n${intiMengaplikasi}\n\n${intiMerefleksi}`,
    penutup: kegiatanPenutup,
  };

  const lkpdText =
    `LEMBAR KERJA PESERTA DIDIK (LKPD)\n` +
    `Topik Layanan: ${params.topic}\n` +
    `Bidang / Kelas: ${params.domain} / ${params.targetClass}\n\n` +
    `Petunjuk: Diskusikan bersama kelompok atau isi secara mandiri berdasarkan pengalamanmu.\n` +
    `1. Apa tantangan utama yang paling sering kamu temui terkait "${params.topic}"?\n` +
    `2. Apa dampak positif jika tantangan tersebut berhasil kamu kelola dengan baik?\n` +
    `3. Tuliskan 2 langkah nyata yang akan kamu lakukan dalam 7 hari ke depan:\n` +
    `   a. ......................................................................................\n` +
    `   b. ......................................................................................`;

  const asesmenProses =
    'Guru BK mengamati keterlaksanaan sintaks Deep Learning, keaktifan, kerja sama kelompok, dan respons peserta didik menggunakan lembar observasi.';
  const asesmenHasil =
    'Peserta didik mengisi angket evaluasi setelah layanan meliputi Pemahaman Baru (Understanding), Perasaan Positif (Comfortable), dan Rencana Tindakan (Action).';
  const catatanTindakLanjut =
    'Peserta didik yang menunjukkan kebutuhan pendampingan khusus ditindaklanjuti melalui layanan konseling individu atau kelompok.';

  const evaluation: RplEvaluation = {
    proses: asesmenProses,
    hasil: asesmenHasil,
  };

  return {
    purpose,
    method,
    media,
    steps,
    lkpdText,
    evaluation,
    jenisLayanan,
    alokasiWaktu,
    identifikasiLayanan,
    dimensiProfilLulusan,
    tujuanKhusus,
    praktikPedagogis,
    mitraLayanan,
    lingkunganRuangFisik,
    lingkunganRuangVirtual,
    lingkunganBudayaBelajar,
    pemanfaatanDigital,
    kegiatanAwal,
    intiMemahami,
    intiMengaplikasi,
    intiMerefleksi,
    kegiatanPenutup,
    asesmenProses,
    asesmenHasil,
    catatanTindakLanjut,
  };
}

// ==================== MODUL 6: TATA PERSURATAN RESMI ====================

export const LETTER_TYPE_OPTIONS: Array<{
  type: OfficialLetterType;
  label: string;
  code: string;
  description: string;
}> = [
  {
    type: 'PANGGILAN_ORTU',
    label: 'Surat Panggilan Orang Tua / Wali Siswa',
    code: 'BK-PGL',
    description: 'Undangan resmi konsultasi perkembangan belajar, kehadiran, atau perilaku siswa.',
  },
  {
    type: 'INFORMED_CONSENT',
    label: 'Lembar Persetujuan Konseling (Informed Consent)',
    code: 'BK-IC',
    description: 'Persetujuan tertulis konseli/orang tua sebelum layanan konseling intensif.',
  },
  {
    type: 'HOME_VISIT',
    label: 'Surat Tugas & Berita Acara Kunjungan Rumah',
    code: 'BK-HV',
    description: 'Penugasan Guru BK serta catatan pelaksanaan kunjungan rumah (Home Visit).',
  },
  {
    type: 'KONFERENSI_KASUS',
    label: 'Surat Undangan Konferensi Kasus',
    code: 'BK-KK',
    description: 'Undangan rapat tertutup Wali Kelas, Waka Kesiswaan, dan Guru Mapel terkait kasus siswa.',
  },
  {
    type: 'ALIH_TANGAN',
    label: 'Surat Pengantar Alih Tangan Kasus (Referral)',
    code: 'BK-RFL',
    description: 'Rujukan resmi ke Psikolog Klinis, Puskesmas, atau Instansi Perlindungan Anak.',
  },
  {
    type: 'REKOMENDASI',
    label: 'Surat Keterangan / Rekomendasi Siswa',
    code: 'BK-REK',
    description: 'Surat rekomendasi resmi untuk keperluan Beasiswa, SNBP, atau Seleksi Kerja.',
  },
];

const ROMAN_MONTHS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

export function formatOfficialLetterNumber(
  counter: number,
  letterType: OfficialLetterType,
  issueDate: string,
): string {
  const num = String(Math.max(1, counter)).padStart(3, '0');
  const code = LETTER_TYPE_OPTIONS.find((t) => t.type === letterType)?.code ?? 'BK';
  const parsed = new Date(`${issueDate}T00:00:00`);
  const monthIdx = Number.isNaN(parsed.getTime()) ? new Date().getMonth() : parsed.getMonth();
  const year = Number.isNaN(parsed.getTime()) ? new Date().getFullYear() : parsed.getFullYear();
  return `421.4/${num}/${code}/${ROMAN_MONTHS[monthIdx]}/${year}`;
}

export const CASE_DOC_TYPE_OPTIONS: Array<{
  type: BkCaseDocType;
  label: string;
  shortLabel: string;
  code: string;
  description: string;
}> = [
  {
    type: 'home_visit',
    label: 'Berita Acara Kunjungan Rumah (Home Visit)',
    shortLabel: 'Home Visit',
    code: 'BK-HV',
    description: 'Dokumentasi resmi kunjungan rumah bersama orang tua/wali beserta rencana tindak lanjut.',
  },
  {
    type: 'case_conference',
    label: 'Berita Acara Konferensi Kasus',
    shortLabel: 'Konferensi Kasus',
    code: 'BK-KK',
    description: 'Notulensi forum terbatas pemecahan kasus siswa dengan klausul asas kerahasiaan BK.',
  },
  {
    type: 'informed_consent',
    label: 'Surat Persetujuan Konseling (Informed Consent)',
    shortLabel: 'Informed Consent',
    code: 'BK-IC',
    description: 'Pernyataan persetujuan sadar konseli & orang tua/wali beserta batas pengecualian kerahasiaan.',
  },
  {
    type: 'referral',
    label: 'Surat Alih Tangan Kasus (Referral)',
    shortLabel: 'Referral / Alih Tangan',
    code: 'BK-ATK',
    description: 'Pengantar rujukan profesional ke Psikolog, Psikiater, Dokter/Puskesmas, atau UPTD PPA.',
  },
];

export function formatCaseDocNumber(
  seq: number,
  docType: BkCaseDocType,
  eventDate: string,
): string {
  const num = String(Math.max(1, seq)).padStart(3, '0');
  const code = CASE_DOC_TYPE_OPTIONS.find((t) => t.type === docType)?.code ?? 'BK-DOC';
  const parsed = new Date(`${eventDate}T00:00:00`);
  const monthIdx = Number.isNaN(parsed.getTime()) ? new Date().getMonth() : parsed.getMonth();
  const year = Number.isNaN(parsed.getTime()) ? new Date().getFullYear() : parsed.getFullYear();
  return `${num}/${code}/${ROMAN_MONTHS[monthIdx]}/${year}`;
}

export function createDefaultCaseDocPayload(
  docType: BkCaseDocType,
  student: Student | null,
  settings: SchoolSettings,
): BkCaseDocPayload {
  const contact = resolvePrimaryParentContact(student);
  const base = {
    studentName: student?.full_name ?? '',
    studentNisn: student?.nisn ?? '',
    studentClass: student?.class_name ?? '',
    studentAddress: student?.address ?? '',
    parentName: contact.primaryName,
  };
  const counselor = settings.counselor_name || '';

  switch (docType) {
    case 'home_visit':
      return {
        ...base,
        counselorName: counselor,
        coCounselorName: '',
        familyMet: contact.primaryName,
        familyRelation: 'Orang Tua / Wali',
        purpose: '',
        familyEnvironmentFindings: '',
        agreementPlan: '',
      };
    case 'case_conference':
      return {
        ...base,
        chairperson: counselor || settings.coordinator_name || '',
        notetaker: counselor,
        participants: [
          { name: counselor || 'Guru BK', role: 'Guru BK / Konselor' },
          { name: '', role: `Wali Kelas ${base.studentClass || '-'}` },
          { name: base.parentName || '', role: 'Orang Tua / Wali Siswa' },
        ],
        problemDescription: '',
        participantInputs: '',
        jointDecision: '',
      };
    case 'informed_consent':
      return {
        ...base,
        parentRelation: 'Orang Tua / Wali',
        parentPhone: contact.primaryPhone,
        counselorName: counselor,
        serviceScope: 'Konseling Individual & Pendampingan Perkembangan Peserta Didik',
        rightsStatement:
          'Konseli dan orang tua/wali memahami hak untuk memperoleh layanan secara sukarela, bermartabat, mengetahui tujuan dan proses pendampingan, serta berhak mengajukan pertanyaan atau meninjau ulang keikutsertaan selama layanan berlangsung.',
        confidentialityClause:
          'Seluruh keterangan dan catatan konseling dijaga kerahasiaannya sesuai Kode Etik Profesi Bimbingan dan Konseling Indonesia, KECUALI apabila terdapat ancaman serius terhadap keselamatan jiwa diri konseli atau orang lain, tindak kekerasan/bahaya hukum yang wajib dilaporkan, atau atas persetujuan tertulis konseli/wali.',
        consentStatus: 'Setuju',
        notes: '',
      };
    case 'referral':
      return {
        ...base,
        targetAgency: 'Psikolog Klinis',
        targetRecipientName: '',
        referralNeedDescription: '',
        priorBkServices: 'Konseling individual awal, identifikasi kebutuhan, dan koordinasi bersama orang tua/wali.',
        attachedDocuments: 'Ringkasan riwayat layanan BK non-rahasia & salinan persetujuan orang tua/wali',
        parentConsentConfirmed: true,
        parentConsentNote: 'Orang tua/wali telah menerima penjelasan dan menyetujui alih tangan kasus.',
        counselorName: counselor,
      };
  }
}

export function parseCaseDocPayload<T extends BkCaseDocPayload>(
  raw: string,
  fallback: T,
): T {
  try {
    const parsed = JSON.parse(raw) as Partial<T>;
    if (parsed && typeof parsed === 'object') {
      return { ...fallback, ...parsed };
    }
  } catch {
    // Kembalikan fallback jika JSON rusak.
  }
  return fallback;
}

export function buildCaseDocSummary(
  docType: BkCaseDocType,
  payload: BkCaseDocPayload,
  student?: Student | null,
): string {
  const label = CASE_DOC_TYPE_OPTIONS.find((o) => o.type === docType)?.shortLabel ?? docType;
  const sName = student?.full_name || payload.studentName || 'Konseli';
  const sCls = student?.class_name || payload.studentClass;
  const studentTag = sCls ? `${sName} (${sCls})` : sName;
  if (docType === 'home_visit') {
    const p = payload as HomeVisitDocPayload;
    return p.purpose.trim() ? `${label} • ${studentTag}: ${p.purpose.trim()}` : `${label} • ${studentTag}`;
  }
  if (docType === 'case_conference') {
    const p = payload as CaseConferenceDocPayload;
    return p.jointDecision.trim()
      ? `${label} • ${studentTag}: ${p.jointDecision.trim()}`
      : `${label} • ${studentTag}`;
  }
  if (docType === 'informed_consent') {
    const p = payload as InformedConsentDocPayload;
    return `${label} • ${studentTag} (${p.consentStatus})`;
  }
  const p = payload as ReferralDocPayload;
  return `${label} • ${studentTag} → ${p.targetAgency || 'Ahli Rujukan'}`;
}

export function formatDateId(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
}

export function generateLetterDefaults(params: {
  type: OfficialLetterType;
  student: Student | null;
  settings: SchoolSettings;
  issueDate: string;
}): LetterContentPayload {
  const contact = resolvePrimaryParentContact(params.student);
  const ttlText = composeBirthPlaceDate(
    params.student?.birth_place,
    params.student?.birth_date,
    params.student?.birth_place_date,
  );
  const sName = params.student?.full_name || '....................................';
  const sClass = params.student?.class_name || '............';
  const sNisn = params.student?.nisn || '-';
  const sParent = contact.primaryName || 'Bapak/Ibu Orang Tua/Wali Siswa';
  const sAddr = params.student?.address || 'Alamat belum tercatat';
  const counselor = params.settings.counselor_name || 'Guru BK / Konselor';

  switch (params.type) {
    case 'PANGGILAN_ORTU':
      return {
        title: 'SURAT PANGGILAN ORANG TUA / WALI SISWA',
        subject: 'Undangan Konsultasi Perkembangan Peserta Didik',
        recipientLine: `Kepada Yth.\n${sParent} (Orang Tua/Wali dari ${sName})\ndi Tempat`,
        opening:
          `Dengan hormat, dalam rangka menjalin sinergi pendampingan perkembangan belajar, sosial, dan kedisiplinan peserta didik di ${params.settings.school_name}, kami mengharapkan kehadiran Bapak/Ibu pada:`,
        details: [
          { label: 'Nama Siswa / Kelas', value: `${sName} (${sClass}) — NISN ${sNisn}` },
          { label: 'Hari / Tanggal', value: formatDateId(params.issueDate) },
          { label: 'Waktu', value: '09.00 WIB s.d. Selesai' },
          { label: 'Tempat', value: `Ruang Bimbingan dan Konseling ${params.settings.school_name}` },
          { label: 'Agenda / Keperluan', value: 'Konsultasi bersama Guru BK & Wali Kelas' },
        ],
        bodyParagraphs: [
          'Mengingat pentingnya komunikasi dan kerja sama antara pihak sekolah dan keluarga demi kebaikan ananda, kehadiran Bapak/Ibu tepat pada waktunya sangat kami harapkan.',
        ],
        closing: 'Demikian surat panggilan ini kami sampaikan. Atas perhatian dan kerja sama Bapak/Ibu, kami ucapkan terima kasih.',
        includePrincipalSignature: true,
      };
    case 'INFORMED_CONSENT':
      return {
        title: 'LEMBAR PERSETUJUAN KONSELING (INFORMED CONSENT)',
        subject: 'Persetujuan Mengikuti Layanan Konseling',
        recipientLine: `Yang bertanda tangan di bawah ini menyatakan persetujuan mengikuti layanan Bimbingan dan Konseling di ${params.settings.school_name}.`,
        opening:
          'Berdasarkan asas kerahasiaan, kesukarelaan, dan Kode Etik Profesi Bimbingan dan Konseling Indonesia, layanan konseling dilaksanakan dengan rincian sebagai berikut:',
        details: [
          { label: 'Nama Konseli / Siswa', value: `${sName} (Kelas ${sClass})` },
          { label: 'NISN', value: sNisn },
          { label: 'Orang Tua / Wali', value: sParent },
          { label: 'Konselor Pendamping', value: counselor },
          { label: 'Tanggal Persetujuan', value: formatDateId(params.issueDate) },
        ],
        bodyParagraphs: [
          '1. Konseli bersedia mengikuti proses layanan konseling secara aktif, jujur, dan terbuka demi penyelesaian masalah atau pengembangan diri.',
          '2. Guru BK/Konselor menjamin kerahasiaan seluruh informasi konseli dan tidak akan membukanya kepada pihak lain tanpa izin tertulis, kecuali terdapat ancaman keselamatan jiwa atau ketentuan hukum yang berlaku.',
          '3. Persetujuan ini berlaku selama rangkaian sesi pendampingan berlangsung dan dapat ditinjau kembali sewaktu-waktu bersama konseli/wali.',
        ],
        closing: 'Demikian lembar persetujuan ini dibuat dengan sadar dan tanpa paksaan dari pihak mana pun.',
        includeRecipientSignature: true,
        recipientSignatureLabel: 'Konseli / Orang Tua Wali',
      };
    case 'HOME_VISIT':
      return {
        title: 'SURAT TUGAS & BERITA ACARA KUNJUNGAN RUMAH (HOME VISIT)',
        subject: 'Pelaksanaan Kunjungan Rumah Peserta Didik',
        recipientLine: `Kepala ${params.settings.school_name} menugaskan tim Bimbingan dan Konseling untuk melaksanakan kunjungan rumah (Home Visit) kepada:`,
        opening:
          'Kunjungan rumah ini bertujuan mempererat silaturahmi sekolah dengan keluarga serta mengumpulkan data pendukung demi pemecahan masalah peserta didik:',
        details: [
          { label: 'Nama Petugas / Guru BK', value: counselor },
          { label: 'Nama Siswa / Kelas', value: `${sName} (${sClass})` },
          { label: 'Orang Tua / Wali', value: sParent },
          { label: 'Alamat Kunjungan', value: sAddr },
          { label: 'Tanggal Pelaksanaan', value: formatDateId(params.issueDate) },
          { label: 'Ringkasan Temuan & Kesepakatan', value: '(Diisi/dilampirkan pada berita acara kunjungan)' },
        ],
        bodyParagraphs: [
          'Tim pelaksana wajib menjaga etika, empati, serta asas kerahasiaan keluarga selama dan sesudah pelaksanaan kunjungan rumah.',
        ],
        closing: 'Demikian surat tugas dan berita acara ini dibuat untuk dipergunakan sebagaimana mestinya.',
        includePrincipalSignature: true,
        includeRecipientSignature: true,
        recipientSignatureLabel: 'Orang Tua / Wali yang Ditemui',
      };
    case 'KONFERENSI_KASUS':
      return {
        title: 'SURAT UNDANGAN KONFERENSI KASUS (RAHASIA)',
        subject: 'Undangan Rapat Terbatas Konferensi Kasus Peserta Didik',
        recipientLine: `Kepada Yth.\nWali Kelas ${sClass}, Waka Kesiswaan, dan Guru Mata Pelajaran Terkait\ndi ${params.settings.school_name}`,
        opening:
          'Dengan hormat, dalam rangka mencari solusi terpadu dan menyeluruh terhadap permasalahan peserta didik, kami mengundang Bapak/Ibu pada forum Konferensi Kasus tertutup:',
        details: [
          { label: 'Subjek Pembahasan', value: `${sName} (Kelas ${sClass})` },
          { label: 'Hari / Tanggal', value: formatDateId(params.issueDate) },
          { label: 'Waktu & Tempat', value: `10.00 WIB • Ruang BK ${params.settings.school_name}` },
          { label: 'Pemimpin Forum', value: counselor },
        ],
        bodyParagraphs: [
          'Seluruh peserta konferensi kasus diharapkan membawa catatan pengamatan akademik maupun perilaku siswa, serta wajib memegang teguh asas kerahasiaan data konseli sesuai Kode Etik BK.',
        ],
        closing: 'Atas kehadiran dan kolaborasi Bapak/Ibu demi kemaslahatan peserta didik, kami ucapkan terima kasih.',
        includePrincipalSignature: true,
      };
    case 'ALIH_TANGAN':
      return {
        title: 'SURAT PENGANTAR ALIH TANGAN KASUS (REFERRAL)',
        subject: 'Pengantar Rujukan Penanganan Lanjutan Peserta Didik',
        recipientLine: 'Kepada Yth.\nPsikolog Klinis / Dokter Puskesmas / Layanan Perlindungan Anak\ndi Tempat',
        opening:
          `Dengan hormat, bersama surat ini Unit Bimbingan dan Konseling ${params.settings.school_name} bermaksud melakukan alih tangan kasus (referral) untuk penanganan ahli lebih lanjut bagi peserta didik berikut:`,
        details: [
          { label: 'Nama Siswa / Kelas', value: `${sName} (${sClass})` },
          { label: 'NISN / TTL', value: `${sNisn} / ${ttlText || '-'}` },
          { label: 'Orang Tua / Wali', value: `${sParent} (${contact.primaryPhone || '-'})` },
          { label: 'Ringkasan Keluhan Awal', value: 'Memerlukan asesmen klinis / medis lebih mendalam di luar kewenangan konselor sekolah.' },
          { label: 'Layanan yang Sudah Dilakukan', value: 'Konseling individu awal dan komunikasi dengan orang tua/wali.' },
        ],
        bodyParagraphs: [
          'Alih tangan kasus ini telah diketahui dan disetujui oleh orang tua/wali siswa yang bersangkutan. Kami sangat berterima kasih apabila instansi tujuan berkenan memberikan umpan balik singkat untuk keperluan pendampingan lanjutan di sekolah.',
        ],
        closing: 'Atas perhatian dan kerja sama profesional Bapak/Ibu, kami sampaikan terima kasih.',
        includePrincipalSignature: true,
      };
    case 'REKOMENDASI':
      return {
        title: 'SURAT KETERANGAN / REKOMENDASI PESERTA DIDIK',
        subject: 'Rekomendasi Kelakuan Baik, Minat Bakat, dan Kesiapan Siswa',
        recipientLine: 'Yang bertanda tangan di bawah ini, Kepala Sekolah bersama Guru Bimbingan dan Konseling menerangkan bahwa:',
        opening: `Berdasarkan rekam jejak akademik, kepribadian, hasil asesmen minat karier, dan catatan perilaku di ${params.settings.school_name}, peserta didik di bawah ini:`,
        details: [
          { label: 'Nama Lengkap', value: sName },
          { label: 'NISN / Kelas', value: `${sNisn} / ${sClass}` },
          { label: 'Tempat, Tanggal Lahir', value: ttlText || '-' },
          { label: 'Peruntukan Rekomendasi', value: 'Pendaftaran Beasiswa / Seleksi SNBP / Melamar Kerja' },
        ],
        bodyParagraphs: [
          'Adalah benar peserta didik aktif dengan catatan perilaku baik, memiliki motivasi pengembangan diri yang positif, serta dinilai layak untuk mengikuti proses seleksi dimaksud.',
        ],
        closing: 'Demikian surat keterangan dan rekomendasi ini dibuat dengan sebenarnya untuk dapat dipergunakan sebagaimana mestinya.',
        includePrincipalSignature: true,
      };
  }
}

// ==================== MODUL 7: E-KINERJA 24 JP & LAPELPROG ====================

export interface Workload24JpResult {
  activeStudentsCount: number;
  standardRatioStudents: number;
  equivalentJp: number;
  fulfillmentPercent: number;
  status: 'Memenuhi' | 'Kurang' | 'Melebihi';
  statusNote: string;
}

export function calculateWorkload24Jp(activeStudentsCount: number): Workload24JpResult {
  const safeCount = Math.max(0, Math.round(activeStudentsCount));
  const equivalentJp = Math.round(((safeCount / 150) * 24) * 10) / 10;
  const fulfillmentPercent = Math.min(150, Math.round((safeCount / 150) * 100));

  let status: Workload24JpResult['status'] = 'Kurang';
  let statusNote = `Masih kurang ${Math.max(0, 150 - safeCount)} siswa dari rasio ideal 150 siswa (24 JP); dapat dilengkapi tugas tambahan ekuivalen.`;
  if (safeCount >= 150 && safeCount <= 180) {
    status = 'Memenuhi';
    statusNote = 'Memenuhi standar ekuivalensi beban kerja 24 JP (rasio 1:150 siswa binaan).';
  } else if (safeCount > 180) {
    status = 'Melebihi';
    statusNote = `Beban binaan melampaui rasio ideal 150 siswa (+${safeCount - 150} siswa); disarankan pembagian ke Guru BK pendamping.`;
  }

  return {
    activeStudentsCount: safeCount,
    standardRatioStudents: 150,
    equivalentJp,
    fulfillmentPercent,
    status,
    statusNote,
  };
}

export interface LapelprogCategoryStat {
  serviceName: string;
  count: number;
  sourceModule: string;
}

export interface LapelprogReport {
  periodLabel: string;
  totalActivities: number;
  categories: LapelprogCategoryStat[];
  rplCount: number;
  counselingCount: number;
  homeVisitCount: number;
  behaviorCount: number;
  guestBookCount: number;
}

function isDateInAcademicSemester(dateStr: string, academicYear: string, semester: 'Ganjil' | 'Genap'): boolean {
  const parts = academicYear.split('/').map((p) => Number(p.trim()));
  if (parts.length !== 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return true;
  const [startYear, endYear] = parts;
  const ym = dateStr.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(ym)) return true;
  const [y, m] = ym.split('-').map(Number);
  if (semester === 'Ganjil') return y === startYear && m >= 7 && m <= 12;
  return y === endYear && m >= 1 && m <= 6;
}

export function aggregateLapelprog(input: {
  mode: 'Bulanan' | 'Semesteran';
  monthKey: string; // YYYY-MM
  academicYear: string;
  semester: 'Ganjil' | 'Genap';
  rplDocuments: RplDocument[];
  counselingRecords: CounselingRecord[];
  homeVisits: HomeVisit[];
  behaviorLogs: BehaviorLog[];
  guestBook: GuestBookEntry[];
}): LapelprogReport {
  const matchDate = (dateStr: string) =>
    input.mode === 'Bulanan'
      ? dateStr.startsWith(input.monthKey)
      : isDateInAcademicSemester(dateStr, input.academicYear, input.semester);

  const filteredRpl = input.rplDocuments.filter((doc) => {
    const realizedOrCreated = (doc.tanggal_realisasi ?? '').trim() || doc.created_at;
    if (input.mode === 'Bulanan') {
      return realizedOrCreated.startsWith(input.monthKey);
    }
    return doc.academic_year === input.academicYear && doc.semester === input.semester;
  });
  const filteredCounseling = input.counselingRecords.filter((c) => matchDate(c.session_date));
  const filteredVisits = input.homeVisits.filter((h) => matchDate(h.visit_date));
  const filteredBehavior = input.behaviorLogs.filter((b) => matchDate(b.log_date));
  const filteredGuests = input.guestBook.filter((g) => matchDate(g.visit_date));

  const klasikalRpl = filteredRpl.filter((r) => {
    const comp = (r.komponen_pop ?? '').trim() || r.service_component;
    return (
      comp === 'Layanan Dasar' ||
      comp === 'Perencanaan Individual' ||
      comp === 'Peminatan & Perencanaan Individual'
    );
  }).length;
  const responsifDukunganRpl = filteredRpl.length - klasikalRpl;

  const countCounseling = (type: CounselingRecord['service_type']) =>
    filteredCounseling.filter((c) => c.service_type === type).length;

  const categories: LapelprogCategoryStat[] = [
    { serviceName: 'Bimbingan Klasikal / Perencanaan Individual', count: klasikalRpl, sourceModule: 'RPL Modul 4' },
    { serviceName: 'Layanan Responsif / Dukungan Sistem (RPL)', count: responsifDukunganRpl, sourceModule: 'RPL Modul 4' },
    { serviceName: 'Konseling Individu', count: countCounseling('Individu'), sourceModule: 'Layanan Modul 5' },
    { serviceName: 'Konseling Kelompok', count: countCounseling('Kelompok'), sourceModule: 'Layanan Modul 5' },
    { serviceName: 'Konsultasi (Sesi & Buku Tamu)', count: countCounseling('Konsultasi') + filteredGuests.length, sourceModule: 'Layanan & Buku Tamu' },
    { serviceName: 'Mediasi', count: countCounseling('Mediasi'), sourceModule: 'Layanan Modul 5' },
    { serviceName: 'Advokasi', count: countCounseling('Advokasi'), sourceModule: 'Layanan Modul 5' },
    { serviceName: 'Kunjungan Rumah (Home Visit)', count: filteredVisits.length, sourceModule: 'Home Visit Modul 5' },
    { serviceName: 'Pembinaan Perilaku & Apresiasi', count: filteredBehavior.length, sourceModule: 'Kendali Perilaku' },
  ];

  const totalActivities = categories.reduce((sum, c) => sum + c.count, 0);
  const periodLabel =
    input.mode === 'Bulanan'
      ? `Bulan ${input.monthKey}`
      : `Semester ${input.semester} Tahun Ajaran ${input.academicYear}`;

  return {
    periodLabel,
    totalActivities,
    categories,
    rplCount: filteredRpl.length,
    counselingCount: filteredCounseling.length,
    homeVisitCount: filteredVisits.length,
    behaviorCount: filteredBehavior.length,
    guestBookCount: filteredGuests.length,
  };
}

export const SERVICE_REPORT_COMPONENTS = [
  'Layanan Dasar',
  'Layanan Responsif',
  'Perencanaan Individual',
  'Dukungan Sistem',
] as const;

export function normalizeDomain(raw: string): ServiceDomain {
  const lower = raw.trim().toLowerCase();
  if (lower.includes('sosial')) return 'Sosial';
  if (lower.includes('belajar')) return 'Belajar';
  if (lower.includes('karir') || lower.includes('karier')) return 'Karier';
  return 'Pribadi';
}

export function normalizeComponent4(raw: string): (typeof SERVICE_REPORT_COMPONENTS)[number] {
  const lower = raw.trim().toLowerCase();
  if (lower.includes('perencanaan') || lower.includes('peminatan')) return 'Perencanaan Individual';
  if (lower.includes('responsif')) return 'Layanan Responsif';
  if (lower.includes('dukungan')) return 'Dukungan Sistem';
  return 'Layanan Dasar';
}

export function inferDomainFromText(raw: string): ServiceDomain {
  const lower = raw.toLowerCase();
  if (/(karier|karir|kuliah|kerja|jurusan)/.test(lower)) return 'Karier';
  if (/(belajar|nilai|tugas|ujian|akademik)/.test(lower)) return 'Belajar';
  if (/(sosial|teman|bully|konflik|keluarga)/.test(lower)) return 'Sosial';
  return 'Pribadi';
}

function matchesActivityPeriod(
  dateStr: string,
  mode: 'Bulanan' | 'Semester Ganjil' | 'Semester Genap' | 'Tahun Pelajaran',
  monthKey: string,
  academicYear: string,
): boolean {
  const trimmed = dateStr.trim();
  if (mode === 'Bulanan') return Boolean(monthKey.trim()) && trimmed.startsWith(monthKey.trim());
  const parts = academicYear.split('/').map((p) => Number(p.trim()));
  if (parts.length !== 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1]) || trimmed.length < 7) {
    return true;
  }
  const [startY, endY] = parts;
  const y = Number(trimmed.slice(0, 4));
  const m = Number(trimmed.slice(5, 7));
  if (mode === 'Semester Ganjil') return y === startY && m >= 7 && m <= 12;
  if (mode === 'Semester Genap') return y === endY && m >= 1 && m <= 6;
  return (y === startY && m >= 7 && m <= 12) || (y === endY && m >= 1 && m <= 6);
}

export function aggregateServiceActivityReport(input: {
  mode: 'Bulanan' | 'Semester Ganjil' | 'Semester Genap' | 'Tahun Pelajaran';
  monthKey: string;
  academicYear: string;
  journals: BkJournalEntry[];
  rplDocuments: RplDocument[];
  counselingRecords: CounselingRecord[];
  students: Student[];
}): ServiceActivityReport {
  type Acc = { target: number; realisasi: number; l: number; p: number; total: number };
  const byDom = new Map<string, Acc>(AKPD_SERVICE_DOMAINS.map((d) => [d, { target: 0, realisasi: 0, l: 0, p: 0, total: 0 }]));
  const byComp = new Map<string, Acc>(SERVICE_REPORT_COMPONENTS.map((c) => [c, { target: 0, realisasi: 0, l: 0, p: 0, total: 0 }]));

  const seenRpl = new Set<number>();
  const seenCounseling = new Set<number>();
  const activeStudents = input.students.filter((s) => isStudentActive(s));
  const studentById = new Map(input.students.map((s) => [s.id, s]));

  const countClassGender = (targetClass: string): [number, number] => {
    const clean = targetClass.trim().toLowerCase();
    const list =
      !clean || clean === 'semua kelas'
        ? activeStudents
        : activeStudents.filter((s) => s.class_name.trim().toLowerCase() === clean);
    return [list.filter((s) => s.gender === 'L').length, list.filter((s) => s.gender === 'P').length];
  };

  for (const j of input.journals) {
    if (!matchesActivityPeriod(j.tanggal, input.mode, input.monthKey, input.academicYear)) continue;
    const dom = normalizeDomain(j.bidang_layanan);
    const comp = normalizeComponent4(j.komponen_layanan);
    if (j.source_id && j.source_type === 'rpl') seenRpl.add(j.source_id);
    if (j.source_id && j.source_type === 'counseling') seenCounseling.add(j.source_id);
    const l = Math.max(0, j.jumlah_laki || 0);
    const p = Math.max(0, j.jumlah_perempuan || 0);
    const tot = Math.max(l + p, j.jumlah_peserta || 0);
    for (const [map, key] of [[byDom, dom], [byComp, comp]] as const) {
      const a = map.get(key)!;
      a.realisasi += 1;
      a.l += l;
      a.p += p;
      a.total += tot;
    }
  }

  for (const rpl of input.rplDocuments) {
    const effDate =
      (rpl.tanggal_realisasi ?? '').trim() ||
      (rpl.tanggal_pelaksanaan ?? '').trim() ||
      (rpl.tanggal_rencana ?? '').trim() ||
      rpl.created_at;
    const inPeriod =
      input.mode === 'Bulanan'
        ? matchesActivityPeriod(effDate, 'Bulanan', input.monthKey, input.academicYear)
        : input.mode === 'Semester Ganjil'
          ? rpl.academic_year === input.academicYear && rpl.semester === 'Ganjil'
          : input.mode === 'Semester Genap'
            ? rpl.academic_year === input.academicYear && rpl.semester === 'Genap'
            : rpl.academic_year === input.academicYear;
    if (!inPeriod) continue;
    const dom = normalizeDomain(rpl.service_domain);
    const comp = normalizeComponent4((rpl.komponen_pop ?? '').trim() || rpl.service_component);
    byDom.get(dom)!.target += 1;
    byComp.get(comp)!.target += 1;
    const isDone = rpl.status === 'terlaksana' || rpl.status_pelaksanaan === 'Terlaksana';
    if (isDone && !seenRpl.has(rpl.id)) {
      const [l, p] = countClassGender(rpl.target_class);
      for (const [map, key] of [[byDom, dom], [byComp, comp]] as const) {
        const a = map.get(key)!;
        a.realisasi += 1;
        a.l += l;
        a.p += p;
        a.total += l + p;
      }
    }
  }

  for (const c of input.counselingRecords) {
    if (seenCounseling.has(c.id)) continue;
    if (!matchesActivityPeriod(c.session_date, input.mode, input.monthKey, input.academicYear)) continue;
    const dom = inferDomainFromText(`${c.symptoms} ${c.diagnosis} ${c.summary}`);
    const st = studentById.get(c.student_id);
    const isP = st?.gender === 'P';
    for (const [map, key] of [[byDom, dom], [byComp, 'Layanan Responsif']] as const) {
      const a = map.get(key)!;
      a.realisasi += 1;
      a.l += isP ? 0 : 1;
      a.p += isP ? 1 : 0;
      a.total += 1;
    }
  }

  const toBuckets = (keys: readonly string[], map: Map<string, Acc>): ServiceActivityBucket[] =>
    keys.map((k) => {
      const a = map.get(k)!;
      const pct =
        a.target > 0
          ? Math.round((a.realisasi / a.target) * 1000) / 10
          : a.realisasi > 0
            ? 100
            : 0;
      return {
        key: k,
        label: k,
        target: a.target,
        realisasi: a.realisasi,
        siswaLaki: a.l,
        siswaPerempuan: a.p,
        siswaTotal: a.total,
        persentase: pct,
      };
    });

  const byBidang = toBuckets(AKPD_SERVICE_DOMAINS, byDom);
  const byKomponen = toBuckets(SERVICE_REPORT_COMPONENTS, byComp);
  const totalTarget = byBidang.reduce((s, b) => s + b.target, 0);
  const totalRealisasi = byBidang.reduce((s, b) => s + b.realisasi, 0);
  const totalSiswaLaki = byBidang.reduce((s, b) => s + b.siswaLaki, 0);
  const totalSiswaPerempuan = byBidang.reduce((s, b) => s + b.siswaPerempuan, 0);
  const totalSiswa = byBidang.reduce((s, b) => s + b.siswaTotal, 0);
  const overallPersentase =
    totalTarget > 0
      ? Math.round((totalRealisasi / totalTarget) * 1000) / 10
      : totalRealisasi > 0
        ? 100
        : 0;

  const periodLabel =
    input.mode === 'Bulanan'
      ? `Bulan ${input.monthKey}`
      : input.mode === 'Tahun Pelajaran'
        ? `Tahun Pelajaran ${input.academicYear}`
        : `${input.mode} TA ${input.academicYear}`;

  return {
    mode: input.mode,
    periodLabel,
    totalTarget,
    totalRealisasi,
    totalSiswaLaki,
    totalSiswaPerempuan,
    totalSiswa,
    overallPersentase,
    byBidang,
    byKomponen,
  };
}

export function computeBkEvaluationMetrics(input: {
  sintaksJson: string;
  waktu: number;
  media: number;
  antusiasme: number;
  understanding: number;
  comfortable: number;
  action: number;
}): {
  waktu: number;
  media: number;
  antusiasme: number;
  prosesPersentase: number;
  understanding: number;
  comfortable: number;
  action: number;
  hasilKetuntasanPct: number;
  hasilKategori: BkEvaluationCategory;
} {
  let syntaxPct = 100;
  try {
    const parsed = JSON.parse(input.sintaksJson || '{}') as Record<string, unknown>;
    const vals = Object.values(parsed);
    if (vals.length > 0) {
      const done = vals.filter((v) => v === true || (typeof v === 'number' && v > 0)).length;
      syntaxPct = (done / vals.length) * 100;
    }
  } catch {
    syntaxPct = 100;
  }
  const clampScore = (n: number) => Math.max(1, Math.min(4, Math.round(n || 1)));
  const clampPct = (n: number) => Math.max(0, Math.min(100, Number(n) || 0));

  const waktu = clampScore(input.waktu);
  const media = clampScore(input.media);
  const antusiasme = clampScore(input.antusiasme);
  const rubricPct = ((waktu + media + antusiasme) / 12) * 100;
  const prosesPersentase = Math.round((syntaxPct * 0.5 + rubricPct * 0.5) * 10) / 10;

  const understanding = clampPct(input.understanding);
  const comfortable = clampPct(input.comfortable);
  const action = clampPct(input.action);
  const hasilKetuntasanPct = Math.round(((understanding + comfortable + action) / 3) * 10) / 10;
  const hasilKategori: BkEvaluationCategory =
    hasilKetuntasanPct >= 85
      ? 'Sangat Baik'
      : hasilKetuntasanPct >= 70
        ? 'Baik'
        : hasilKetuntasanPct >= 55
          ? 'Cukup'
          : 'Perlu Perbaikan';

  return {
    waktu,
    media,
    antusiasme,
    prosesPersentase,
    understanding,
    comfortable,
    action,
    hasilKetuntasanPct,
    hasilKategori,
  };
}

export function getCurrentAcademicStartYear(refDate: Date = new Date()): number {
  const year = refDate.getFullYear();
  return refDate.getMonth() >= 6 ? year : year - 1;
}

export function inferCohortYear(
  gradeLevel: string,
  className = '',
  academicStartYear: number = getCurrentAcademicStartYear(),
): string {
  const token = `${gradeLevel} ${className}`.toUpperCase();
  let offset = 0;
  if (/(?:^|[\s-])(XII|IX|12|9)(?:$|[\s-])/.test(token)) {
    offset = 2;
  } else if (/(?:^|[\s-])(XI|VIII|11|8)(?:$|[\s-])/.test(token)) {
    offset = 1;
  } else if (/(?:^|[\s-])(X|VII|10|7)(?:$|[\s-])/.test(token)) {
    offset = 0;
  }
  return String(academicStartYear - offset);
}

export function formatStudentReportWhatsApp(
  detail: Student360Detail,
  school: SchoolSettings,
  akpdQuestions: AkpdQuestionRow[] = [],
): string {
  const st = detail.student;
  if (!st) return '';

  const contact = resolvePrimaryParentContact(st);
  const qMap = new Map(akpdQuestions.map((q) => [q.id, q]));
  const lines: string[] = [
    `Assalamu'alaikum / Salam hormat Bapak/Ibu *${contact.primaryName || 'Orang Tua/Wali Murid'}*,`,
    `Berikut kami sampaikan ringkasan perkembangan peserta didik dari Layanan Bimbingan & Konseling *${school.school_name}*:`,
    '',
    `*IDENTITAS SISWA*`,
    `• Nama: ${st.full_name}`,
    `• Kelas / Angkatan: ${st.class_name}${st.cohort_year ? ` (Angkatan ${st.cohort_year})` : ''}`,
    `• NISN: ${st.nisn || '-'}`,
    `• Status: ${st.status}`,
  ];

  const latestAkpd = detail.akpdResponses[0];
  if (latestAkpd) {
    let checkedIds: string[] = [];
    try {
      const parsed = JSON.parse(latestAkpd.answers_json);
      if (Array.isArray(parsed)) checkedIds = parsed.map(String);
    } catch {
      checkedIds = [];
    }
    const sampleTopics = checkedIds
      .map((id) => qMap.get(id)?.statement)
      .filter((s): s is string => Boolean(s))
      .slice(0, 3);
    lines.push(
      '',
      `*HASIL ASESMEN KEBUTUHAN (AKPD - ${latestAkpd.academic_year})*`,
      `• Skor Bidang: Pribadi (${latestAkpd.score_pribadi}), Sosial (${latestAkpd.score_sosial}), Belajar (${latestAkpd.score_belajar}), Karier (${latestAkpd.score_karier})`,
    );
    if (sampleTopics.length > 0) {
      lines.push(`• Sorotan kebutuhan: ${sampleTopics.join('; ')}`);
    }
  }

  if (detail.otherAssessments.length > 0) {
    lines.push('', `*ASESMEN MINAT / BELAJAR*`);
    for (const item of detail.otherAssessments.slice(0, 4)) {
      lines.push(`• ${item.assessment_type}: ${item.result_summary}`);
    }
  }

  if (detail.counselingRecords.length > 0 || detail.homeVisits.length > 0) {
    lines.push('', `*RIWAYAT KONSELING & PENDAMPINGAN*`);
    lines.push(
      `• Total sesi konseling: ${detail.counselingRecords.length} | Home visit: ${detail.homeVisits.length}`,
    );
    const latestC = detail.counselingRecords[0];
    if (latestC) {
      lines.push(
        `• Konseling terakhir (${latestC.session_date} - ${latestC.service_type}): ${latestC.summary || latestC.symptoms || '-'}`,
      );
      if (latestC.follow_up_plan) lines.push(`• Tindak lanjut: ${latestC.follow_up_plan}`);
    }
  }

  if (detail.generatedLetters.length > 0) {
    lines.push('', `*RIWAYAT PEMANGGILAN / SURAT BK*`);
    for (const lt of detail.generatedLetters.slice(0, 3)) {
      lines.push(`• ${lt.issue_date} (${lt.letter_type.replace(/_/g, ' ')}) — No. ${lt.letter_number}`);
    }
  }

  if (detail.behaviorLogs.length > 0) {
    lines.push('', `*CATATAN PERILAKU & PRESTASI*`);
    for (const log of detail.behaviorLogs.slice(0, 3)) {
      lines.push(`• [${log.category}] ${log.log_date}: ${log.description} (${log.points > 0 ? `+${log.points}` : log.points} poin)`);
    }
  }

  lines.push(
    '',
    `Apabila Bapak/Ibu memerlukan koordinasi lanjutan, silakan membalas pesan ini atau menghubungi Guru BK (*${school.counselor_name || 'Tim BK'}*). Terima kasih atas kerja sama Bapak/Ibu.`,
  );
  return lines.join('\n');
}

export function normalizeStudentNameToken(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function normalizeClassToken(className: string): string {
  return className.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function buildDuplicateNameClassSet(
  items: Array<Pick<Student, 'full_name' | 'class_name'>>,
): Set<string> {
  const counts = new Map<string, number>();
  for (const s of items) {
    const k = `${normalizeStudentNameToken(s.full_name)}|${normalizeClassToken(s.class_name)}`;
    if (k !== '|') counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const dupes = new Set<string>();
  for (const [k, cnt] of counts.entries()) {
    if (cnt >= 2) dupes.add(k);
  }
  return dupes;
}

export function getStudentIdentityBadge(
  student: Pick<Student, 'id' | 'nisn' | 'nis'>,
  forceIdFallback = false,
): string {
  const nisn = (student.nisn ?? '').trim();
  if (nisn) return `NISN ${nisn}`;
  const nis = (student.nis ?? '').trim();
  if (nis) return `NIS ${nis}`;
  return forceIdFallback ? `ID #${student.id}` : '';
}

export function formatStudentOptionLabel(
  student: Pick<Student, 'id' | 'nisn' | 'nis' | 'full_name' | 'class_name'>,
  duplicateNameClassSet?: Set<string>,
  options?: { includeClass?: boolean },
): string {
  const includeClass = options?.includeClass ?? true;
  const key = `${normalizeStudentNameToken(student.full_name)}|${normalizeClassToken(student.class_name)}`;
  const isDuplicate = duplicateNameClassSet ? duplicateNameClassSet.has(key) : false;
  const idTag = getStudentIdentityBadge(student, isDuplicate);
  if (includeClass) {
    return idTag
      ? `${student.full_name} (${student.class_name} • ${idTag})`
      : `${student.full_name} (${student.class_name})`;
  }
  return idTag ? `${student.full_name} (${idTag})` : student.full_name;
}

export interface StudentIdentityLookupInput {
  nisn?: string;
  nis?: string;
  fullName?: string;
  className?: string;
}

export type StudentMatchResolution =
  | { kind: 'matched'; student: Student; matchedBy: 'nisn' | 'nis' | 'name_class' | 'name_only' }
  | { kind: 'ambiguous'; candidates: Student[]; reason: string }
  | { kind: 'unmatched' };

export function resolveStudentMatch(
  input: StudentIdentityLookupInput,
  students: Student[],
  options?: { allowNameOnlyFallback?: boolean; allowBackfillBlankIds?: boolean },
): StudentMatchResolution {
  const cleanNisn = (input.nisn ?? '').trim();
  const cleanNis = (input.nis ?? '').trim();
  const normName = normalizeStudentNameToken(input.fullName ?? '');
  const normClass = normalizeClassToken(input.className ?? '');

  // Prioritas 1: NISN persis
  if (cleanNisn) {
    const byNisn = students.filter((s) => s.nisn.trim() === cleanNisn);
    if (byNisn.length === 1) {
      return { kind: 'matched', student: byNisn[0], matchedBy: 'nisn' };
    }
    if (byNisn.length > 1) {
      return { kind: 'ambiguous', candidates: byNisn, reason: `Ditemukan beberapa siswa dengan NISN ${cleanNisn}` };
    }
  }

  // Prioritas 2: NIS/NIPD persis (tanpa konflik NISN berbeda)
  if (cleanNis) {
    const byNis = students.filter((s) => {
      const sNis = (s.nis ?? '').trim();
      if (!sNis || sNis !== cleanNis) return false;
      const sNisn = s.nisn.trim();
      return !cleanNisn || !sNisn || sNisn === cleanNisn;
    });
    if (byNis.length === 1) {
      return { kind: 'matched', student: byNis[0], matchedBy: 'nis' };
    }
    if (byNis.length > 1) {
      return { kind: 'ambiguous', candidates: byNis, reason: `Ditemukan beberapa siswa dengan NIS ${cleanNis}` };
    }
  }

  const hasExplicitId = Boolean(cleanNisn || cleanNis);
  if (hasExplicitId && !options?.allowBackfillBlankIds) {
    return { kind: 'unmatched' };
  }

  // Prioritas 3: cadangan nama + kelas
  if (normName && normClass) {
    const exactNameClass = students.filter(
      (s) =>
        normalizeStudentNameToken(s.full_name) === normName &&
        normalizeClassToken(s.class_name) === normClass,
    );
    const compatible = exactNameClass.filter((s) => {
      const sNisn = s.nisn.trim();
      const sNis = (s.nis ?? '').trim();
      if (cleanNisn && sNisn && sNisn !== cleanNisn) return false;
      if (cleanNis && sNis && sNis !== cleanNis) return false;
      return true;
    });

    if (compatible.length === 1) {
      if (!hasExplicitId && exactNameClass.length > 1) {
        return {
          kind: 'ambiguous',
          candidates: exactNameClass,
          reason: `Nama kembar "${input.fullName}" di kelas ${input.className} tanpa NISN/NIS`,
        };
      }
      if (hasExplicitId && (compatible[0].nisn.trim() || (compatible[0].nis ?? '').trim())) {
        return { kind: 'unmatched' };
      }
      return { kind: 'matched', student: compatible[0], matchedBy: 'name_class' };
    }
    if (compatible.length > 1) {
      return {
        kind: 'ambiguous',
        candidates: compatible,
        reason: `Terdapat ${compatible.length} siswa bernama "${input.fullName}" di kelas ${input.className} tanpa pembeda NISN/NIS`,
      };
    }
    return { kind: 'unmatched' };
  }

  if (options?.allowNameOnlyFallback && normName && !normClass && !hasExplicitId) {
    const byName = students.filter((s) => normalizeStudentNameToken(s.full_name) === normName);
    if (byName.length === 1) {
      return { kind: 'matched', student: byName[0], matchedBy: 'name_only' };
    }
    if (byName.length > 1) {
      return {
        kind: 'ambiguous',
        candidates: byName,
        reason: `Terdapat ${byName.length} siswa bernama "${input.fullName}" tanpa kelas atau NISN/NIS`,
      };
    }
  }

  return { kind: 'unmatched' };
}

// ---------- FASE 4: AKPD Dual Metrics, POP BK Allocation & 5-Diagram Analytics ----------

export function formatIdPercent(value: number): string {
  const safe = Number.isFinite(value) ? Math.max(0, Math.round(value * 10) / 10) : 0;
  return `${String(safe).replace('.', ',')}%`;
}

export function formatAkpdAffectedLabel(count: number, totalStudents: number, pct?: number): string {
  const resolvedPct =
    pct !== undefined
      ? pct
      : totalStudents > 0
        ? Math.round((count / totalStudents) * 1000) / 10
        : 0;
  return `${count} / ${totalStudents} siswa (${formatIdPercent(resolvedPct)})`;
}

export function formatAkpdPopWeightLabel(
  checkedCount: number,
  totalYesCount: number,
  opts?: { relativeWeight?: number; suggestedRpl?: number; targetRplCount?: number },
): string {
  const weight =
    opts?.relativeWeight !== undefined
      ? opts.relativeWeight
      : totalYesCount > 0
        ? Math.round((checkedCount / totalYesCount) * 1000) / 10
        : 0;
  const base = `${checkedCount} / ${totalYesCount} pilihan (${formatIdPercent(weight)})`;
  if (opts?.suggestedRpl !== undefined && opts?.targetRplCount !== undefined) {
    return `${base} • Saran alokasi: ${opts.suggestedRpl} dari ${opts.targetRplCount} RPL`;
  }
  return base;
}

export interface AkpdPopDomainAllocation {
  domain: ServiceDomain;
  totalChecked: number;
  maxPossible: number;
  relativeWeight: number;
  intensityPercent: number;
  affectedStudentsCount: number;
  affectedStudentsPercent: number;
  avgItemsPerStudent: number;
  suggestedRpl: number;
}

export function computePopBkRplAllocations(
  stats: Array<{ domain: ServiceDomain; totalChecked: number }>,
  targetRplCount: number,
): Record<ServiceDomain, number> {
  const safeTarget = Math.max(0, Math.min(200, Math.round(targetRplCount || 0)));
  const out: Record<ServiceDomain, number> = { Pribadi: 0, Sosial: 0, Belajar: 0, Karier: 0 };
  const totalYes = stats.reduce((s, d) => s + Math.max(0, d.totalChecked), 0);
  if (safeTarget === 0 || totalYes === 0) return out;

  const exacts = AKPD_SERVICE_DOMAINS.map((domain) => {
    const val = Math.max(0, stats.find((d) => d.domain === domain)?.totalChecked ?? 0);
    const exact = (val / totalYes) * safeTarget;
    const floorVal = Math.floor(exact);
    return { domain, floorVal, rem: exact - floorVal, raw: val };
  });

  let remaining = safeTarget - exacts.reduce((s, x) => s + x.floorVal, 0);
  for (const x of exacts) out[x.domain] = x.floorVal;
  exacts
    .slice()
    .sort((a, b) => b.rem - a.rem || b.raw - a.raw)
    .forEach((x) => {
      if (remaining > 0) {
        out[x.domain] += 1;
        remaining -= 1;
      }
    });
  return out;
}

export interface AkpdClassDomainMetric {
  totalChecked: number;
  affectedCount: number;
  affectedPercent: number;
  avgItems: number;
  relativeWeight: number;
}

export interface AkpdClassProfileRow {
  className: string;
  respondentCount: number;
  totalYesCount: number;
  domains: Record<ServiceDomain, AkpdClassDomainMetric>;
  Pribadi_avg: number;
  Sosial_avg: number;
  Belajar_avg: number;
  Karier_avg: number;
  Pribadi_pct: number;
  Sosial_pct: number;
  Belajar_pct: number;
  Karier_pct: number;
}

export interface AkpdTopicHeatmapRow {
  topic: AkpdTopicRank;
  cells: Record<string, { count: number; total: number; percent: number }>;
}

export type AkpdStudentPriorityLevel = 'Tinggi' | 'Sedang' | 'Rendah';

export interface AkpdStudentRankingRow {
  student: Student;
  checkedCount: number;
  totalQuestions: number;
  percentage: number;
  criticalCount: number;
  criticalLabels: string[];
  domainCounts: Record<ServiceDomain, number>;
  topDomains: ServiceDomain[];
  priorityLevel: AkpdStudentPriorityLevel;
}

export interface AkpdDashboardAnalysis {
  base: AkpdClassAnalysis;
  respondentCount: number;
  totalYesCount: number;
  questionCount: number;
  targetRplCount: number;
  domainBreakdown: AkpdPopDomainAllocation[];
  top10Topics: AkpdTopicRank[];
  classProfiles: AkpdClassProfileRow[];
  heatmapTopTopics: AkpdTopicHeatmapRow[];
  studentRankings: AkpdStudentRankingRow[];
}

export function analyzeAkpdDashboard(input: {
  questions: AkpdQuestionRow[];
  responses: AkpdResponse[];
  students: Student[];
  targetRplCount?: number;
}): AkpdDashboardAnalysis {
  const { questions, responses, students } = input;
  const targetRplCount = Math.max(1, Math.min(200, Math.round(input.targetRplCount ?? 24)));
  const base = analyzeAkpdClass(questions, responses);
  const questionById = new Map(questions.map((q) => [q.id, q]));
  const studentById = new Map(students.map((s) => [s.id, s]));

  // Parse each response once for domain-affected counts, class aggregation, and student rankings
  const domainAffectedTotal: Record<ServiceDomain, number> = {
    Pribadi: 0,
    Sosial: 0,
    Belajar: 0,
    Karier: 0,
  };
  const parsedByResp = responses.map((resp) => {
    let checkedSet = new Set<string>();
    try {
      const arr = JSON.parse(resp.answers_json);
      if (Array.isArray(arr)) {
        checkedSet = new Set(arr.map(String).filter((id) => questionById.has(id)));
      }
    } catch {
      checkedSet = new Set<string>();
    }
    const domainCounts: Record<ServiceDomain, number> = {
      Pribadi: 0,
      Sosial: 0,
      Belajar: 0,
      Karier: 0,
    };
    const criticalLabels: string[] = [];
    for (const qid of checkedSet) {
      const q = questionById.get(qid);
      if (!q) continue;
      domainCounts[q.domain] += 1;
      if (q.is_critical === 1) {
        criticalLabels.push(`#${q.item_number} ${q.default_rpl_topic}`);
      }
    }
    for (const d of AKPD_SERVICE_DOMAINS) {
      if (domainCounts[d] > 0) domainAffectedTotal[d] += 1;
    }
    return {
      resp,
      student: studentById.get(resp.student_id),
      checkedSet,
      domainCounts,
      criticalLabels,
    };
  });

  const allocations = computePopBkRplAllocations(base.domainStats, targetRplCount);
  const respondentCount = base.respondentCount;
  const domainBreakdown: AkpdPopDomainAllocation[] = base.domainStats.map((d) => {
    const affectedStudentsCount = domainAffectedTotal[d.domain];
    return {
      domain: d.domain,
      totalChecked: d.totalChecked,
      maxPossible: d.maxPossible,
      relativeWeight: d.relativeWeight,
      intensityPercent: d.percentage,
      affectedStudentsCount,
      affectedStudentsPercent:
        respondentCount > 0 ? Math.round((affectedStudentsCount / respondentCount) * 1000) / 10 : 0,
      avgItemsPerStudent:
        respondentCount > 0 ? Math.round((d.totalChecked / respondentCount) * 10) / 10 : 0,
      suggestedRpl: allocations[d.domain],
    };
  });

  // Per-class profiles (Diagram 3 & Diagram 4)
  const byClass = new Map<string, typeof parsedByResp>();
  for (const row of parsedByResp) {
    const cls = row.student?.class_name?.trim() || 'Tanpa Kelas';
    const arr = byClass.get(cls) ?? [];
    arr.push(row);
    byClass.set(cls, arr);
  }
  const sortedClassNames = Array.from(byClass.keys()).sort((a, b) =>
    a.localeCompare(b, 'id', { numeric: true }),
  );
  const classProfiles: AkpdClassProfileRow[] = sortedClassNames.map((className) => {
    const rows = byClass.get(className) ?? [];
    const clsN = rows.length;
    const clsTotalYes = rows.reduce((s, r) => s + r.checkedSet.size, 0);
    const domains = {} as Record<ServiceDomain, AkpdClassDomainMetric>;
    for (const d of AKPD_SERVICE_DOMAINS) {
      const totalChecked = rows.reduce((s, r) => s + r.domainCounts[d], 0);
      const affectedCount = rows.filter((r) => r.domainCounts[d] > 0).length;
      domains[d] = {
        totalChecked,
        affectedCount,
        affectedPercent: clsN > 0 ? Math.round((affectedCount / clsN) * 1000) / 10 : 0,
        avgItems: clsN > 0 ? Math.round((totalChecked / clsN) * 10) / 10 : 0,
        relativeWeight: clsTotalYes > 0 ? Math.round((totalChecked / clsTotalYes) * 1000) / 10 : 0,
      };
    }
    return {
      className,
      respondentCount: clsN,
      totalYesCount: clsTotalYes,
      domains,
      Pribadi_avg: domains.Pribadi.avgItems,
      Sosial_avg: domains.Sosial.avgItems,
      Belajar_avg: domains.Belajar.avgItems,
      Karier_avg: domains.Karier.avgItems,
      Pribadi_pct: domains.Pribadi.affectedPercent,
      Sosial_pct: domains.Sosial.affectedPercent,
      Belajar_pct: domains.Belajar.affectedPercent,
      Karier_pct: domains.Karier.affectedPercent,
    };
  });

  // Diagram 4 alt matrix: Top 8 Topics x Classes
  const top8 = base.rankedTopics.slice(0, 8);
  const heatmapTopTopics: AkpdTopicHeatmapRow[] = top8.map((topic) => {
    const cells: Record<string, { count: number; total: number; percent: number }> = {};
    for (const clsName of sortedClassNames) {
      const rows = byClass.get(clsName) ?? [];
      const total = rows.length;
      const count = rows.filter((r) => r.checkedSet.has(topic.questionId)).length;
      cells[clsName] = {
        count,
        total,
        percent: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
      };
    }
    return { topic, cells };
  });

  // Diagram 5: Student ranking
  const qCount = questions.length;
  const studentRankings: AkpdStudentRankingRow[] = parsedByResp
    .filter((r): r is typeof r & { student: Student } => Boolean(r.student))
    .map((r) => {
      const checkedCount = r.checkedSet.size;
      const percentage = qCount > 0 ? Math.round((checkedCount / qCount) * 1000) / 10 : 0;
      const criticalCount = r.criticalLabels.length;
      const maxD = Math.max(0, ...AKPD_SERVICE_DOMAINS.map((d) => r.domainCounts[d]));
      const topDomains = maxD > 0 ? AKPD_SERVICE_DOMAINS.filter((d) => r.domainCounts[d] === maxD) : [];
      const priorityLevel: AkpdStudentPriorityLevel =
        criticalCount > 0 || percentage >= 36
          ? 'Tinggi'
          : percentage >= 20
            ? 'Sedang'
            : 'Rendah';
      return {
        student: r.student,
        checkedCount,
        totalQuestions: qCount,
        percentage,
        criticalCount,
        criticalLabels: r.criticalLabels,
        domainCounts: r.domainCounts,
        topDomains,
        priorityLevel,
      };
    })
    .sort(
      (a, b) =>
        b.criticalCount - a.criticalCount ||
        b.checkedCount - a.checkedCount ||
        a.student.full_name.localeCompare(b.student.full_name, 'id'),
    );

  return {
    base,
    respondentCount,
    totalYesCount: base.totalYesCount,
    questionCount: qCount,
    targetRplCount,
    domainBreakdown,
    top10Topics: base.rankedTopics.slice(0, 10),
    classProfiles,
    heatmapTopTopics,
    studentRankings,
  };
}
