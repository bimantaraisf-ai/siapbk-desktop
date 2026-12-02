import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime, type SqlExecutor } from '../db/client';
import {
  computeAkpdScores,
  inferCohortYear,
  normalizeClassToken,
  normalizeStudentNameToken,
  resolveStudentMatch,
} from '../lib/bkLogic';
import type {
  AkpdQuestionRow,
  AkpdResponse,
  BehaviorLog,
  CounselingRecord,
  CustomInstrumentItemRow,
  CustomInstrumentRow,
  GeneratedLetter,
  GuestBookEntry,
  HomeVisit,
  OfficialLetterType,
  OtherAssessment,
  PopBkComponent,
  RplDocument,
  RplEvaluation,
  RplSteps,
  RplTrackerStatus,
  SchoolSettings,
  SociometryChoice,
  SociometrySession,
  Student,
  Student360Detail,
  StudentInboxItem,
  StudentInboxStatus,
  StudentInterventionStatus,
} from '../types/models';
import {
  normalizeAkpdJenjang,
  type ByoiInstrumentType,
  type EducationLevel,
  type ServiceComponent,
  type ServiceDomain,
} from '../data/bkInstruments';

export async function getSchoolSettings(db: SqlExecutor): Promise<SchoolSettings> {
  const rows = await db.select<SchoolSettings[]>('SELECT * FROM school_settings WHERE id = 1;');
  if (rows.length === 0) {
    throw new Error('Data identitas sekolah belum disiapkan.');
  }
  return rows[0];
}

export async function updateSchoolSettings(
  db: SqlExecutor,
  data: Omit<SchoolSettings, 'id' | 'pin_hash' | 'letter_counter' | 'updated_at'>,
): Promise<void> {
  await db.execute(
    `UPDATE school_settings SET
      department_name = $1,
      school_name = $2,
      npsn = $3,
      education_level = $4,
      address = $5,
      phone_email = $6,
      logo_base64 = $7,
      principal_name = $8,
      principal_nip = $9,
      coordinator_name = $10,
      counselor_name = $11,
      counselor_nip = $12,
      counselors_json = $13,
      auto_lock_minutes = $14,
      confirm_student_delete = $15,
      hide_sidebar_donation = $16,
      updated_at = datetime('now')
    WHERE id = 1;`,
    [
      data.department_name,
      data.school_name,
      data.npsn,
      data.education_level,
      data.address,
      data.phone_email,
      data.logo_base64,
      data.principal_name,
      data.principal_nip,
      data.coordinator_name,
      data.counselor_name,
      data.counselor_nip,
      data.counselors_json,
      data.auto_lock_minutes,
      data.confirm_student_delete ?? 1,
      data.hide_sidebar_donation ?? 0,
    ],
  );
}

export async function updateConfirmStudentDeletePref(db: SqlExecutor, enabled: boolean): Promise<void> {
  await db.execute(
    `UPDATE school_settings SET confirm_student_delete = $1, updated_at = datetime('now') WHERE id = 1;`,
    [enabled ? 1 : 0],
  );
}

export async function updateHideDonationPref(db: SqlExecutor, hidden: boolean): Promise<void> {
  await db.execute(
    `UPDATE school_settings SET hide_sidebar_donation = $1, updated_at = datetime('now') WHERE id = 1;`,
    [hidden ? 1 : 0],
  );
}

export async function updatePinHash(db: SqlExecutor, pinHash: string): Promise<void> {
  await db.execute(
    `UPDATE school_settings SET pin_hash = $1, updated_at = datetime('now') WHERE id = 1;`,
    [pinHash],
  );
}

export async function listStudents(db: SqlExecutor): Promise<Student[]> {
  return db.select<Student[]>(
    'SELECT * FROM students ORDER BY class_name ASC, full_name ASC;',
  );
}

export async function saveStudent(
  db: SqlExecutor,
  input: Omit<Student, 'id' | 'created_at' | 'updated_at'> & { id?: number },
): Promise<number> {
  const cleanNisn = input.nisn.trim();
  const cleanNis = (input.nis ?? '').trim();
  const cleanClass = input.class_name.trim();
  const cleanGrade = input.grade_level.trim();
  const cohortYear = (input.cohort_year ?? '').trim() || inferCohortYear(cleanGrade, cleanClass);
  if (input.id) {
    await db.execute(
      `UPDATE students SET
        nisn = $1, nis = $2, full_name = $3, gender = $4, class_name = $5, grade_level = $6,
        cohort_year = $7, birth_place_date = $8, address = $9, parent_name = $10, parent_phone = $11,
        family_condition = $12, is_kip = $13, risk_flag = $14, status = $15, updated_at = datetime('now')
      WHERE id = $16;`,
      [
        cleanNisn,
        cleanNis,
        input.full_name.trim(),
        input.gender,
        cleanClass,
        cleanGrade,
        cohortYear,
        input.birth_place_date.trim(),
        input.address.trim(),
        input.parent_name.trim(),
        input.parent_phone.trim(),
        input.family_condition.trim(),
        input.is_kip ? 1 : 0,
        input.risk_flag ? 1 : 0,
        input.status,
        input.id,
      ],
    );
    return input.id;
  }

  const res = await db.execute(
    `INSERT INTO students (
      nisn, nis, full_name, gender, class_name, grade_level, cohort_year,
      birth_place_date, address, parent_name, parent_phone,
      family_condition, is_kip, risk_flag, status, updated_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,datetime('now'));`,
    [
      cleanNisn,
      cleanNis,
      input.full_name.trim(),
      input.gender,
      cleanClass,
      cleanGrade,
      cohortYear,
      input.birth_place_date.trim(),
      input.address.trim(),
      input.parent_name.trim(),
      input.parent_phone.trim(),
      input.family_condition.trim(),
      input.is_kip ? 1 : 0,
      input.risk_flag ? 1 : 0,
      input.status,
    ],
  );
  return res.lastInsertId ?? 0;
}

