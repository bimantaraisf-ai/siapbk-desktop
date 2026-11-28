import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime, type SqlExecutor } from '../db/client';
import {
  listAkpdResponses,
  listBehaviorLogs,
  listCounselingRecords,
  listGeneratedLetters,
  listHomeVisits,
  listStudents,
} from '../db/queries';
import { inferCohortYear } from './bkLogic';
import type {
  BehaviorLog,
  CounselingRecord,
  GeneratedLetter,
  OtherAssessment,
  Student,
  StudentInterventionStatus,
} from '../types/models';

export const SYNC_LOG_MAX_ENTRIES = 50;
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
  address: string;
  parent_name: string;
  parent_phone: string;
  family_condition: string;
  is_kip: number;
  risk_flag: number;
  status: 'Aktif' | 'Lulus' | 'Pindah';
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

export interface SyncDeltaPayload {
  deviceId: string;
  since: string;
  sentAt: string;
  students: SyncStudentDto[];
  akpdResponses: SyncAkpdDto[];
  counselingRecords: SyncCounselingDto[];
  behaviorLogs: SyncBehaviorDto[];
  homeVisits: SyncHomeVisitDto[];
  otherAssessments: SyncOtherAssessmentDto[];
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

export function buildStudentSyncKey(st: Pick<Student, 'nisn' | 'nis' | 'full_name' | 'class_name'>): string {
  const nisn = st.nisn.trim();
  if (nisn) return `nisn:${nisn}`;
  const nis = (st.nis ?? '').trim();
  if (nis) return `nis:${nis}`;
  return `bio:${st.full_name.trim().toLowerCase()}|${st.class_name.trim().toLowerCase()}`;
}

function normTimestamp(ts: string | undefined): string {
  return (ts ?? '').trim().replace('T', ' ').slice(0, 19);
}

function isSinceMatch(ts: string | undefined, since: string, dateOnly = false): boolean {
  if (!since.trim()) return true;
  const val = normTimestamp(ts);
  if (!val) return true;
  if (dateOnly) {
    return val.slice(0, 10) >= normTimestamp(since).slice(0, 10);
  }
  return val >= normTimestamp(since);
}

export async function buildSyncDelta(
  db: SqlExecutor,
  since: string,
  deviceId: string,
): Promise<SyncDeltaPayload> {
  const [students, akpd, counseling, behavior, visits, others, letters] = await Promise.all([
    listStudents(db),
    listAkpdResponses(db),
    listCounselingRecords(db),
    listBehaviorLogs(db),
    listHomeVisits(db),
    db.select<OtherAssessment[]>('SELECT * FROM other_assessments ORDER BY taken_at DESC;'),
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

  return {
    deviceId,
    since,
    sentAt: nowIso(),
    students: Array.from(studentSetForPayload.values()),
    akpdResponses,
    counselingRecords,
    behaviorLogs,
    homeVisits,
    otherAssessments,
    generatedLetters,
  };
}

function toSyncStudentDto(st: Student): SyncStudentDto {
  return {
    nisn: st.nisn,
    nis: (st.nis ?? '').trim(),
    full_name: st.full_name,
    gender: st.gender,
    class_name: st.class_name,
    grade_level: st.grade_level,
    cohort_year: (st.cohort_year ?? '').trim() || inferCohortYear(st.grade_level, st.class_name),
    birth_place_date: st.birth_place_date,
    address: st.address,
    parent_name: st.parent_name,
    parent_phone: st.parent_phone,
    family_condition: st.family_condition,
    is_kip: st.is_kip,
    risk_flag: st.risk_flag,
    status: st.status,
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

  const existingStudents = await listStudents(db);
  const idByKey = new Map<string, number>();
  const studentByKey = new Map<string, Student>();
  for (const st of existingStudents) {
    const k = buildStudentSyncKey(st);
    idByKey.set(k, st.id);
    studentByKey.set(k, st);
  }

  for (const inc of payload.students) {
    const k = buildStudentSyncKey(inc);
    const existing = studentByKey.get(k);
    if (existing) {
      const incTs = normTimestamp(inc.updated_at || inc.created_at);
      const curTs = normTimestamp(existing.updated_at || existing.created_at);
      if (incTs >= curTs) {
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
        await db.execute(
          `UPDATE students SET
            nisn = $1, nis = $2, full_name = $3, gender = $4, class_name = $5, grade_level = $6,
            cohort_year = $7, birth_place_date = $8, address = $9, parent_name = $10,
            parent_phone = $11, family_condition = $12, is_kip = $13, risk_flag = $14,
            status = $15, intervention_status = $16, intervention_updated_at = $17, updated_at = $18
          WHERE id = $19;`,
          [
            inc.nisn.trim(),
            (inc.nis ?? '').trim() || (existing.nis ?? ''),
            inc.full_name.trim(),
            inc.gender,
            inc.class_name.trim(),
            inc.grade_level.trim(),
            inc.cohort_year.trim() || existing.cohort_year || inferCohortYear(inc.grade_level, inc.class_name),
            inc.birth_place_date.trim() || existing.birth_place_date,
            inc.address.trim() || existing.address,
            inc.parent_name.trim() || existing.parent_name,
            inc.parent_phone.trim() || existing.parent_phone,
            inc.family_condition.trim() || existing.family_condition,
            inc.is_kip ? 1 : 0,
            inc.risk_flag ? 1 : 0,
            inc.status,
            nextIntvStatus,
            nextIntvTs,
            incTs || normTimestamp(nowIso()),
            existing.id,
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
          birth_place_date, address, parent_name, parent_phone,
          family_condition, is_kip, risk_flag, status, intervention_status, intervention_updated_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18);`,
        [
          inc.nisn.trim(),
          (inc.nis ?? '').trim(),
          inc.full_name.trim(),
          inc.gender,
          inc.class_name.trim(),
          inc.grade_level.trim(),
          inc.cohort_year.trim() || inferCohortYear(inc.grade_level, inc.class_name),
          inc.birth_place_date.trim(),
          inc.address.trim(),
          inc.parent_name.trim(),
          inc.parent_phone.trim(),
          inc.family_condition.trim(),
          inc.is_kip ? 1 : 0,
          inc.risk_flag ? 1 : 0,
          inc.status,
          incIntvStatus,
          normTimestamp(inc.intervention_updated_at),
          normTimestamp(inc.updated_at || inc.created_at) || normTimestamp(nowIso()),
        ],
      );
      const newId = res.lastInsertId ?? 0;
      idByKey.set(k, newId);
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
    if (existing && normTimestamp(existing.submitted_at) > normTimestamp(r.submitted_at)) {
      skipped += 1;
      continue;
    }
    await db.execute(
      `INSERT INTO akpd_responses (
        academic_year, student_id, package_key, answers_json,
        score_pribadi, score_sosial, score_belajar, score_karier, submitted_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT(academic_year, student_id) DO UPDATE SET
        package_key = excluded.package_key,
        answers_json = excluded.answers_json,
        score_pribadi = excluded.score_pribadi,
        score_sosial = excluded.score_sosial,
        score_belajar = excluded.score_belajar,
        score_karier = excluded.score_karier,
        submitted_at = excluded.submitted_at;`,
      [
        r.academic_year,
        sid,
        r.package_key,
        r.answers_json,
        r.score_pribadi,
        r.score_sosial,
        r.score_belajar,
        r.score_karier,
        normTimestamp(r.submitted_at) || normTimestamp(nowIso()),
      ],
    );
    if (existing) updated += 1;
    else inserted += 1;
  }

  const existingCounseling = await listCounselingRecords(db);
  const counselingSet = new Set(
    existingCounseling.map((c) => `${c.student_id}|${c.session_date}|${c.session_number}|${c.service_type}`),
  );
  for (const c of payload.counselingRecords) {
    const sid = idByKey.get(c.student_key);
    if (!sid) {
      skipped += 1;
      continue;
    }
    const sig = `${sid}|${c.session_date}|${c.session_number}|${c.service_type}`;
    if (counselingSet.has(sig)) {
      skipped += 1;
      continue;
    }
    counselingSet.add(sig);
    await db.execute(
      `INSERT INTO counseling_records (
        student_id, session_date, session_number, service_type, referral_source,
        symptoms, diagnosis, counseling_approach, summary, follow_up_plan, next_session_date
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11);`,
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
      ],
    );
    inserted += 1;
  }

  const existingBehavior = await listBehaviorLogs(db);
  const behaviorSet = new Set(
    existingBehavior.map((b) => `${b.student_id}|${b.log_date}|${b.category}|${b.description.trim().toLowerCase()}`),
  );
  for (const b of payload.behaviorLogs) {
    const sid = idByKey.get(b.student_key);
    if (!sid) {
      skipped += 1;
      continue;
    }
    const sig = `${sid}|${b.log_date}|${b.category}|${b.description.trim().toLowerCase()}`;
    if (behaviorSet.has(sig)) {
      skipped += 1;
      continue;
    }
    behaviorSet.add(sig);
    await db.execute(
      `INSERT INTO behavior_logs (student_id, log_date, category, description, points, action_taken)
       VALUES ($1,$2,$3,$4,$5,$6);`,
      [sid, b.log_date, b.category, b.description, b.points, b.action_taken],
    );
    inserted += 1;
  }

  const existingVisits = await listHomeVisits(db);
  const visitSet = new Set(
    existingVisits.map((h) => `${h.student_id}|${h.visit_date}|${h.attendees.trim().toLowerCase()}`),
  );
  for (const h of payload.homeVisits) {
    const sid = idByKey.get(h.student_key);
    if (!sid) {
      skipped += 1;
      continue;
    }
    const sig = `${sid}|${h.visit_date}|${h.attendees.trim().toLowerCase()}`;
    if (visitSet.has(sig)) {
      skipped += 1;
      continue;
    }
    visitSet.add(sig);
    await db.execute(
      `INSERT INTO home_visits (student_id, visit_date, attendees, family_condition, findings, agreement, photo_path)
       VALUES ($1,$2,$3,$4,$5,$6,$7);`,
      [sid, h.visit_date, h.attendees, h.family_condition, h.findings, h.agreement, h.photo_path],
    );
    inserted += 1;
  }

  const existingOthers = await db.select<OtherAssessment[]>('SELECT * FROM other_assessments;');
  const otherSet = new Set(
    existingOthers.map((o) => `${o.student_id}|${o.assessment_type}|${o.taken_at}`),
  );
  for (const o of payload.otherAssessments) {
    const sid = idByKey.get(o.student_key);
    if (!sid) {
      skipped += 1;
      continue;
    }
    const sig = `${sid}|${o.assessment_type}|${o.taken_at}`;
    if (otherSet.has(sig)) {
      skipped += 1;
      continue;
    }
    otherSet.add(sig);
    await db.execute(
      `INSERT INTO other_assessments (student_id, assessment_type, result_summary, detail_json, taken_at)
       VALUES ($1,$2,$3,$4,$5);`,
      [sid, o.assessment_type, o.result_summary, o.detail_json, o.taken_at],
    );
    inserted += 1;
  }

  const existingLetters = await listGeneratedLetters(db);
  const letterSet = new Set(existingLetters.map((l) => `${l.letter_number.trim()}|${l.issue_date}`));
  for (const l of payload.generatedLetters) {
    const sig = `${l.letter_number.trim()}|${l.issue_date}`;
    if (letterSet.has(sig)) {
      skipped += 1;
      continue;
    }
    letterSet.add(sig);
    const sid = l.student_key ? (idByKey.get(l.student_key) ?? null) : null;
    await db.execute(
      `INSERT INTO generated_letters (letter_number, letter_type, student_id, issue_date, content_json)
       VALUES ($1,$2,$3,$4,$5);`,
      [l.letter_number, l.letter_type, sid, l.issue_date, l.content_json],
    );
    inserted += 1;
  }

  return { inserted, updated, skipped };
}

export function loadWifiSyncState(): WifiSyncLocalState {
  const fallback: WifiSyncLocalState = {
    deviceId: `dev-${Math.random().toString(36).slice(2, 10)}`,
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

export async function runWifiSyncExchange(
  db: SqlExecutor,
  peerUrl: string,
  state: WifiSyncLocalState,
): Promise<{ summary: SyncExchangeSummary; nextState: WifiSyncLocalState }> {
  let transientPayload: SyncDeltaPayload | null = null;
  try {
    transientPayload = await buildSyncDelta(db, state.lastSyncAt, state.deviceId);
    const pushedCount =
      transientPayload.students.length +
      transientPayload.akpdResponses.length +
      transientPayload.counselingRecords.length +
      transientPayload.behaviorLogs.length +
      transientPayload.homeVisits.length +
      transientPayload.otherAssessments.length +
      transientPayload.generatedLetters.length;

    if (!isTauriRuntime()) {
      throw new Error('Pertukaran sinkronisasi Wi-Fi antar laptop hanya tersedia pada aplikasi desktop SI Guru BK.');
    }

    const encodedSize = JSON.stringify(transientPayload).length;
    const responseJson = await invoke<string>('lan_sync_exchange', {
      peerUrl: peerUrl.trim(),
      deltaJson: JSON.stringify(transientPayload),
    });
    // Bersihkan referensi payload dorongan dari memori segera setelah terkirim.
    transientPayload = null;

    const remoteDelta = JSON.parse(responseJson) as SyncDeltaPayload;
    const merged = await mergeSyncDelta(db, remoteDelta);
    const syncedAt = nowIso().replace('T', ' ').slice(0, 19);
    const summary: SyncExchangeSummary = {
      pushedCount,
      pulledInserted: merged.inserted,
      pulledUpdated: merged.updated,
      pulledSkipped: merged.skipped,
      syncedAt,
      payloadBytes: encodedSize + responseJson.length,
      cacheCleared: true,
    };

    const nextState = appendWifiSyncLog(
      state,
      {
        timestamp: syncedAt,
        direction: 'Peer',
        peerLabel: peerUrl.split('#')[0] || peerUrl,
        pushed: pushedCount,
        pulledInserted: merged.inserted,
        pulledUpdated: merged.updated,
        skipped: merged.skipped,
        status: 'Sukses',
        note: `Pertukaran data aman (${Math.ceil(summary.payloadBytes / 1024)} KB) selesai.`,
      },
      syncedAt,
    );

    return { summary, nextState };
  } finally {
    transientPayload = null;
  }
}
