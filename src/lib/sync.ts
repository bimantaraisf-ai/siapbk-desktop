import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime, type SqlExecutor } from '../db/client';
import {
  listAkpdResponses,
  listBehaviorLogs,
  listCounselingRecords,
  listGeneratedLetters,
  listGuestBook,
  listHomeVisits,
  listSociometrySessions,
  listStudentInbox,
  listStudents,
} from '../db/queries';
import { inferCohortYear } from './bkLogic';
import type {
  BehaviorLog,
  CounselingRecord,
  GeneratedLetter,
  GuestBookEntry,
  OtherAssessment,
  SociometryChoice,
  Student,
  StudentInboxItem,
  StudentInterventionStatus,
  StudentStatus,
} from '../types/models';

export const SYNC_LOG_MAX_ENTRIES = 50;
export const SYNC_NEW_BADGE_MAX_AGE_MS = 60 * 60 * 1000;
const SYNC_STORE_KEY = 'sigurubk_wifi_sync_state_v1';

export interface SyncStudentDto {
  nisn: string;
  nis?: string;
  full_name: string;
  gender: 'L' | 'P';
  class_name: string;
  grade_level: string;
  cohort_year: string;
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
  parent_status?: string;
  living_with?: string;
  family_condition: string;
  is_kip: number;
  risk_flag: number;
  status: StudentStatus;
  intervention_status?: StudentInterventionStatus;
  intervention_updated_at?: string;
  created_at: string;
  updated_at: string;
}

export interface SyncAkpdDto {
  academic_year: string;
  student_key: string;
  package_key: string;
  answers_json: string;
  score_pribadi: number;
  score_sosial: number;
  score_belajar: number;
  score_karier: number;
  submitted_at: string;
}

export interface SyncCounselingDto {
  student_key: string;
  session_date: string;
  session_number: number;
  service_type: CounselingRecord['service_type'];
  referral_source: string;
  symptoms: string;
  diagnosis: string;
  counseling_approach: string;
  summary: string;
  follow_up_plan: string;
  next_session_date: string;
}

export interface SyncBehaviorDto {
  student_key: string;
  log_date: string;
  category: BehaviorLog['category'];
  description: string;
  points: number;
  action_taken: string;
}

export interface SyncHomeVisitDto {
  student_key: string;
  visit_date: string;
  attendees: string;
  family_condition: string;
  findings: string;
  agreement: string;
  photo_path: string;
}

export interface SyncOtherAssessmentDto {
  student_key: string;
  assessment_type: OtherAssessment['assessment_type'];
  result_summary: string;
  detail_json: string;
  taken_at: string;
}

export interface SyncGeneratedLetterDto {
  letter_number: string;
  letter_type: GeneratedLetter['letter_type'];
  student_key: string | null;
  issue_date: string;
  content_json: string;
}

export interface SyncSociometryChoiceDto {
  student_key: string;
  chosen_keys: string[];
  rejected_keys: string[];
  positive_reason: string;
  negative_reason: string;
  submitted_at: string;
}

export interface SyncSociometryDto {
  academic_year: string;
  class_name: string;
  criteria_question: string;
  max_choices: number;
  weighting_mode: 'equal' | 'rank';
  negative_enabled: number;
  negative_criteria: string;
  max_negative: number;
  choices: SyncSociometryChoiceDto[];
  created_at: string;
}

export interface SyncStudentInboxDto {
  student_name: string;
  class_name: string;
  nisn: string;
  nis: string;
  category: string;
  message: string;
  urgency: string;
  contact: string;
  reported_at: string;
  preferred_time: string;
  status: string;
  created_at: string;
}

export interface SyncGuestBookDto {
  visit_date: string;
  visitor_name: string;
  visitor_role: GuestBookEntry['visitor_role'];
  related_student_key: string | null;
  purpose: string;
  follow_up: string;
}

export interface DiscoveredWifiHost {
  peerUrl: string;
  deviceName: string;
  schoolName: string;
}

export interface SyncDeltaPayload {
  deviceId: string;
  since: string;
  sentAt: string;
  students: SyncStudentDto[];
  akpdResponses: SyncAkpdDto[];
  sociometrySessions?: SyncSociometryDto[];
  counselingRecords: SyncCounselingDto[];
  studentInbox?: SyncStudentInboxDto[];
  behaviorLogs: SyncBehaviorDto[];
  homeVisits: SyncHomeVisitDto[];
  otherAssessments: SyncOtherAssessmentDto[];
  guestBook?: SyncGuestBookDto[];
  generatedLetters: SyncGeneratedLetterDto[];
}

export interface SyncMergeStats {
  inserted: number;
  updated: number;
  skipped: number;
}

export interface SyncExchangeSummary {
  pushedCount: number;
  pulledInserted: number;
  pulledUpdated: number;
  pulledSkipped: number;
  syncedAt: string;
  payloadBytes: number;
  cacheCleared: boolean;
}

export interface WifiSyncLogEntry {
  id: string;
  timestamp: string;
  direction: 'Host' | 'Peer';
  peerLabel: string;
  pushed: number;
  pulledInserted: number;
  pulledUpdated: number;
  skipped: number;
  status: 'Sukses' | 'Gagal';
  note: string;
}

export interface WifiSyncLocalState {
  deviceId: string;
  lastSyncAt: string;
  logs: WifiSyncLogEntry[];
}

function nowIso(): string {
  return new Date().toISOString();
}