export async function updateStudentInterventionStatus(
  db: SqlExecutor,
  studentId: number,
  status: StudentInterventionStatus,
): Promise<string> {
  const updatedAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
  await db.execute(
    `UPDATE students
     SET intervention_status = $1,
         intervention_updated_at = $2,
         updated_at = datetime('now')
     WHERE id = $3;`,
    [status, updatedAt, studentId],
  );
  return updatedAt;
}

export async function importStudentsBatch(
  db: SqlExecutor,
  rows: Array<Omit<Student, 'id' | 'created_at' | 'updated_at'>>,
): Promise<{
  inserted: number;
  updated: number;
  skipped: number;
  ambiguousCount: number;
  ambiguousRows: string[];
  duplicateNamesInFile: string[];
}> {
  let inserted = 0;
  let updated = 0;
  let skipped = 0;
  let ambiguousCount = 0;
  const ambiguousRows: string[] = [];

  // Deteksi baris bernama + kelas sama di dalam file impor agar guru BK mendapat peringatan jelas.
  const fileNameClassCount = new Map<string, { label: string; count: number }>();
  for (const r of rows) {
    const fn = r.full_name.trim();
    const cl = r.class_name.trim();
    if (!fn || !cl) continue;
    const key = `${normalizeStudentNameToken(fn)}|${normalizeClassToken(cl)}`;
    const prev = fileNameClassCount.get(key);
    fileNameClassCount.set(key, {
      label: prev?.label ?? `${fn} (${cl})`,
      count: (prev?.count ?? 0) + 1,
    });
  }
  const duplicateNamesInFile = Array.from(fileNameClassCount.values())
    .filter((v) => v.count >= 2)
    .map((v) => `${v.label} ×${v.count}`);

  const workingStudents = await listStudents(db);

  for (const row of rows) {
    const fullName = row.full_name.trim();
    const className = row.class_name.trim();
    if (!fullName || !className) {
      skipped += 1;
      continue;
    }

    const nisn = row.nisn.trim();
    const nis = (row.nis ?? '').trim();
    const resolution = resolveStudentMatch(
      { nisn, nis, fullName, className },
      workingStudents,
      { allowBackfillBlankIds: true },
    );

    if (resolution.kind === 'ambiguous') {
      ambiguousCount += 1;
      skipped += 1;
      if (ambiguousRows.length < 10) {
        ambiguousRows.push(`${fullName} (${className})`);
      }
      continue;
    }

    if (resolution.kind === 'matched') {
      const prev = resolution.student;
      const merged: Omit<Student, 'id' | 'created_at' | 'updated_at'> & { id: number } = {
        ...row,
        id: prev.id,
        nisn: nisn || prev.nisn,
        nis: nis || (prev.nis ?? ''),
        cohort_year: (row.cohort_year ?? '').trim() || prev.cohort_year || inferCohortYear(row.grade_level, className),
        birth_place_date: row.birth_place_date.trim() || prev.birth_place_date,
        address: row.address.trim() || prev.address,
        parent_name: row.parent_name.trim() || prev.parent_name,
        parent_phone: row.parent_phone.trim() || prev.parent_phone,
        family_condition: row.family_condition.trim() || prev.family_condition,
        intervention_status: prev.intervention_status ?? 'none',
        intervention_updated_at: prev.intervention_updated_at ?? '',
      };
      await saveStudent(db, merged);
      const idx = workingStudents.findIndex((s) => s.id === prev.id);
      if (idx >= 0) workingStudents[idx] = { ...prev, ...merged };
      updated += 1;
    } else {
      const newId = await saveStudent(db, row);
      workingStudents.push({ ...row, id: newId });
      inserted += 1;
    }
  }

  return {
    inserted,
    updated,
    skipped,
    ambiguousCount,
    ambiguousRows,
    duplicateNamesInFile,
  };
}

export async function archiveCohortStudents(
  db: SqlExecutor,
  cohortYear: string,
  targetStatus: 'Lulus' | 'Aktif' = 'Lulus',
): Promise<number> {
  const all = await listStudents(db);
  const targets = all.filter((st) => {
    const cohort = (st.cohort_year ?? '').trim() || inferCohortYear(st.grade_level, st.class_name);
    if (cohort !== cohortYear) return false;
    return targetStatus === 'Lulus' ? st.status === 'Aktif' : st.status === 'Lulus';
  });
  for (const st of targets) {
    await db.execute(
      `UPDATE students SET status = $1, updated_at = datetime('now') WHERE id = $2;`,
      [targetStatus, st.id],
    );
  }
  return targets.length;
}

export async function deleteStudent(db: SqlExecutor, studentId: number): Promise<void> {
  // Hapus relasi anak eksplisit karena pool sqlx tidak menjamin PRAGMA foreign_keys per koneksi.
  await db.execute('DELETE FROM akpd_responses WHERE student_id = $1;', [studentId]);
  await db.execute('DELETE FROM other_assessments WHERE student_id = $1;', [studentId]);
  await db.execute('DELETE FROM counseling_records WHERE student_id = $1;', [studentId]);
  await db.execute('DELETE FROM behavior_logs WHERE student_id = $1;', [studentId]);
  await db.execute('DELETE FROM home_visits WHERE student_id = $1;', [studentId]);
  await db.execute('UPDATE guest_book SET related_student_id = NULL WHERE related_student_id = $1;', [studentId]);
  await db.execute('UPDATE generated_letters SET student_id = NULL WHERE student_id = $1;', [studentId]);
  await db.execute('DELETE FROM students WHERE id = $1;', [studentId]);
}

export async function listAkpdQuestions(
  db: SqlExecutor,
  levelOrPackage?: EducationLevel | string,
): Promise<AkpdQuestionRow[]> {
  if (!levelOrPackage || levelOrPackage === 'ALL') {
    return db.select<AkpdQuestionRow[]>(
      'SELECT * FROM akpd_questions ORDER BY package_key ASC, item_number ASC;',
    );
  }
  if (levelOrPackage.includes('-')) {
    return db.select<AkpdQuestionRow[]>(
      'SELECT * FROM akpd_questions WHERE package_key = $1 ORDER BY item_number ASC;',
      [levelOrPackage],
    );
  }
  return db.select<AkpdQuestionRow[]>(
    `SELECT * FROM akpd_questions WHERE level = 'ALL' OR level = $1 ORDER BY package_key ASC, item_number ASC;`,
    [normalizeAkpdJenjang(levelOrPackage)],
  );
}

export async function listAkpdResponses(db: SqlExecutor, academicYear?: string): Promise<AkpdResponse[]> {
  if (academicYear) {
    return db.select<AkpdResponse[]>(
      'SELECT * FROM akpd_responses WHERE academic_year = $1 ORDER BY submitted_at DESC;',
      [academicYear],
    );
  }
  return db.select<AkpdResponse[]>('SELECT * FROM akpd_responses ORDER BY submitted_at DESC;');
}

export async function saveAkpdResponse(
  db: SqlExecutor,
  params: {
    academic_year: string;
    student_id: number;
    package_key?: string;
    answerIds: string[];
    questions: AkpdQuestionRow[];
  },
): Promise<void> {
  const uniqueIds = Array.from(new Set(params.answerIds));
  const scores = computeAkpdScores(uniqueIds, params.questions);
  const pkgKey =
    params.package_key ??
    params.questions.find((q) => uniqueIds.includes(q.id))?.package_key ??
    params.questions[0]?.package_key ??
    '';
  await db.execute(
    `INSERT INTO akpd_responses (
      academic_year, student_id, package_key, answers_json,
      score_pribadi, score_sosial, score_belajar, score_karier, submitted_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, datetime('now'))
    ON CONFLICT(academic_year, student_id) DO UPDATE SET
      package_key = excluded.package_key,
      answers_json = excluded.answers_json,
      score_pribadi = excluded.score_pribadi,
      score_sosial = excluded.score_sosial,
      score_belajar = excluded.score_belajar,
      score_karier = excluded.score_karier,
      submitted_at = datetime('now');`,
    [
      params.academic_year,
      params.student_id,
      pkgKey,
      JSON.stringify(uniqueIds),
      scores.pribadi,
      scores.sosial,
      scores.belajar,
      scores.karier,
    ],
  );
}

export async function listSociometrySessions(db: SqlExecutor): Promise<SociometrySession[]> {
  return db.select<SociometrySession[]>(
    'SELECT * FROM sociometry_sessions ORDER BY created_at DESC, id DESC;',
  );
}

export async function createSociometrySession(
  db: SqlExecutor,
  input: {
    academic_year: string;
    class_name: string;
    criteria_question: string;
    max_choices: number;
    weighting_mode?: 'equal' | 'rank';
    negative_enabled?: boolean;
    negative_criteria?: string;
    max_negative?: number;
  },
): Promise<number> {
  const res = await db.execute(
    `INSERT INTO sociometry_sessions (
      academic_year, class_name, criteria_question, max_choices,
      weighting_mode, negative_enabled, negative_criteria, max_negative, choices_json
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '[]');`,
    [
      input.academic_year,
      input.class_name,
      input.criteria_question,
      Math.max(1, Math.min(3, input.max_choices)),
      input.weighting_mode ?? 'equal',
      input.negative_enabled ? 1 : 0,
      input.negative_criteria?.trim() ?? '',
      Math.max(1, Math.min(2, input.max_negative ?? 1)),
    ],
  );
  return res.lastInsertId ?? 0;
}

export async function updateSociometrySessionConfig(
  db: SqlExecutor,
  sessionId: number,
  config: {
    criteria_question: string;
    max_choices: number;
    weighting_mode: 'equal' | 'rank';
    negative_enabled: boolean;
    negative_criteria: string;
    max_negative: number;
  },
): Promise<void> {
  await db.execute(
    `UPDATE sociometry_sessions SET
      criteria_question = $1,
      max_choices = $2,
      weighting_mode = $3,
      negative_enabled = $4,
      negative_criteria = $5,
      max_negative = $6
     WHERE id = $7;`,
    [
      config.criteria_question,
      Math.max(1, Math.min(3, config.max_choices)),
      config.weighting_mode,
      config.negative_enabled ? 1 : 0,
      config.negative_criteria.trim(),
      Math.max(1, Math.min(2, config.max_negative)),
      sessionId,
    ],
  );
}

export async function updateSociometryChoices(
  db: SqlExecutor,
  sessionId: number,
  choices: SociometryChoice[],
): Promise<void> {
  await db.execute('UPDATE sociometry_sessions SET choices_json = $1 WHERE id = $2;', [
    JSON.stringify(choices),
    sessionId,
  ]);
}

export async function deleteSociometrySession(db: SqlExecutor, sessionId: number): Promise<void> {
  await db.execute('DELETE FROM sociometry_sessions WHERE id = $1;', [sessionId]);
}

export async function listOtherAssessments(
  db: SqlExecutor,
  studentId?: number,
): Promise<OtherAssessment[]> {
  if (studentId) {
    return db.select<OtherAssessment[]>(
      'SELECT * FROM other_assessments WHERE student_id = $1 ORDER BY taken_at DESC, id DESC;',
      [studentId],
    );
  }
  return db.select<OtherAssessment[]>(
    'SELECT * FROM other_assessments ORDER BY taken_at DESC, id DESC;',
  );
}