function nowUtcSqlite(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

export function parseSyncTimestampMs(raw?: string | null): number | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s)) {
    const ms = Date.parse(`${s.replace(' ', 'T')}Z`);
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

export function isSyncedRecently(syncedAt?: string | null, nowMs = Date.now()): boolean {
  const syncedMs = parseSyncTimestampMs(syncedAt);
  if (syncedMs === null) return false;
  const ageMs = nowMs - syncedMs;
  // Toleransi selisih detik kecil jam sistem agar item baru masuk langsung tampil "Baru".
  return ageMs >= -60_000 && ageMs < SYNC_NEW_BADGE_MAX_AGE_MS;
}

export function buildStudentBioKey(
  st: Pick<Student, 'full_name' | 'class_name' | 'cohort_year'>,
): string {
  return `bio:${st.full_name.trim().toLowerCase()}|${st.class_name.trim().toLowerCase()}|${(st.cohort_year ?? '').trim().toLowerCase()}`;
}

export function buildStudentSyncKey(
  st: Pick<Student, 'nisn' | 'nis' | 'full_name' | 'class_name' | 'cohort_year'>,
): string {
  const nisn = st.nisn.trim();
  if (nisn) return `nisn:${nisn}`;
  const nis = (st.nis ?? '').trim();
  if (nis) return `nis:${nis}`;
  return buildStudentBioKey(st);
}

function normTimestamp(ts: string | undefined): string {
  return (ts ?? '').trim().replace('T', ' ').slice(0, 19);
}

function isSinceMatch(ts: string | undefined, since: string, dateOnly = false): boolean {
  if (!since.trim()) return true;
  const val = normTimestamp(ts);
  if (!val) return false;
  const curSince = normTimestamp(since);
  if (!curSince) return true;
  if (dateOnly || val.length <= 10) {
    const sinceDate = curSince.slice(0, 10);
    const d = new Date(`${sinceDate}T00:00:00Z`);
    const minDate = Number.isNaN(d.getTime())
      ? sinceDate
      : new Date(d.getTime() - 86_400_000).toISOString().slice(0, 10);
    return val.slice(0, 10) >= minDate;
  }
  return val >= curSince;
}

// Catatan cakupan Wi-Fi Sync: rpl_documents dan calendar_events belum ikut disinkronkan antarperangkat via Wi-Fi
// karena pengelolaan kalender/RPL terikat per perangkat dan integrasi Google Calendar masing-masing.

export async function buildSyncDelta(
  db: SqlExecutor,
  since: string,
  deviceId: string,
): Promise<SyncDeltaPayload> {
  const [students, akpd, sociometry, counseling, inbox, behavior, visits, others, guests, letters] =
    await Promise.all([
      listStudents(db),
      listAkpdResponses(db),
      listSociometrySessions(db),
      listCounselingRecords(db),
      listStudentInbox(db),
      listBehaviorLogs(db),
      listHomeVisits(db),
      db.select<OtherAssessment[]>('SELECT * FROM other_assessments ORDER BY taken_at DESC;'),
      listGuestBook(db),
      listGeneratedLetters(db),
    ]);

  const keyById = new Map(students.map((st) => [st.id, buildStudentSyncKey(st)]));
  const studentSetForPayload = new Map<string, SyncStudentDto>();
  const ensureReferencedStudent = (studentId: number) => {
    const st = students.find((x) => x.id === studentId);
    if (!st) return;
    const key = buildStudentSyncKey(st);
    if (!studentSetForPayload.has(key)) {
      studentSetForPayload.set(key, toSyncStudentDto(st));
    }
  };

  for (const st of students) {
    const stamp = st.updated_at || st.created_at;
    if (isSinceMatch(stamp, since)) {
      studentSetForPayload.set(buildStudentSyncKey(st), toSyncStudentDto(st));
    }
  }

  const akpdResponses: SyncAkpdDto[] = [];
  for (const r of akpd) {
    if (!isSinceMatch(r.submitted_at, since)) continue;
    const skey = keyById.get(r.student_id);
    if (!skey) continue;
    ensureReferencedStudent(r.student_id);
    akpdResponses.push({
      academic_year: r.academic_year,
      student_key: skey,
      package_key: r.package_key ?? '',
      answers_json: r.answers_json,
      score_pribadi: r.score_pribadi,
      score_sosial: r.score_sosial,
      score_belajar: r.score_belajar,
      score_karier: r.score_karier,
      submitted_at: r.submitted_at,
    });
  }

  const counselingRecords: SyncCounselingDto[] = [];
  for (const c of counseling) {
    if (!isSinceMatch(c.session_date, since, true)) continue;
    const skey = keyById.get(c.student_id);
    if (!skey) continue;
    ensureReferencedStudent(c.student_id);
    counselingRecords.push({
      student_key: skey,
      session_date: c.session_date,
      session_number: c.session_number,
      service_type: c.service_type,
      referral_source: c.referral_source,
      symptoms: c.symptoms,
      diagnosis: c.diagnosis,
      counseling_approach: c.counseling_approach,
      summary: c.summary,
      follow_up_plan: c.follow_up_plan,
      next_session_date: c.next_session_date,
    });
  }

  const behaviorLogs: SyncBehaviorDto[] = [];
  for (const b of behavior) {
    if (!isSinceMatch(b.log_date, since, true)) continue;
    const skey = keyById.get(b.student_id);
    if (!skey) continue;
    ensureReferencedStudent(b.student_id);
    behaviorLogs.push({
      student_key: skey,
      log_date: b.log_date,
      category: b.category,
      description: b.description,
      points: b.points,
      action_taken: b.action_taken,
    });
  }

  const homeVisits: SyncHomeVisitDto[] = [];
  for (const h of visits) {
    if (!isSinceMatch(h.visit_date, since, true)) continue;
    const skey = keyById.get(h.student_id);
    if (!skey) continue;
    ensureReferencedStudent(h.student_id);
    homeVisits.push({
      student_key: skey,
      visit_date: h.visit_date,
      attendees: h.attendees,
      family_condition: h.family_condition,
      findings: h.findings,
      agreement: h.agreement,
      photo_path: h.photo_path,
    });
  }

  const otherAssessments: SyncOtherAssessmentDto[] = [];
  for (const o of others) {
    if (!isSinceMatch(o.taken_at, since)) continue;
    const skey = keyById.get(o.student_id);
    if (!skey) continue;
    ensureReferencedStudent(o.student_id);
    otherAssessments.push({
      student_key: skey,
      assessment_type: o.assessment_type,
      result_summary: o.result_summary,
      detail_json: o.detail_json,
      taken_at: o.taken_at,
    });
  }

  const generatedLetters: SyncGeneratedLetterDto[] = [];
  for (const l of letters) {
    if (!isSinceMatch(l.issue_date, since, true)) continue;
    const skey = l.student_id ? (keyById.get(l.student_id) ?? null) : null;
    if (l.student_id && skey) ensureReferencedStudent(l.student_id);
    generatedLetters.push({
      letter_number: l.letter_number,
      letter_type: l.letter_type,
      student_key: skey,
      issue_date: l.issue_date,
      content_json: l.content_json,
    });
  }

  const sociometrySessions: SyncSociometryDto[] = [];
  for (const s of sociometry) {
    if (!isSinceMatch(s.created_at, since)) continue;
    let rawChoices: SociometryChoice[] = [];
    try {
      rawChoices = JSON.parse(s.choices_json) as SociometryChoice[];
    } catch {
      rawChoices = [];
    }
    const choices: SyncSociometryChoiceDto[] = [];
    for (const ch of rawChoices) {
      const skey = keyById.get(ch.studentId);
      if (!skey) continue;
      ensureReferencedStudent(ch.studentId);
      const chosen_keys = (ch.chosenIds ?? [])
        .map((cid) => {
          ensureReferencedStudent(cid);
          return keyById.get(cid);
        })
        .filter((x): x is string => Boolean(x));
      const rejected_keys = (ch.rejectedIds ?? [])
        .map((rid) => {
          ensureReferencedStudent(rid);
          return keyById.get(rid);
        })
        .filter((x): x is string => Boolean(x));
      choices.push({
        student_key: skey,
        chosen_keys,
        rejected_keys,
        positive_reason: ch.positiveReason ?? '',
        negative_reason: ch.negativeReason ?? '',
        submitted_at: ch.submittedAt ?? '',
      });
    }
    sociometrySessions.push({
      academic_year: s.academic_year,
      class_name: s.class_name,
      criteria_question: s.criteria_question,
      max_choices: s.max_choices,
      weighting_mode: s.weighting_mode ?? 'equal',
      negative_enabled: s.negative_enabled ?? 0,
      negative_criteria: s.negative_criteria ?? '',
      max_negative: s.max_negative ?? 1,
      choices,
      created_at: s.created_at,
    });
  }

  const studentInbox: SyncStudentInboxDto[] = [];
  for (const ib of inbox as StudentInboxItem[]) {
    const stamp = (ib.reported_at ?? '').trim() || ib.created_at;
    if (!isSinceMatch(stamp, since, true)) continue;
    studentInbox.push({
      student_name: ib.student_name,
      class_name: ib.class_name,
      nisn: ib.nisn ?? '',
      nis: ib.nis ?? '',
      category: ib.category,
      message: ib.message,
      urgency: ib.urgency ?? 'Sedang',
      contact: ib.contact ?? '',
      reported_at: ib.reported_at ?? '',
      preferred_time: ib.preferred_time,
      status: ib.status,
      created_at: ib.created_at,
    });
  }

  const guestBook: SyncGuestBookDto[] = [];
  for (const g of guests) {
    if (!isSinceMatch(g.visit_date, since, true)) continue;
    const skey = g.related_student_id ? (keyById.get(g.related_student_id) ?? null) : null;
    if (g.related_student_id && skey) ensureReferencedStudent(g.related_student_id);
    guestBook.push({
      visit_date: g.visit_date,
      visitor_name: g.visitor_name,
      visitor_role: g.visitor_role,
      related_student_key: skey,
      purpose: g.purpose,
      follow_up: g.follow_up,
    });
  }

  return {
    deviceId,
    since,
    sentAt: nowIso(),
    students: Array.from(studentSetForPayload.values()),
    akpdResponses,
    sociometrySessions,
    counselingRecords,
    studentInbox,
    behaviorLogs,
    homeVisits,
    otherAssessments,
    guestBook,
    generatedLetters,
  };
}

function toSyncStudentDto(st: Student): SyncStudentDto {
  return {
    nisn: (st.nisn ?? '').trim(),
    nis: (st.nis ?? '').trim(),
    full_name: (st.full_name ?? '').trim(),
    gender: st.gender ?? 'L',
    class_name: (st.class_name ?? '').trim(),
    grade_level: (st.grade_level ?? '').trim(),
    cohort_year: (st.cohort_year ?? '').trim() || inferCohortYear(st.grade_level ?? '', st.class_name ?? ''),
    birth_place_date: st.birth_place_date ?? '',
    birth_place: st.birth_place ?? '',
    birth_date: st.birth_date ?? '',
    address: st.address ?? '',
    parent_name: st.parent_name ?? '',
    parent_phone: st.parent_phone ?? '',
    father_or_guardian_name: st.father_or_guardian_name ?? '',
    mother_name: st.mother_name ?? '',
    father_or_guardian_wa: st.father_or_guardian_wa ?? '',
    mother_wa: st.mother_wa ?? '',
    parent_status: st.parent_status ?? '',
    living_with: st.living_with ?? '',
    family_condition: st.family_condition ?? '',
    is_kip: st.is_kip ?? 0,
    risk_flag: st.risk_flag ?? 0,
    status: st.status ?? 'Aktif',
    intervention_status: st.intervention_status ?? 'none',
    intervention_updated_at: st.intervention_updated_at ?? '',
    created_at: st.created_at ?? '',
    updated_at: st.updated_at || st.created_at || '',
  };
}

export async function mergeSyncDelta(db: SqlExecutor, payload: SyncDeltaPayload): Promise<SyncMergeStats> {
  let inserted = 0;
  let updated = 0;
  let skipped = 0;
  const syncStamp = nowUtcSqlite();

  const existingStudents = await listStudents(db);
  const idByKey = new Map<string, number>();
  const bioToKey = new Map<string, string>();
  const studentByKey = new Map<string, Student>();
  for (const st of existingStudents) {
    const k = buildStudentSyncKey(st);
    const bio = buildStudentBioKey(st);
    idByKey.set(k, st.id);
    studentByKey.set(k, st);
    if (!bioToKey.has(bio)) bioToKey.set(bio, k);
  }

  for (const inc of payload.students) {
    const k = buildStudentSyncKey(inc);
    const bio = buildStudentBioKey(inc);
    let existing = studentByKey.get(k);
    if (!existing) {
      const bioKey = bioToKey.get(bio);
      const bioCand = bioKey ? studentByKey.get(bioKey) : undefined;
      if (bioCand && (( !inc.nisn.trim() && !inc.nis?.trim()) || (!bioCand.nisn.trim() && !bioCand.nis?.trim()))) {
        existing = bioCand;
      }
    }
    if (existing) {
      idByKey.set(k, existing.id);
      const incTs = normTimestamp(inc.updated_at || inc.created_at);
      const curTs = normTimestamp(existing.updated_at || existing.created_at);
      const nextNisn = inc.nisn.trim() || existing.nisn.trim();
      const nextNis = (inc.nis ?? '').trim() || (existing.nis ?? '').trim();
      const nextCohort =
        inc.cohort_year.trim() || existing.cohort_year || inferCohortYear(inc.grade_level, inc.class_name);
      const normIntv = (v?: string): StudentInterventionStatus =>
        v === 'in_progress' || v === 'completed' ? v : 'none';
      const incIntvTs = normTimestamp(inc.intervention_updated_at);
      const curIntvTs = normTimestamp(existing.intervention_updated_at);
      const takeIncomingIntv =
        Boolean(inc.intervention_status) && (!curIntvTs || incIntvTs >= curIntvTs);
      const nextIntvStatus = takeIncomingIntv
        ? normIntv(inc.intervention_status)
        : normIntv(existing.intervention_status);
      const nextIntvTs = takeIncomingIntv
        ? incIntvTs || existing.intervention_updated_at || ''
        : existing.intervention_updated_at || '';
      const unchanged =
        incTs === curTs &&
        nextNisn === existing.nisn.trim() &&
        nextNis === (existing.nis ?? '').trim() &&
        inc.full_name.trim() === existing.full_name.trim() &&
        inc.class_name.trim() === existing.class_name.trim() &&
        nextCohort === (existing.cohort_year ?? '').trim() &&
        (inc.is_kip ? 1 : 0) === existing.is_kip &&
        (inc.risk_flag ? 1 : 0) === existing.risk_flag &&
        inc.status === existing.status &&
        nextIntvStatus === normIntv(existing.intervention_status);

      if (incTs >= curTs && !unchanged) {
        await db.execute(
          `UPDATE students SET
            nisn = $1, nis = $2, full_name = $3, gender = $4, class_name = $5, grade_level = $6,
            cohort_year = $7, birth_place_date = $8, address = $9, parent_name = $10,
            parent_phone = $11, family_condition = $12, is_kip = $13, risk_flag = $14,
            status = $15, intervention_status = $16, intervention_updated_at = $17, updated_at = $18, synced_at = $19,
            birth_place = $21, birth_date = $22, father_or_guardian_name = $23, mother_name = $24,
            father_or_guardian_wa = $25, mother_wa = $26, parent_status = $27, living_with = $28
          WHERE id = $20;`,
          [
            nextNisn,
            nextNis,
            (inc.full_name ?? '').trim(),
            inc.gender ?? existing.gender ?? 'L',
            (inc.class_name ?? '').trim(),
            (inc.grade_level ?? '').trim(),
            nextCohort,
            (inc.birth_place_date ?? '').trim() || (existing.birth_place_date ?? ''),
            (inc.address ?? '').trim() || (existing.address ?? ''),
            (inc.parent_name ?? '').trim() || (existing.parent_name ?? ''),
            (inc.parent_phone ?? '').trim() || (existing.parent_phone ?? ''),
            (inc.family_condition ?? '').trim() || (existing.family_condition ?? ''),
            inc.is_kip ? 1 : 0,
            inc.risk_flag ? 1 : 0,
            inc.status ?? existing.status ?? 'Aktif',
            nextIntvStatus,
            nextIntvTs,
            incTs || syncStamp,
            syncStamp,
            existing.id,
            (inc.birth_place ?? '').trim() || (existing.birth_place ?? ''),
            (inc.birth_date ?? '').trim() || (existing.birth_date ?? ''),
            (inc.father_or_guardian_name ?? '').trim() || (existing.father_or_guardian_name ?? ''),
            (inc.mother_name ?? '').trim() || (existing.mother_name ?? ''),
            (inc.father_or_guardian_wa ?? '').trim() || (existing.father_or_guardian_wa ?? ''),
            (inc.mother_wa ?? '').trim() || (existing.mother_wa ?? ''),
            (inc.parent_status ?? '').trim() || (existing.parent_status ?? ''),
            (inc.living_with ?? '').trim() || (existing.living_with ?? ''),
          ],
        );
        updated += 1;
      } else {
        skipped += 1;
      }
    } else {
      const incIntvStatus: StudentInterventionStatus =
        inc.intervention_status === 'in_progress' || inc.intervention_status === 'completed'
          ? inc.intervention_status
          : 'none';
      const res = await db.execute(
        `INSERT INTO students (
          nisn, nis, full_name, gender, class_name, grade_level, cohort_year,
          birth_place_date, birth_place, birth_date, address, parent_name, parent_phone,
          father_or_guardian_name, mother_name, father_or_guardian_wa, mother_wa,
          parent_status, living_with,
          family_condition, is_kip, risk_flag, status, intervention_status, intervention_updated_at, updated_at, synced_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27);`,
        [
          (inc.nisn ?? '').trim(),
          (inc.nis ?? '').trim(),
          (inc.full_name ?? '').trim(),
          inc.gender ?? 'L',
          (inc.class_name ?? '').trim(),
          (inc.grade_level ?? '').trim(),
          (inc.cohort_year ?? '').trim() || inferCohortYear(inc.grade_level ?? '', inc.class_name ?? ''),
          (inc.birth_place_date ?? '').trim(),
          (inc.birth_place ?? '').trim(),
          (inc.birth_date ?? '').trim(),
          (inc.address ?? '').trim(),
          (inc.parent_name ?? '').trim(),
          (inc.parent_phone ?? '').trim(),
          (inc.father_or_guardian_name ?? '').trim(),
          (inc.mother_name ?? '').trim(),
          (inc.father_or_guardian_wa ?? '').trim(),
          (inc.mother_wa ?? '').trim(),
          (inc.parent_status ?? '').trim(),
          (inc.living_with ?? '').trim(),
          (inc.family_condition ?? '').trim(),
          inc.is_kip ? 1 : 0,
          inc.risk_flag ? 1 : 0,
          inc.status ?? 'Aktif',
          incIntvStatus,
          normTimestamp(inc.intervention_updated_at),
          normTimestamp(inc.updated_at || inc.created_at) || syncStamp,
          syncStamp,
        ],
      );
      const newId = res.lastInsertId ?? 0;
      idByKey.set(k, newId);
      if (!bioToKey.has(bio)) bioToKey.set(bio, k);
      inserted += 1;
    }
  }

  const existingAkpd = await listAkpdResponses(db);
  const akpdMap = new Map(existingAkpd.map((r) => [`${r.academic_year}::${r.student_id}`, r]));
  for (const r of payload.akpdResponses) {
    const sid = idByKey.get(r.student_key);
    if (!sid) {
      skipped += 1;
      continue;
    }
    const existing = akpdMap.get(`${r.academic_year}::${sid}`);
    const incSub = normTimestamp(r.submitted_at) || syncStamp;
    if (existing) {
      const prevSub = normTimestamp(existing.submitted_at);
      if (
        prevSub > incSub ||
        (prevSub === incSub &&
          (existing.package_key ?? '') === r.package_key &&
          existing.answers_json === r.answers_json)
      ) {
        skipped += 1;
        continue;
      }
    }
    await db.execute(
      `INSERT INTO akpd_responses (
        academic_year, student_id, package_key, answers_json,
        score_pribadi, score_sosial, score_belajar, score_karier, submitted_at, synced_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT(academic_year, student_id) DO UPDATE SET
        package_key = excluded.package_key,
        answers_json = excluded.answers_json,
        score_pribadi = excluded.score_pribadi,
        score_sosial = excluded.score_sosial,
        score_belajar = excluded.score_belajar,
        score_karier = excluded.score_karier,
        submitted_at = excluded.submitted_at,
        synced_at = excluded.synced_at;`,
      [
        r.academic_year,
        sid,
        r.package_key,
        r.answers_json,
        r.score_pribadi,
        r.score_sosial,
        r.score_belajar,
        r.score_karier,
        incSub,
        syncStamp,
      ],
    );
    if (existing) updated += 1;
    else inserted += 1;
  }

  const existingSoc = await listSociometrySessions(db);
  const socMap = new Map(
    existingSoc.map((s) => [
      `${s.academic_year.trim()}|${s.class_name.trim().toLowerCase()}|${s.criteria_question.trim().toLowerCase()}`,
      s,
    ]),
  );
  for (const soc of payload.sociometrySessions ?? []) {
    const mappedChoices: SociometryChoice[] = soc.choices
      .map((ch) => {
        const sid = idByKey.get(ch.student_key);
        if (!sid) return null;
        return {
          studentId: sid,
          chosenIds: ch.chosen_keys.map((k) => idByKey.get(k)).filter((x): x is number => Boolean(x)),
          rejectedIds: ch.rejected_keys.map((k) => idByKey.get(k)).filter((x): x is number => Boolean(x)),
          positiveReason: ch.positive_reason,
          negativeReason: ch.negative_reason,
          submittedAt: ch.submitted_at,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    const nextChoicesJson = JSON.stringify(mappedChoices);
    const sig = `${soc.academic_year.trim()}|${soc.class_name.trim().toLowerCase()}|${soc.criteria_question.trim().toLowerCase()}`;
    const existing = socMap.get(sig);
    const incTs = normTimestamp(soc.created_at) || syncStamp;
    if (existing) {
      const prevTs = normTimestamp(existing.created_at);
      if (prevTs > incTs || (prevTs === incTs && existing.choices_json === nextChoicesJson)) {
        skipped += 1;
        continue;
      }
      await db.execute(
        `UPDATE sociometry_sessions SET
          max_choices = $1, weighting_mode = $2, negative_enabled = $3,
          negative_criteria = $4, max_negative = $5, choices_json = $6, synced_at = $7
        WHERE id = $8;`,
        [
          soc.max_choices,
          soc.weighting_mode,
          soc.negative_enabled,
          soc.negative_criteria,
          soc.max_negative,
          nextChoicesJson,
          syncStamp,
          existing.id,
        ],
      );
      updated += 1;
    } else {
      await db.execute(
        `INSERT INTO sociometry_sessions (
          academic_year, class_name, criteria_question, max_choices,
          weighting_mode, negative_enabled, negative_criteria, max_negative,
          choices_json, created_at, synced_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11);`,
        [
          soc.academic_year.trim(),
          soc.class_name.trim(),
          soc.criteria_question.trim(),
          soc.max_choices,
          soc.weighting_mode,
          soc.negative_enabled,
          soc.negative_criteria,
          soc.max_negative,
          nextChoicesJson,
          incTs,
          syncStamp,
        ],
      );
      inserted += 1;
    }
  }

  const existingCounseling = await listCounselingRecords(db);
  const counselingMap = new Map(
    existingCounseling.map((c) => [`${c.student_id}|${c.session_date}|${c.session_number}|${c.service_type}`, c]),
  );
  for (const c of payload.counselingRecords) {
    const sid = idByKey.get(c.student_key);
    if (!sid) {
      skipped += 1;
      continue;
    }
    const sig = `${sid}|${c.session_date}|${c.session_number}|${c.service_type}`;
    const existing = counselingMap.get(sig);
    if (existing) {
      if (
        existing.summary === c.summary &&
        existing.follow_up_plan === c.follow_up_plan &&
        existing.next_session_date === c.next_session_date
      ) {
        skipped += 1;
        continue;
      }
      await db.execute(
        `UPDATE counseling_records SET
          referral_source = $1, symptoms = $2, diagnosis = $3, counseling_approach = $4,
          summary = $5, follow_up_plan = $6, next_session_date = $7, synced_at = $8
        WHERE id = $9;`,
        [
          c.referral_source,
          c.symptoms,
          c.diagnosis,
          c.counseling_approach,
          c.summary,
          c.follow_up_plan,
          c.next_session_date,
          syncStamp,
          existing.id,
        ],
      );
      updated += 1;
    } else {
      const res = await db.execute(
        `INSERT INTO counseling_records (
          student_id, session_date, session_number, service_type, referral_source,
          symptoms, diagnosis, counseling_approach, summary, follow_up_plan, next_session_date, synced_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12);`,
        [
          sid,
          c.session_date,
          c.session_number,
          c.service_type,
          c.referral_source,
          c.symptoms,
          c.diagnosis,
          c.counseling_approach,
          c.summary,
          c.follow_up_plan,
          c.next_session_date,
          syncStamp,
        ],
      );
      counselingMap.set(sig, {
        id: res.lastInsertId ?? 0,
        student_id: sid,
        session_date: c.session_date,
        session_number: c.session_number,
        service_type: c.service_type,
        referral_source: c.referral_source,
        symptoms: c.symptoms,
        diagnosis: c.diagnosis,
        counseling_approach: c.counseling_approach,
        summary: c.summary,
        follow_up_plan: c.follow_up_plan,
        next_session_date: c.next_session_date,
        synced_at: syncStamp,
      });
      inserted += 1;
    }
  }

  const existingInbox = await listStudentInbox(db);
  const inboxSig = (ib: {
    student_name: string;
    class_name: string;
    category: string;
    message: string;
    reported_at?: string;
    created_at: string;
  }) => {
    const dt = ((ib.reported_at ?? '').trim() || ib.created_at).slice(0, 10);
    return `${ib.student_name.trim().toLowerCase()}|${ib.class_name.trim().toLowerCase()}|${ib.category.trim().toLowerCase()}|${dt}|${ib.message.trim().toLowerCase()}`;
  };
  const inboxMap = new Map(existingInbox.map((ib) => [inboxSig(ib), ib]));
  for (const ib of payload.studentInbox ?? []) {
    const sig = inboxSig(ib);
    const existing = inboxMap.get(sig);
    if (existing) {
      if (existing.status === ib.status && (existing.contact ?? '') === ib.contact) {
        skipped += 1;
        continue;
      }
      await db.execute(
        `UPDATE student_inbox SET
          nisn = $1, nis = $2, urgency = $3, contact = $4, preferred_time = $5, status = $6, synced_at = $7
        WHERE id = $8;`,
        [
          ib.nisn.trim() || existing.nisn || '',
          ib.nis.trim() || existing.nis || '',
          ib.urgency,
          ib.contact,
          ib.preferred_time,
          ib.status,
          syncStamp,
          existing.id,
        ],
      );
      updated += 1;
    } else {
      await db.execute(
        `INSERT INTO student_inbox (
          student_name, class_name, nisn, nis, category, message,
          urgency, contact, reported_at, preferred_time, status, created_at, synced_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13);`,
        [
          ib.student_name.trim(),
          ib.class_name.trim(),
          ib.nisn.trim(),
          ib.nis.trim(),
          ib.category.trim(),
          ib.message.trim(),
          ib.urgency,
          ib.contact,
          ib.reported_at,
          ib.preferred_time,
          ib.status,
          normTimestamp(ib.created_at) || syncStamp,
          syncStamp,
        ],
      );
      inserted += 1;
    }
  }

  const existingBehavior = await listBehaviorLogs(db);
  const behaviorMap = new Map(
    existingBehavior.map((b) => [
      `${b.student_id}|${b.log_date}|${b.category}|${b.description.trim().toLowerCase()}`,
      b,
    ]),
  );
  for (const b of payload.behaviorLogs) {
    const sid = idByKey.get(b.student_key);
    if (!sid) {
      skipped += 1;
      continue;
    }
    const sig = `${sid}|${b.log_date}|${b.category}|${b.description.trim().toLowerCase()}`;
    const existing = behaviorMap.get(sig);
    if (existing) {
      if (existing.points === b.points && existing.action_taken === b.action_taken) {
        skipped += 1;
        continue;
      }
      await db.execute(
        `UPDATE behavior_logs SET points = $1, action_taken = $2, synced_at = $3 WHERE id = $4;`,
        [b.points, b.action_taken, syncStamp, existing.id],
      );
      updated += 1;
    } else {
      await db.execute(
        `INSERT INTO behavior_logs (student_id, log_date, category, description, points, action_taken, synced_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7);`,
        [sid, b.log_date, b.category, b.description, b.points, b.action_taken, syncStamp],
      );
      inserted += 1;
    }
  }

  const existingVisits = await listHomeVisits(db);
  const visitMap = new Map(
    existingVisits.map((h) => [`${h.student_id}|${h.visit_date}|${h.attendees.trim().toLowerCase()}`, h]),
  );
  for (const h of payload.homeVisits) {
    const sid = idByKey.get(h.student_key);
    if (!sid) {
      skipped += 1;
      continue;
    }
    const sig = `${sid}|${h.visit_date}|${h.attendees.trim().toLowerCase()}`;
    const existing = visitMap.get(sig);
    if (existing) {
      if (
        existing.family_condition === h.family_condition &&
        existing.findings === h.findings &&
        existing.agreement === h.agreement
      ) {
        skipped += 1;
        continue;
      }
      await db.execute(
        `UPDATE home_visits SET family_condition = $1, findings = $2, agreement = $3, photo_path = $4, synced_at = $5 WHERE id = $6;`,
        [h.family_condition, h.findings, h.agreement, h.photo_path, syncStamp, existing.id],
      );
      updated += 1;
    } else {
      await db.execute(
        `INSERT INTO home_visits (student_id, visit_date, attendees, family_condition, findings, agreement, photo_path, synced_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8);`,
        [sid, h.visit_date, h.attendees, h.family_condition, h.findings, h.agreement, h.photo_path, syncStamp],
      );
      inserted += 1;
    }
  }

  const existingOthers = await db.select<OtherAssessment[]>('SELECT * FROM other_assessments;');
  const otherMap = new Map(
    existingOthers.map((o) => [`${o.student_id}|${o.assessment_type}|${o.taken_at.slice(0, 10)}`, o]),
  );
  for (const o of payload.otherAssessments) {
    const sid = idByKey.get(o.student_key);
    if (!sid) {
      skipped += 1;
      continue;
    }
    const sig = `${sid}|${o.assessment_type}|${o.taken_at.slice(0, 10)}`;
    const existing = otherMap.get(sig);
    const incTs = normTimestamp(o.taken_at);
    if (existing) {
      const prevTs = normTimestamp(existing.taken_at);
      if (
        prevTs > incTs ||
        (prevTs === incTs &&
          existing.result_summary === o.result_summary &&
          existing.detail_json === o.detail_json)
      ) {
        skipped += 1;
        continue;
      }
      await db.execute(
        `UPDATE other_assessments SET result_summary = $1, detail_json = $2, taken_at = $3, synced_at = $4 WHERE id = $5;`,
        [o.result_summary, o.detail_json, o.taken_at, syncStamp, existing.id],
      );
      updated += 1;
    } else {
      await db.execute(
        `INSERT INTO other_assessments (student_id, assessment_type, result_summary, detail_json, taken_at, synced_at)
         VALUES ($1,$2,$3,$4,$5,$6);`,
        [sid, o.assessment_type, o.result_summary, o.detail_json, o.taken_at, syncStamp],
      );
      inserted += 1;
    }
  }

  const existingGuests = await listGuestBook(db);
  const guestMap = new Map(
    existingGuests.map((g) => [
      `${g.visit_date}|${g.visitor_name.trim().toLowerCase()}|${g.visitor_role}|${g.related_student_id ?? 0}`,
      g,
    ]),
  );
  for (const g of payload.guestBook ?? []) {
    const sid = g.related_student_key ? (idByKey.get(g.related_student_key) ?? null) : null;
    const sig = `${g.visit_date}|${g.visitor_name.trim().toLowerCase()}|${g.visitor_role}|${sid ?? 0}`;
    const existing = guestMap.get(sig);
    if (existing) {
      if (existing.purpose === g.purpose && existing.follow_up === g.follow_up) {
        skipped += 1;
        continue;
      }
      await db.execute(
        `UPDATE guest_book SET purpose = $1, follow_up = $2, synced_at = $3 WHERE id = $4;`,
        [g.purpose, g.follow_up, syncStamp, existing.id],
      );
      updated += 1;
    } else {
      await db.execute(
        `INSERT INTO guest_book (visit_date, visitor_name, visitor_role, related_student_id, purpose, follow_up, synced_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7);`,
        [g.visit_date, g.visitor_name.trim(), g.visitor_role, sid, g.purpose, g.follow_up, syncStamp],
      );
      inserted += 1;
    }
  }

  const existingLetters = await listGeneratedLetters(db);
  const letterMap = new Map(existingLetters.map((l) => [`${l.letter_number.trim()}|${l.issue_date}`, l]));
  for (const l of payload.generatedLetters) {
    const sig = `${l.letter_number.trim()}|${l.issue_date}`;
    const sid = l.student_key ? (idByKey.get(l.student_key) ?? null) : null;
    const existing = letterMap.get(sig);
    if (existing) {
      if (existing.letter_type === l.letter_type && existing.content_json === l.content_json) {
        skipped += 1;
        continue;
      }
      await db.execute(
        `UPDATE generated_letters SET letter_type = $1, student_id = $2, content_json = $3, synced_at = $4 WHERE id = $5;`,
        [l.letter_type, sid, l.content_json, syncStamp, existing.id],
      );
      updated += 1;
    } else {
      await db.execute(
        `INSERT INTO generated_letters (letter_number, letter_type, student_id, issue_date, content_json, synced_at)
         VALUES ($1,$2,$3,$4,$5,$6);`,
        [l.letter_number, l.letter_type, sid, l.issue_date, l.content_json, syncStamp],
      );
      inserted += 1;
    }
  }

  return { inserted, updated, skipped };
}

export function loadWifiSyncState(): WifiSyncLocalState {
  const fallback: WifiSyncLocalState = {
    deviceId: crypto.randomUUID(),
    lastSyncAt: '',
    logs: [],
  };
  if (typeof localStorage === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(SYNC_STORE_KEY);
    if (!raw) {
      localStorage.setItem(SYNC_STORE_KEY, JSON.stringify(fallback));
      return fallback;
    }
    const parsed = JSON.parse(raw) as Partial<WifiSyncLocalState>;
    const logs = Array.isArray(parsed.logs) ? parsed.logs.slice(0, SYNC_LOG_MAX_ENTRIES) : [];
    return {
      deviceId: typeof parsed.deviceId === 'string' && parsed.deviceId ? parsed.deviceId : fallback.deviceId,
      lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : '',
      logs,
    };
  } catch {
    return fallback;
  }
}

export function saveWifiSyncState(state: WifiSyncLocalState): WifiSyncLocalState {
  const capped: WifiSyncLocalState = {
    ...state,
    logs: state.logs.slice(0, SYNC_LOG_MAX_ENTRIES),
  };
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(SYNC_STORE_KEY, JSON.stringify(capped));
  }
  return capped;
}

export function appendWifiSyncLog(
  state: WifiSyncLocalState,
  entry: Omit<WifiSyncLogEntry, 'id'>,
  nextLastSyncAt?: string,
): WifiSyncLocalState {
  const nextEntry: WifiSyncLogEntry = {
    ...entry,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  };
  const nextLogs = [nextEntry, ...state.logs].slice(0, SYNC_LOG_MAX_ENTRIES);
  return saveWifiSyncState({
    deviceId: state.deviceId,
    lastSyncAt: nextLastSyncAt ?? state.lastSyncAt,
    logs: nextLogs,
  });
}

export function clearWifiSyncLogs(state: WifiSyncLocalState, resetCursor = false): WifiSyncLocalState {
  return saveWifiSyncState({
    deviceId: state.deviceId,
    lastSyncAt: resetCursor ? '' : state.lastSyncAt,
    logs: [],
  });
}

export async function discoverWifiSyncHosts(): Promise<DiscoveredWifiHost[]> {
  if (!isTauriRuntime()) {
    throw new Error('Pemindaian perangkat Wi-Fi hanya tersedia pada aplikasi desktop SI Guru BK.');
  }
  return invoke<DiscoveredWifiHost[]>('lan_discover_sync_hosts');
}

export async function runWifiSyncExchange(
  db: SqlExecutor,
  peerUrl: string,
  pairingCode: string,
  state: WifiSyncLocalState,
  peerDisplayLabel?: string,
): Promise<{ summary: SyncExchangeSummary; nextState: WifiSyncLocalState }> {
  const cleanCode = pairingCode.replace(/\D/g, '');
  if (cleanCode.length !== 6) {
    throw new Error('Masukkan tepat 6 angka kode pasangan dari perangkat utama.');
  }

  // Di runtime Tauri, ekstraksi delta & merge transaksi SQLite dijalankan penuh di backend Rust.
  if (isTauriRuntime()) {
    const summary = await invoke<SyncExchangeSummary>('lan_sync_exchange', {
      peerUrl: peerUrl.trim(),
      pairingCode: cleanCode,
      since: state.lastSyncAt,
      deviceId: state.deviceId,
    });
    const nextState = appendWifiSyncLog(
      state,
      {
        timestamp: summary.syncedAt,
        direction: 'Peer',
        peerLabel: peerDisplayLabel?.trim() || 'Perangkat Rekan Wi-Fi',
        pushed: summary.pushedCount,
        pulledInserted: summary.pulledInserted,
        pulledUpdated: summary.pulledUpdated,
        skipped: summary.pulledSkipped,
        status: 'Sukses',
        note: `Pertukaran data (${Math.ceil(summary.payloadBytes / 1024)} KB) selesai.`,
      },
      summary.syncedAt,
    );
    return { summary, nextState };
  }

  void db;
  throw new Error('Pertukaran sinkronisasi Wi-Fi antar laptop hanya tersedia pada aplikasi desktop SI Guru BK.');
}

export async function connectWifiSyncByCode(
  db: SqlExecutor,
  pairingCode: string,
  state: WifiSyncLocalState,
  targetHost?: DiscoveredWifiHost | null,
): Promise<{
  host: DiscoveredWifiHost;
  summary: SyncExchangeSummary;
  nextState: WifiSyncLocalState;
}> {
  const digits = pairingCode.replace(/\D/g, '');
  if (digits.length !== 6) {
    throw new Error('Masukkan tepat 6 angka kode pasangan dari perangkat utama.');
  }
  let chosen = targetHost ?? null;
  if (!chosen) {
    const hosts = await discoverWifiSyncHosts();
    if (hosts.length === 0) {
      throw new Error(
        'Belum ada perangkat yang aktif berbagi di jaringan Wi-Fi yang sama. Pastikan mode berbagi aktif di perangkat utama.',
      );
    }
    if (hosts.length > 1) {
      throw new Error(
        'Ditemukan lebih dari satu perangkat berbagi di Wi-Fi. Pindai dan pilih perangkat tujuan terlebih dahulu sebelum memasukkan kode 6 digit.',
      );
    }
    chosen = hosts[0];
  }
  const label = chosen.schoolName
    ? `${chosen.deviceName} (${chosen.schoolName})`
    : chosen.deviceName;
  const result = await runWifiSyncExchange(db, chosen.peerUrl, digits, state, label);
  return { host: chosen, ...result };
}