export async function saveOtherAssessment(
  db: SqlExecutor,
  input: {
    student_id: number;
    assessment_type: ByoiInstrumentType;
    result_summary: string;
    detail: unknown;
    taken_at?: string;
  },
): Promise<number> {
  const cleanDate = (input.taken_at ?? '').trim();
  const res = cleanDate
    ? await db.execute(
        `INSERT INTO other_assessments (student_id, assessment_type, result_summary, detail_json, taken_at)
         VALUES ($1, $2, $3, $4, $5);`,
        [
          input.student_id,
          input.assessment_type,
          input.result_summary,
          JSON.stringify(input.detail),
          cleanDate.length === 10 ? `${cleanDate} 08:00:00` : cleanDate,
        ],
      )
    : await db.execute(
        `INSERT INTO other_assessments (student_id, assessment_type, result_summary, detail_json)
         VALUES ($1, $2, $3, $4);`,
        [input.student_id, input.assessment_type, input.result_summary, JSON.stringify(input.detail)],
      );
  return res.lastInsertId ?? 0;
}

export async function listCustomInstruments(
  db: SqlExecutor,
  instrumentType?: ByoiInstrumentType,
): Promise<CustomInstrumentRow[]> {
  if (instrumentType) {
    return db.select<CustomInstrumentRow[]>(
      'SELECT * FROM custom_instruments WHERE instrument_type = $1 ORDER BY is_active DESC, updated_at DESC;',
      [instrumentType],
    );
  }
  return db.select<CustomInstrumentRow[]>(
    'SELECT * FROM custom_instruments ORDER BY instrument_type ASC, is_active DESC, updated_at DESC;',
  );
}

export async function listCustomInstrumentItems(
  db: SqlExecutor,
  instrumentId?: string,
): Promise<CustomInstrumentItemRow[]> {
  if (instrumentId) {
    return db.select<CustomInstrumentItemRow[]>(
      'SELECT * FROM custom_instrument_items WHERE instrument_id = $1 ORDER BY item_number ASC;',
      [instrumentId],
    );
  }
  return db.select<CustomInstrumentItemRow[]>(
    'SELECT * FROM custom_instrument_items ORDER BY instrument_id ASC, item_number ASC;',
  );
}

export async function saveCustomInstrumentWithItems(
  db: SqlExecutor,
  instrument: {
    id: string;
    instrument_type: ByoiInstrumentType;
    title: string;
    mode: 'FULL' | 'LJD';
    scale_mode: string;
    open_questions?: string[];
  },
  items: Omit<CustomInstrumentItemRow, 'instrument_id'>[],
): Promise<void> {
  await db.execute(
    'UPDATE custom_instruments SET is_active = 0 WHERE instrument_type = $1;',
    [instrument.instrument_type],
  );

  await db.execute(
    `INSERT INTO custom_instruments (
      id, instrument_type, title, mode, scale_mode, is_active, item_count, open_questions_json, updated_at
    ) VALUES ($1, $2, $3, $4, $5, 1, $6, $7, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      instrument_type = excluded.instrument_type,
      title = excluded.title,
      mode = excluded.mode,
      scale_mode = excluded.scale_mode,
      is_active = 1,
      item_count = excluded.item_count,
      open_questions_json = excluded.open_questions_json,
      updated_at = datetime('now');`,
    [
      instrument.id,
      instrument.instrument_type,
      instrument.title.trim(),
      instrument.mode,
      instrument.scale_mode,
      items.length,
      JSON.stringify(instrument.open_questions ?? []),
    ],
  );

  await db.execute('DELETE FROM custom_instrument_items WHERE instrument_id = $1;', [instrument.id]);

  const CHUNK = 50;
  for (let i = 0; i < items.length; i += CHUNK) {
    const slice = items.slice(i, i + CHUNK);
    const valuesSql: string[] = [];
    const binds: unknown[] = [];
    let p = 1;
    for (const item of slice) {
      valuesSql.push(`($${p},$${p + 1},$${p + 2},$${p + 3},$${p + 4},$${p + 5},$${p + 6},$${p + 7},$${p + 8},$${p + 9})`);
      binds.push(
        item.id,
        instrument.id,
        item.item_number,
        item.domain_code,
        item.domain_label,
        item.statement,
        item.scoring_direction,
        item.option_a_label,
        item.option_b_label,
        item.option_c_label,
      );
      p += 10;
    }
    await db.execute(
      `INSERT INTO custom_instrument_items (
        id, instrument_id, item_number, domain_code, domain_label,
        statement, scoring_direction, option_a_label, option_b_label, option_c_label
      ) VALUES ${valuesSql.join(', ')};`,
      binds,
    );
  }
}

export async function activateCustomInstrument(
  db: SqlExecutor,
  instrumentId: string,
  instrumentType: ByoiInstrumentType,
): Promise<void> {
  await db.execute('UPDATE custom_instruments SET is_active = 0 WHERE instrument_type = $1;', [
    instrumentType,
  ]);
  await db.execute(
    `UPDATE custom_instruments SET is_active = 1, updated_at = datetime('now') WHERE id = $1;`,
    [instrumentId],
  );
}

export async function deleteCustomInstrument(db: SqlExecutor, instrumentId: string): Promise<void> {
  await db.execute('DELETE FROM custom_instrument_items WHERE instrument_id = $1;', [instrumentId]);
  await db.execute('DELETE FROM custom_instruments WHERE id = $1;', [instrumentId]);
}

export function toPopBkComponent(raw: string): PopBkComponent {
  const lower = raw.trim().toLowerCase();
  if (lower.includes('perencanaan') || lower.includes('peminatan')) {
    return 'Peminatan & Perencanaan Individual';
  }
  if (lower.includes('responsif')) return 'Layanan Responsif';
  if (lower.includes('dukungan')) return 'Dukungan Sistem';
  return 'Layanan Dasar';
}

function toLegacyEvalStatus(status: RplTrackerStatus): RplEvaluation['status'] {
  if (status === 'terlaksana') return 'Terlaksana';
  if (status === 'tertunda') return 'Perlu Perbaikan';
  return 'Direncanakan';
}

export async function listRplDocuments(db: SqlExecutor): Promise<RplDocument[]> {
  return db.select<RplDocument[]>('SELECT * FROM rpl_documents ORDER BY created_at DESC, id DESC;');
}

export async function saveRplDocument(
  db: SqlExecutor,
  input: {
    id?: number;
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
    steps: RplSteps;
    lkpd_text: string;
    evaluation: RplEvaluation;
    status?: RplTrackerStatus;
    tanggal_rencana?: string | null;
    waktu_mulai?: string | null;
    waktu_selesai?: string | null;
    tanggal_realisasi?: string | null;
    catatan_evaluasi?: string | null;
  },
): Promise<number> {
  const komponenPop = toPopBkComponent(input.komponen_pop || input.service_component);
  const planDate = (input.tanggal_rencana ?? '').trim() || null;
  const startTime = (input.waktu_mulai ?? '').trim() || null;
  const endTime = (input.waktu_selesai ?? '').trim() || null;
  const realizedDate = (input.tanggal_realisasi ?? '').trim() || null;
  const status: RplTrackerStatus =
    input.status ??
    (input.evaluation.status === 'Terlaksana'
      ? 'terlaksana'
      : input.evaluation.status === 'Perlu Perbaikan'
        ? 'tertunda'
        : planDate
          ? 'terjadwal'
          : 'draft');
  const catatanEvaluasi =
    (input.catatan_evaluasi ?? '').trim() ||
    (input.evaluation.revisionNote ?? '').trim() ||
    null;
  const syncedEval: RplEvaluation = {
    ...input.evaluation,
    status: toLegacyEvalStatus(status),
    revisionNote: catatanEvaluasi ?? input.evaluation.revisionNote ?? '',
  };

  if (input.id) {
    await db.execute(
      `UPDATE rpl_documents SET
        academic_year = $1, semester = $2, target_class = $3, service_component = $4,
        komponen_pop = $5, service_domain = $6, topic = $7, skkpd_goal = $8, purpose = $9,
        method = $10, media = $11, steps_json = $12, lkpd_text = $13, evaluation_json = $14,
        status = $15, tanggal_rencana = $16, waktu_mulai = $17, waktu_selesai = $18,
        tanggal_realisasi = $19, catatan_evaluasi = $20, last_synced_at = ''
      WHERE id = $21;`,
      [
        input.academic_year,
        input.semester,
        input.target_class,
        input.service_component,
        komponenPop,
        input.service_domain,
        input.topic,
        input.skkpd_goal,
        input.purpose,
        input.method,
        input.media,
        JSON.stringify(input.steps),
        input.lkpd_text,
        JSON.stringify(syncedEval),
        status,
        planDate,
        startTime,
        endTime,
        realizedDate,
        catatanEvaluasi,
        input.id,
      ],
    );
    return input.id;
  }

  const res = await db.execute(
    `INSERT INTO rpl_documents (
      academic_year, semester, target_class, service_component, komponen_pop, service_domain,
      topic, skkpd_goal, purpose, method, media, steps_json, lkpd_text, evaluation_json,
      status, tanggal_rencana, waktu_mulai, waktu_selesai, tanggal_realisasi, catatan_evaluasi
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20);`,
    [
      input.academic_year,
      input.semester,
      input.target_class,
      input.service_component,
      komponenPop,
      input.service_domain,
      input.topic,
      input.skkpd_goal,
      input.purpose,
      input.method,
      input.media,
      JSON.stringify(input.steps),
      input.lkpd_text,
      JSON.stringify(syncedEval),
      status,
      planDate,
      startTime,
      endTime,
      realizedDate,
      catatanEvaluasi,
    ],
  );
  return res.lastInsertId ?? 0;
}

export async function deleteRplDocument(db: SqlExecutor, id: number): Promise<void> {
  await db.execute('DELETE FROM rpl_documents WHERE id = $1;', [id]);
}

export async function getStudent360Detail(db: SqlExecutor, studentId: number): Promise<Student360Detail> {
  const [
    studentRows,
    akpdResponses,
    otherAssessments,
    counselingRecords,
    behaviorLogs,
    homeVisits,
    generatedLetters,
    guestBookEntries,
    allSociometrySessions,
  ] = await Promise.all([
    db.select<Student[]>('SELECT * FROM students WHERE id = $1;', [studentId]),
    db.select<AkpdResponse[]>(
      'SELECT * FROM akpd_responses WHERE student_id = $1 ORDER BY submitted_at DESC;',
      [studentId],
    ),
    db.select<OtherAssessment[]>(
      'SELECT * FROM other_assessments WHERE student_id = $1 ORDER BY taken_at DESC;',
      [studentId],
    ),
    db.select<CounselingRecord[]>(
      'SELECT * FROM counseling_records WHERE student_id = $1 ORDER BY session_date DESC, id DESC;',
      [studentId],
    ),
    db.select<BehaviorLog[]>(
      'SELECT * FROM behavior_logs WHERE student_id = $1 ORDER BY log_date DESC, id DESC;',
      [studentId],
    ),
    db.select<HomeVisit[]>(
      'SELECT * FROM home_visits WHERE student_id = $1 ORDER BY visit_date DESC, id DESC;',
      [studentId],
    ),
    db.select<GeneratedLetter[]>(
      'SELECT * FROM generated_letters WHERE student_id = $1 ORDER BY issue_date DESC, id DESC;',
      [studentId],
    ),
    db.select<GuestBookEntry[]>(
      'SELECT * FROM guest_book WHERE related_student_id = $1 ORDER BY visit_date DESC, id DESC;',
      [studentId],
    ),
    db.select<SociometrySession[]>(
      'SELECT * FROM sociometry_sessions ORDER BY created_at DESC, id DESC;',
    ),
  ]);

  const student = studentRows[0] ?? null;
  const studentClassLower = student?.class_name.trim().toLowerCase() ?? '';
  const sociometrySessions = studentClassLower
    ? allSociometrySessions.filter((s) => s.class_name.trim().toLowerCase() === studentClassLower)
    : [];

  return {
    student,
    akpdResponses,
    otherAssessments,
    counselingRecords,
    behaviorLogs,
    homeVisits,
    generatedLetters,
    guestBookEntries,
    sociometrySessions,
  };
}

// ==================== MODUL 5: LAYANAN, INBOX, PERILAKU, HOME VISIT, BUKU TAMU ====================

export async function listCounselingRecords(db: SqlExecutor): Promise<CounselingRecord[]> {
  return db.select<CounselingRecord[]>(
    'SELECT * FROM counseling_records ORDER BY session_date DESC, id DESC;',
  );
}

export async function saveCounselingRecord(
  db: SqlExecutor,
  input: Omit<CounselingRecord, 'id'> & { id?: number },
): Promise<number> {
  if (input.id) {
    await db.execute(
      `UPDATE counseling_records SET
        student_id = $1, session_date = $2, session_number = $3, service_type = $4,
        referral_source = $5, symptoms = $6, diagnosis = $7, counseling_approach = $8,
        summary = $9, follow_up_plan = $10, next_session_date = $11, updated_at = datetime('now')
      WHERE id = $12;`,
      [
        input.student_id,
        input.session_date,
        input.session_number,
        input.service_type,
        input.referral_source,
        input.symptoms,
        input.diagnosis,
        input.counseling_approach,
        input.summary,
        input.follow_up_plan,
        input.next_session_date,
        input.id,
      ],
    );
    return input.id;
  }
  const res = await db.execute(
    `INSERT INTO counseling_records (
      student_id, session_date, session_number, service_type, referral_source,
      symptoms, diagnosis, counseling_approach, summary, follow_up_plan, next_session_date, updated_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,datetime('now'));`,
    [
      input.student_id,
      input.session_date,
      input.session_number,
      input.service_type,
      input.referral_source,
      input.symptoms,
      input.diagnosis,
      input.counseling_approach,
      input.summary,
      input.follow_up_plan,
      input.next_session_date,
    ],
  );
  return res.lastInsertId ?? 0;
}

export async function deleteCounselingRecord(db: SqlExecutor, id: number): Promise<void> {
  await db.execute('DELETE FROM counseling_records WHERE id = $1;', [id]);
}

export async function listStudentInbox(db: SqlExecutor): Promise<StudentInboxItem[]> {
  return db.select<StudentInboxItem[]>(
    'SELECT * FROM student_inbox ORDER BY created_at DESC, id DESC;',
  );
}

export async function createStudentInboxItem(
  db: SqlExecutor,
  input: Omit<StudentInboxItem, 'id' | 'status' | 'created_at'>,
): Promise<number> {
  const res = await db.execute(
    `INSERT INTO student_inbox (
      student_name, class_name, nisn, nis, category, message, urgency, contact, reported_at, preferred_time, status, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'Baru', datetime('now'));`,
    [
      input.student_name.trim(),
      input.class_name.trim(),
      (input.nisn ?? '').trim(),
      (input.nis ?? '').trim(),
      input.category.trim(),
      input.message.trim(),
      input.urgency ?? 'Sedang',
      (input.contact ?? '').trim(),
      (input.reported_at ?? '').trim(),
      input.preferred_time.trim(),
    ],
  );
  return res.lastInsertId ?? 0;
}

export async function importStudentInboxBatch(
  db: SqlExecutor,
  parsed: {
    rows: Array<{
      reported_at?: string;
      nisn?: string;
      nis?: string;
      student_name: string;
      class_name: string;
      category: string;
      message: string;
      urgency?: StudentInboxItem['urgency'];
      contact?: string;
      preferred_time: string;
    }>;
    skippedEmpty?: number;
    unmatchedCount?: number;
    unmatchedSamples?: string[];
    ambiguousCount?: number;
    ambiguousSamples?: string[];
    duplicateNameClassNames?: string[];
  },
): Promise<{
  inserted: number;
  duplicates: number;
  skippedEmpty: number;
  unmatchedCount: number;
  unmatchedSamples: string[];
  ambiguousCount: number;
  ambiguousSamples: string[];
  duplicateNameClassNames: string[];
}> {
  const existing = await listStudentInbox(db);
  const norm = (v: string | undefined) => (v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const buildSig = (item: {
    student_name: string;
    class_name: string;
    nisn?: string;
    nis?: string;
    category: string;
    message: string;
    reported_at?: string;
  }) =>
    [
      norm(item.nisn),
      norm(item.nis),
      norm(item.student_name),
      norm(item.class_name),
      norm(item.category),
      norm(item.message),
      (item.reported_at ?? '').trim().slice(0, 10),
    ].join('|');

  const seen = new Set(existing.map(buildSig));
  let inserted = 0;
  let duplicates = 0;

  for (const row of parsed.rows) {
    const sig = buildSig(row);
    if (seen.has(sig)) {
      duplicates += 1;
      continue;
    }
    seen.add(sig);
    await createStudentInboxItem(db, {
      student_name: row.student_name,
      class_name: row.class_name,
      nisn: row.nisn ?? '',
      nis: row.nis ?? '',
      category: row.category,
      message: row.message,
      urgency: row.urgency ?? 'Sedang',
      contact: row.contact ?? '',
      reported_at: row.reported_at ?? '',
      preferred_time: row.preferred_time,
    });
    inserted += 1;
  }

  return {
    inserted,
    duplicates,
    skippedEmpty: parsed.skippedEmpty ?? 0,
    unmatchedCount: parsed.unmatchedCount ?? 0,
    unmatchedSamples: parsed.unmatchedSamples ?? [],
    ambiguousCount: parsed.ambiguousCount ?? 0,
    ambiguousSamples: parsed.ambiguousSamples ?? [],
    duplicateNameClassNames: parsed.duplicateNameClassNames ?? [],
  };
}

export async function updateStudentInboxStatus(
  db: SqlExecutor,
  id: number,
  status: StudentInboxStatus,
): Promise<void> {
  await db.execute("UPDATE student_inbox SET status = $1, updated_at = datetime('now') WHERE id = $2;", [
    status,
    id,
  ]);
}

export async function deleteStudentInboxItem(db: SqlExecutor, id: number): Promise<void> {
  await db.execute('DELETE FROM student_inbox WHERE id = $1;', [id]);
}

export async function listBehaviorLogs(db: SqlExecutor): Promise<BehaviorLog[]> {
  return db.select<BehaviorLog[]>('SELECT * FROM behavior_logs ORDER BY log_date DESC, id DESC;');
}

export async function saveBehaviorLog(
  db: SqlExecutor,
  input: Omit<BehaviorLog, 'id'>,
): Promise<number> {
  const res = await db.execute(
    `INSERT INTO behavior_logs (student_id, log_date, category, description, points, action_taken, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, datetime('now'));`,
    [input.student_id, input.log_date, input.category, input.description, input.points, input.action_taken],
  );
  return res.lastInsertId ?? 0;
}

export async function deleteBehaviorLog(db: SqlExecutor, id: number): Promise<void> {
  await db.execute('DELETE FROM behavior_logs WHERE id = $1;', [id]);
}

export async function listHomeVisits(db: SqlExecutor): Promise<HomeVisit[]> {
  return db.select<HomeVisit[]>('SELECT * FROM home_visits ORDER BY visit_date DESC, id DESC;');
}

export async function saveHomeVisit(
  db: SqlExecutor,
  input: Omit<HomeVisit, 'id'>,
): Promise<number> {
  const res = await db.execute(
    `INSERT INTO home_visits (student_id, visit_date, attendees, family_condition, findings, agreement, photo_path, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, datetime('now'));`,
    [
      input.student_id,
      input.visit_date,
      input.attendees,
      input.family_condition,
      input.findings,
      input.agreement,
      input.photo_path,
    ],
  );
  return res.lastInsertId ?? 0;
}

export async function deleteHomeVisit(db: SqlExecutor, id: number): Promise<void> {
  await db.execute('DELETE FROM home_visits WHERE id = $1;', [id]);
}

export async function listGuestBook(db: SqlExecutor): Promise<GuestBookEntry[]> {
  return db.select<GuestBookEntry[]>('SELECT * FROM guest_book ORDER BY visit_date DESC, id DESC;');
}

export async function saveGuestBookEntry(
  db: SqlExecutor,
  input: Omit<GuestBookEntry, 'id'>,
): Promise<number> {
  const res = await db.execute(
    `INSERT INTO guest_book (visit_date, visitor_name, visitor_role, related_student_id, purpose, follow_up, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, datetime('now'));`,
    [
      input.visit_date,
      input.visitor_name,
      input.visitor_role,
      input.related_student_id,
      input.purpose,
      input.follow_up,
    ],
  );
  return res.lastInsertId ?? 0;
}

export async function deleteGuestBookEntry(db: SqlExecutor, id: number): Promise<void> {
  await db.execute('DELETE FROM guest_book WHERE id = $1;', [id]);
}

// ==================== MODUL 6: PERSURATAN RESMI ====================

export async function listGeneratedLetters(db: SqlExecutor): Promise<GeneratedLetter[]> {
  return db.select<GeneratedLetter[]>(
    'SELECT * FROM generated_letters ORDER BY issue_date DESC, id DESC;',
  );
}

export async function createGeneratedLetter(
  db: SqlExecutor,
  input: {
    letter_number: string;
    letter_type: OfficialLetterType;
    student_id: number | null;
    issue_date: string;
    content_json: string;
    nextCounter: number;
  },
): Promise<number> {
  await db.execute(
    `UPDATE school_settings SET letter_counter = $1, updated_at = datetime('now') WHERE id = 1;`,
    [input.nextCounter],
  );
  const res = await db.execute(
    `INSERT INTO generated_letters (letter_number, letter_type, student_id, issue_date, content_json, updated_at)
     VALUES ($1, $2, $3, $4, $5, datetime('now'));`,
    [input.letter_number, input.letter_type, input.student_id, input.issue_date, input.content_json],
  );
  return res.lastInsertId ?? 0;
}

export async function deleteGeneratedLetter(db: SqlExecutor, id: number): Promise<void> {
  await db.execute('DELETE FROM generated_letters WHERE id = $1;', [id]);
}

const BACKUP_TABLES = [
  'school_settings',
  'students',
  'akpd_questions',
  'akpd_responses',
  'sociometry_sessions',
  'other_assessments',
  'custom_instruments',
  'custom_instrument_items',
  'rpl_documents',
  'counseling_records',
  'student_inbox',
  'behavior_logs',
  'home_visits',
  'guest_book',
  'generated_letters',
  'calendar_events',
  'calendar_integrations',
] as const;

export type BackupSnapshot = {
  exportedAt: string;
  appVersion: string;
  tables: Record<(typeof BACKUP_TABLES)[number], Record<string, unknown>[]>;
};

export async function exportAllTables(db: SqlExecutor): Promise<BackupSnapshot> {
  const tables = {} as BackupSnapshot['tables'];
  for (const table of BACKUP_TABLES) {
    tables[table] = await db.select<Record<string, unknown>[]>(`SELECT * FROM ${table};`);
  }
  return {
    exportedAt: new Date().toISOString(),
    appVersion: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.2.1',
    tables,
  };
}

const BACKUP_TABLE_COLUMNS: Record<(typeof BACKUP_TABLES)[number], ReadonlySet<string>> = {
  school_settings: new Set([
    'id', 'department_name', 'school_name', 'npsn', 'education_level', 'address',
    'phone_email', 'logo_base64', 'principal_name', 'principal_nip', 'coordinator_name',
    'counselor_name', 'counselor_nip', 'counselors_json', 'pin_hash',
    'auto_lock_minutes', 'letter_counter', 'confirm_student_delete',
    'hide_sidebar_donation', 'updated_at',
  ]),
  students: new Set([
    'id', 'nisn', 'nis', 'full_name', 'gender', 'class_name', 'grade_level',
    'cohort_year', 'birth_place_date', 'address', 'parent_name', 'parent_phone',
    'family_condition', 'is_kip', 'risk_flag', 'status', 'intervention_status',
    'intervention_updated_at', 'synced_at', 'created_at', 'updated_at',
  ]),
  akpd_questions: new Set([
    'id', 'package_key', 'level', 'grade_level', 'domain', 'item_number',
    'statement', 'skkpd_aspect', 'default_rpl_topic', 'recommended_component', 'is_critical',
  ]),
  akpd_responses: new Set([
    'id', 'academic_year', 'student_id', 'package_key', 'answers_json',
    'score_pribadi', 'score_sosial', 'score_belajar', 'score_karier', 'submitted_at', 'synced_at',
  ]),
  sociometry_sessions: new Set([
    'id', 'academic_year', 'class_name', 'criteria_question', 'max_choices',
    'weighting_mode', 'negative_enabled', 'negative_criteria', 'max_negative',
    'choices_json', 'synced_at', 'created_at',
  ]),
  other_assessments: new Set([
    'id', 'student_id', 'assessment_type', 'result_summary', 'detail_json', 'taken_at', 'synced_at',
  ]),
  custom_instruments: new Set([
    'id', 'instrument_type', 'title', 'mode', 'scale_mode', 'is_active',
    'item_count', 'open_questions_json', 'updated_at',
  ]),
  custom_instrument_items: new Set([
    'id', 'instrument_id', 'item_number', 'domain_code', 'domain_label',
    'statement', 'scoring_direction', 'option_a_label', 'option_b_label', 'option_c_label',
  ]),
  rpl_documents: new Set([
    'id', 'academic_year', 'semester', 'target_class', 'service_component',
    'komponen_pop', 'service_domain', 'topic', 'skkpd_goal', 'purpose',
    'method', 'media', 'steps_json', 'lkpd_text', 'evaluation_json', 'status',
    'tanggal_rencana', 'waktu_mulai', 'waktu_selesai', 'tanggal_realisasi',
    'catatan_evaluasi', 'google_event_id', 'last_synced_at', 'created_at',
  ]),
  counseling_records: new Set([
    'id', 'student_id', 'session_date', 'session_number', 'service_type',
    'referral_source', 'symptoms', 'diagnosis', 'counseling_approach', 'summary',
    'follow_up_plan', 'next_session_date', 'synced_at', 'updated_at',
  ]),
  student_inbox: new Set([
    'id', 'student_name', 'class_name', 'nisn', 'nis', 'category', 'message',
    'urgency', 'contact', 'reported_at', 'preferred_time', 'status', 'synced_at',
    'created_at', 'updated_at',
  ]),
  behavior_logs: new Set([
    'id', 'student_id', 'log_date', 'category', 'description', 'points',
    'action_taken', 'synced_at', 'updated_at',
  ]),
  home_visits: new Set([
    'id', 'student_id', 'visit_date', 'attendees', 'family_condition',
    'findings', 'agreement', 'photo_path', 'synced_at', 'updated_at',
  ]),
  guest_book: new Set([
    'id', 'visit_date', 'visitor_name', 'visitor_role', 'related_student_id',
    'purpose', 'follow_up', 'synced_at', 'updated_at',
  ]),
  generated_letters: new Set([
    'id', 'letter_number', 'letter_type', 'student_id', 'issue_date',
    'content_json', 'synced_at', 'updated_at',
  ]),
  calendar_events: new Set([
    'id', 'title', 'description', 'category', 'source_table', 'source_id',
    'start_at', 'end_at', 'all_day', 'location', 'status', 'google_event_id',
    'external_uid', 'sync_status', 'updated_at',
  ]),
  calendar_integrations: new Set([
    'id', 'mode', 'credential_source', 'credential_url', 'credential_json',
    'client_id', 'client_secret', 'calendar_id', 'ical_url', 'oauth_tokens_enc',
    'account_email', 'connected', 'auto_sync_enabled', 'last_sync_at',
    'last_sync_error', 'updated_at',
  ]),
};

async function writeBackupSnapshot(db: SqlExecutor, snapshot: BackupSnapshot): Promise<void> {
  const deleteOrder = [...BACKUP_TABLES].reverse();
  const insertOrder = [...BACKUP_TABLES];

  for (const table of deleteOrder) {
    await db.execute(`DELETE FROM ${table};`);
  }

  for (const table of insertOrder) {
    const allowedCols = BACKUP_TABLE_COLUMNS[table];
    const rows = snapshot.tables[table] ?? [];
    for (const row of rows) {
      const cols = Object.keys(row);
      if (cols.length === 0) continue;
      for (const col of cols) {
        if (!allowedCols.has(col)) {
          throw new Error(`Kolom tidak dikenal '${col}' pada tabel '${table}'.`);
        }
      }
      const placeholders = cols.map((_, idx) => `$${idx + 1}`).join(', ');
      const values = cols.map((c) => row[c]);
      await db.execute(
        `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders});`,
        values,
      );
    }
  }
}

export async function restoreAllTables(db: SqlExecutor, snapshot: BackupSnapshot): Promise<void> {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !snapshot.tables ||
    !Array.isArray(snapshot.tables.school_settings) ||
    snapshot.tables.school_settings.length === 0
  ) {
    throw new Error('Struktur isi cadangan tidak valid atau kosong.');
  }

  if (isTauriRuntime()) {
    await invoke('db_restore_snapshot', { snapshot });
    return;
  }

  const previous = await exportAllTables(db);
  try {
    await writeBackupSnapshot(db, snapshot);
  } catch (err) {
    await writeBackupSnapshot(db, previous).catch(() => {});
    throw err;
  }
}
