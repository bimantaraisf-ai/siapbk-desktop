import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime, type SqlExecutor } from '../db/client';
import {
  composeBirthPlaceDate,
  computeAkpdScores,
  computeEarlyWarnings,
  inferCohortYear,
  isStudentActive,
  normalizeClassToken,
  normalizeLivingWith,
  normalizeParentStatus,
  normalizePhoneNumber,
  normalizeStudentNameToken,
  resolveStudentMatch,
  splitBirthPlaceDate,
} from '../lib/bkLogic';
import type {
  AddBehaviorPointInput,
  AkpdQuestionRow,
  AkpdResponse,
  AlumniRestorePreviewItem,
  AlumniTracerRow,
  AlumniTracerSummary,
  AttendanceEntryInput,
  AttendanceLog,
  AttendancePointsSummary,
  AttendancePointsSummaryFilter,
  AttendanceStatus,
  BehaviorLog,
  BehaviorPoint,
  BehaviorPointCategory,
  BkCaseDocType,
  BkCaseDocument,
  BkClassAssignment,
  BkCounselor,
  BkEvaluationEntry,
  BkJournalEntry,
  CaseConferenceDocPayload,
  ClassAttendancePointSummary,
  ClassAssignmentMatrixRow,
  CloudPairedDevice,
  CloudPairingTicket,
  CounselingRecord,
  CreateSociometrySessionV2Input,
  CustomInstrumentItemRow,
  CustomInstrumentRow,
  EarlyWarningStudent,
  GeneratedLetter,
  GenerateParentPortalBatchInput,
  GenerateParentPortalBatchResult,
  GraduateCohortResult,
  GuestBookEntry,
  HomeVisit,
  HomeVisitDocPayload,
  ListAttendanceFilter,
  ListBehaviorPointsFilter,
  OfficialLetterType,
  OtherAssessment,
  ParentPortalCard,
  PopBkComponent,
  PrincipalDashboardSummary,
  ProSyncResult,
  ProSyncStatus,
  RestoreAlumniItemInput,
  RestoreAlumniResult,
  RollbackPromotionResult,
  RplDocument,
  RplEvaluation,
  RplSteps,
  RplTrackerStatus,
  SaveAlumniTracerInput,
  SaveBkCaseDocumentInput,
  SaveBkCaseDocumentResult,
  SaveBkCounselorInput,
  SaveSchoolLetterheadInput,
  SaveSociometryChoicesV2Input,
  SaveSpjDocumentInput,
  SchoolSettings,
  ServiceActivityReport,
  SociometryAnalysisResult,
  SociometryChoice,
  SociometryMutualPair,
  SociometrySession,
  SociometryStudentScore,
  SpjDocument,
  Student,
  Student360Detail,
  StudentInboxItem,
  StudentInboxStatus,
  StudentInterventionStatus,
  StudentPromotionBatch,
  StudentQrCard,
} from '../types/models';
import { toTerbilangRupiah } from '../lib/terbilang';
import {
  aggregateServiceActivityReport,
  buildCaseDocSummary,
  computeBkEvaluationMetrics,
  formatCaseDocNumber,
  inferDomainFromText,
  normalizeComponent4,
  normalizeDomain,
} from '../lib/bkLogic';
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

export async function updateActiveAcademicYear(
  db: SqlExecutor,
  academicYear: string,
): Promise<void> {
  const clean = academicYear.trim();
  if (!clean) return;
  await db.execute(
    `UPDATE school_settings SET active_academic_year = $1, updated_at = datetime('now') WHERE id = 1;`,
    [clean],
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
  const normStatus = isStudentActive(input) ? 'active' : 'alumni';
  const gradYear =
    normStatus === 'alumni' ? (input.graduation_year ?? '').trim() || cohortYear || null : null;

  const rawPlace = (input.birth_place ?? '').trim();
  const rawDate = (input.birth_date ?? '').trim();
  const splitTtl = !rawPlace && !rawDate ? splitBirthPlaceDate(input.birth_place_date) : null;
  const birthPlace = rawPlace || splitTtl?.birthPlace || '';
  const birthDate = rawDate || splitTtl?.birthDate || '';
  const birthPlaceDate = composeBirthPlaceDate(birthPlace, birthDate, input.birth_place_date);

  const fatherName = (input.father_or_guardian_name ?? '').trim() || input.parent_name.trim();
  const motherName = (input.mother_name ?? '').trim();
  const fatherWa =
    normalizePhoneNumber(input.father_or_guardian_wa) || normalizePhoneNumber(input.parent_phone);
  const motherWa = normalizePhoneNumber(input.mother_wa);
  const parentName = fatherName || motherName || input.parent_name.trim();
  const parentPhone = fatherWa || motherWa || normalizePhoneNumber(input.parent_phone);
  const parentStatus = normalizeParentStatus(input.parent_status) || (input.parent_status ?? '').trim();
  const livingWith = normalizeLivingWith(input.living_with) || (input.living_with ?? '').trim();

  if (input.id) {
    await db.execute(
      `UPDATE students SET
        nisn = $1, nis = $2, full_name = $3, gender = $4, class_name = $5, grade_level = $6,
        cohort_year = $7, birth_place_date = $8, birth_place = $9, birth_date = $10,
        address = $11, parent_name = $12, parent_phone = $13,
        father_or_guardian_name = $14, mother_name = $15, father_or_guardian_wa = $16, mother_wa = $17,
        parent_status = $18, living_with = $19,
        family_condition = $20, is_kip = $21, risk_flag = $22, status = $23, graduation_year = $24,
        updated_at = datetime('now')
      WHERE id = $25;`,
      [
        cleanNisn,
        cleanNis,
        input.full_name.trim(),
        input.gender,
        cleanClass,
        cleanGrade,
        cohortYear,
        birthPlaceDate,
        birthPlace,
        birthDate,
        input.address.trim(),
        parentName,
        parentPhone,
        fatherName,
        motherName,
        fatherWa,
        motherWa,
        parentStatus,
        livingWith,
        input.family_condition.trim(),
        input.is_kip ? 1 : 0,
        input.risk_flag ? 1 : 0,
        normStatus,
        gradYear,
        input.id,
      ],
    );
    return input.id;
  }

  const res = await db.execute(
    `INSERT INTO students (
      nisn, nis, full_name, gender, class_name, grade_level, cohort_year,
      birth_place_date, birth_place, birth_date, address, parent_name, parent_phone,
      father_or_guardian_name, mother_name, father_or_guardian_wa, mother_wa,
      parent_status, living_with,
      family_condition, is_kip, risk_flag, status, graduation_year, updated_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,datetime('now'));`,
    [
      cleanNisn,
      cleanNis,
      input.full_name.trim(),
      input.gender,
      cleanClass,
      cleanGrade,
      cohortYear,
      birthPlaceDate,
      birthPlace,
      birthDate,
      input.address.trim(),
      parentName,
      parentPhone,
      fatherName,
      motherName,
      fatherWa,
      motherWa,
      parentStatus,
      livingWith,
      input.family_condition.trim(),
      input.is_kip ? 1 : 0,
      input.risk_flag ? 1 : 0,
      normStatus,
      gradYear,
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
      const mergedFatherName =
        (row.father_or_guardian_name ?? '').trim() ||
        row.parent_name.trim() ||
        (prev.father_or_guardian_name ?? '').trim() ||
        prev.parent_name;
      const mergedMotherName = (row.mother_name ?? '').trim() || (prev.mother_name ?? '');
      const mergedFatherWa =
        (row.father_or_guardian_wa ?? '').trim() ||
        row.parent_phone.trim() ||
        (prev.father_or_guardian_wa ?? '').trim() ||
        prev.parent_phone;
      const mergedMotherWa = (row.mother_wa ?? '').trim() || (prev.mother_wa ?? '');
      const merged: Omit<Student, 'id' | 'created_at' | 'updated_at'> & { id: number } = {
        ...row,
        id: prev.id,
        nisn: nisn || prev.nisn,
        nis: nis || (prev.nis ?? ''),
        cohort_year: (row.cohort_year ?? '').trim() || prev.cohort_year || inferCohortYear(row.grade_level, className),
        birth_place: (row.birth_place ?? '').trim() || (prev.birth_place ?? ''),
        birth_date: (row.birth_date ?? '').trim() || (prev.birth_date ?? ''),
        birth_place_date: row.birth_place_date.trim() || prev.birth_place_date,
        address: row.address.trim() || prev.address,
        parent_name: mergedFatherName || mergedMotherName,
        parent_phone: mergedFatherWa || mergedMotherWa,
        father_or_guardian_name: mergedFatherName,
        mother_name: mergedMotherName,
        father_or_guardian_wa: mergedFatherWa,
        mother_wa: mergedMotherWa,
        parent_status: (row.parent_status ?? '').trim() || (prev.parent_status ?? ''),
        living_with: (row.living_with ?? '').trim() || (prev.living_with ?? ''),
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
  targetStatus: 'alumni' | 'active' | 'Lulus' | 'Aktif' = 'alumni',
): Promise<number> {
  const nextStatus =
    targetStatus === 'Aktif' || targetStatus === 'active' ? 'active' : 'alumni';
  const all = await listStudents(db);
  const targets = all.filter((st) => {
    const cohort = (st.cohort_year ?? '').trim() || inferCohortYear(st.grade_level, st.class_name);
    if (cohort !== cohortYear) return false;
    return nextStatus === 'alumni' ? isStudentActive(st) : !isStudentActive(st);
  });
  for (const st of targets) {
    await db.execute(
      `UPDATE students SET status = $1, graduation_year = $2, updated_at = datetime('now') WHERE id = $3;`,
      [nextStatus, nextStatus === 'alumni' ? cohortYear : null, st.id],
    );
  }
  return targets.length;
}

export interface ClassPromotionPlanInput {
  sourceClass: string;
  action: 'promote' | 'graduate' | 'keep';
  targetClass?: string;
  targetGradeLevel?: string;
  graduationYear?: string;
  excludedStudentIds?: number[];
}

export interface BulkPromotionResult {
  batchId?: string | null;
  promotedCount: number;
  graduatedCount: number;
  retainedCount: number;
  activeAcademicYear?: string | null;
}

export async function promoteAndGraduateStudents(
  db: SqlExecutor,
  input: {
    newAcademicYear?: string;
    plans: ClassPromotionPlanInput[];
  },
): Promise<BulkPromotionResult> {
  if (isTauriRuntime()) {
    return invoke<BulkPromotionResult>('students_promote_and_graduate', { input });
  }

  const allStudents = await listStudents(db);
  const settingsRows = await db.select<Array<{ active_academic_year?: string }>>(
    'SELECT active_academic_year FROM school_settings WHERE id = 1;',
  );
  const academicYearBefore = settingsRows[0]?.active_academic_year?.trim() ?? '';
  const resolved: Array<{
    plan: ClassPromotionPlanInput;
    targetIds: Student[];
    retainedCount: number;
  }> = [];

  for (const plan of input.plans) {
    const src = plan.sourceClass.trim().toLowerCase();
    if (!src) continue;
    const activeInClass = allStudents.filter(
      (s) => isStudentActive(s) && s.class_name.trim().toLowerCase() === src,
    );
    const excluded = new Set(plan.excludedStudentIds ?? []);
    if (plan.action === 'keep') {
      resolved.push({ plan, targetIds: [], retainedCount: activeInClass.length });
    } else {
      const targets = activeInClass.filter((s) => !excluded.has(s.id));
      resolved.push({
        plan,
        targetIds: targets,
        retainedCount: activeInClass.length - targets.length,
      });
    }
  }

  let promotedCount = 0;
  let graduatedCount = 0;
  let retainedCount = 0;
  const summaryParts: string[] = [];
  const snapshotsToWrite: Array<{
    st: Student;
    newClass: string;
    newStatus: string;
    newGradYear: string | null;
  }> = [];

  for (const item of resolved) {
    retainedCount += item.retainedCount;
    if (item.targetIds.length === 0) continue;
    if (item.plan.action === 'promote') {
      const targetClass = (item.plan.targetClass ?? '').trim();
      const targetGrade = (item.plan.targetGradeLevel ?? '').trim();
      if (!targetClass) {
        throw new Error(`Rombel tujuan wajib diisi untuk ${item.plan.sourceClass}.`);
      }
      summaryParts.push(`${item.plan.sourceClass} → ${targetClass} (${item.targetIds.length} siswa)`);
      for (const st of item.targetIds) {
        snapshotsToWrite.push({ st, newClass: targetClass, newStatus: 'active', newGradYear: null });
        await db.execute(
          `UPDATE students SET class_name = $1, grade_level = $2, status = $3, graduation_year = $4, updated_at = datetime('now') WHERE id = $5;`,
          [targetClass, targetGrade || st.grade_level, 'active', null, st.id],
        );
      }
      promotedCount += item.targetIds.length;
    } else if (item.plan.action === 'graduate') {
      const gradYear = (item.plan.graduationYear ?? '').trim();
      if (!gradYear) {
        throw new Error(`Tahun lulus wajib diisi untuk ${item.plan.sourceClass}.`);
      }
      summaryParts.push(`${item.plan.sourceClass} → Alumni (${item.targetIds.length} siswa)`);
      for (const st of item.targetIds) {
        snapshotsToWrite.push({ st, newClass: st.class_name, newStatus: 'alumni', newGradYear: gradYear });
        await db.execute(
          `UPDATE students SET status = $1, graduation_year = $2, updated_at = datetime('now') WHERE id = $3;`,
          ['alumni', gradYear, st.id],
        );
      }
      graduatedCount += item.targetIds.length;
    }
  }

  const nextYear = (input.newAcademicYear ?? '').trim();
  const academicYearAfter = nextYear || academicYearBefore;
  let batchId: string | null = null;
  if (snapshotsToWrite.length > 0) {
    batchId = `batch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const actionType = promotedCount === 0 && graduatedCount > 0 ? 'graduate' : 'promote';
    await db.execute(
      `INSERT INTO student_promotion_batches (id, action_type, academic_year_before, academic_year_after, summary_label, affected_count, created_at, rolled_back_at)
       VALUES ($1, $2, $3, $4, $5, $6, datetime('now'), NULL);`,
      [batchId, actionType, academicYearBefore, academicYearAfter, summaryParts.join('; '), snapshotsToWrite.length],
    );
    for (const snap of snapshotsToWrite) {
      await db.execute(
        `INSERT INTO student_promotion_snapshots (batch_id, student_id, previous_class, previous_grade_level, previous_status, previous_academic_year, previous_graduation_year, new_class, new_status, new_graduation_year)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10);`,
        [
          batchId,
          snap.st.id,
          snap.st.class_name,
          snap.st.grade_level,
          snap.st.status,
          academicYearBefore,
          snap.st.graduation_year ?? null,
          snap.newClass,
          snap.newStatus,
          snap.newGradYear,
        ],
      );
    }
  }

  if (nextYear) {
    await updateActiveAcademicYear(db, nextYear);
  }

  return {
    batchId,
    promotedCount,
    graduatedCount,
    retainedCount,
    activeAcademicYear: nextYear || null,
  };
}

export async function graduateCohortStudents(
  db: SqlExecutor,
  input: { cohortYear: string; graduationYear?: string; studentIds?: number[] },
): Promise<GraduateCohortResult> {
  if (isTauriRuntime()) {
    return invoke<GraduateCohortResult>('students_graduate_cohort', { input });
  }
  const all = await listStudents(db);
  const idSet = input.studentIds?.length ? new Set(input.studentIds) : null;
  const targets = all.filter((st) => {
    if (!isStudentActive(st)) return false;
    if (idSet) return idSet.has(st.id);
    const cohort = (st.cohort_year ?? '').trim() || inferCohortYear(st.grade_level, st.class_name);
    return cohort === input.cohortYear;
  });
  if (targets.length === 0) {
    return { batchId: null, graduatedCount: 0, cohortYear: input.cohortYear };
  }
  const settingsRows = await db.select<Array<{ active_academic_year?: string }>>(
    'SELECT active_academic_year FROM school_settings WHERE id = 1;',
  );
  const acadBefore = settingsRows[0]?.active_academic_year?.trim() ?? '';
  const gradYear = (input.graduationYear ?? '').trim() || input.cohortYear;
  const batchId = `batch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await db.execute(
    `INSERT INTO student_promotion_batches (id, action_type, academic_year_before, academic_year_after, summary_label, affected_count, created_at, rolled_back_at)
     VALUES ($1, 'graduate', $2, $3, $4, $5, datetime('now'), NULL);`,
    [batchId, acadBefore, acadBefore, `Angkatan ${input.cohortYear} → Alumni (${targets.length} siswa)`, targets.length],
  );
  for (const st of targets) {
    await db.execute(
      `INSERT INTO student_promotion_snapshots (batch_id, student_id, previous_class, previous_grade_level, previous_status, previous_academic_year, previous_graduation_year, new_class, new_status, new_graduation_year)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'alumni', $9);`,
      [batchId, st.id, st.class_name, st.grade_level, st.status, acadBefore, st.graduation_year ?? null, st.class_name, gradYear],
    );
    await db.execute(
      `UPDATE students SET status = $1, graduation_year = $2, updated_at = datetime('now') WHERE id = $3;`,
      ['alumni', gradYear, st.id],
    );
  }
  return { batchId, graduatedCount: targets.length, cohortYear: input.cohortYear };
}

export async function listPromotionBatches(db: SqlExecutor): Promise<StudentPromotionBatch[]> {
  if (isTauriRuntime()) {
    return invoke<StudentPromotionBatch[]>('students_list_promotion_batches');
  }
  const rows = await db.select<
    Array<{
      id: string;
      action_type: string;
      academic_year_before: string;
      academic_year_after: string;
      summary_label: string;
      affected_count: number;
      created_at: string;
      rolled_back_at: string | null;
    }>
  >('SELECT * FROM student_promotion_batches ORDER BY created_at DESC LIMIT 50;');
  return rows.map((r) => ({
    id: r.id,
    actionType: r.action_type,
    academicYearBefore: r.academic_year_before,
    academicYearAfter: r.academic_year_after,
    summaryLabel: r.summary_label,
    affectedCount: Number(r.affected_count ?? 0),
    createdAt: r.created_at,
    rolledBackAt: r.rolled_back_at ?? null,
  }));
}

export async function rollbackPromotionBatch(
  db: SqlExecutor,
  batchId: string,
): Promise<RollbackPromotionResult> {
  if (isTauriRuntime()) {
    return invoke<RollbackPromotionResult>('students_rollback_promotion_batch', { batchId });
  }
  const batches = await db.select<
    Array<{ id: string; academic_year_before: string; academic_year_after: string; rolled_back_at: string | null }>
  >('SELECT * FROM student_promotion_batches WHERE id = $1;', [batchId]);
  const batch = batches[0];
  if (!batch) throw new Error('Riwayat batch kenaikan kelas tidak ditemukan.');
  if (batch.rolled_back_at) throw new Error('Batch ini sudah pernah di-rollback.');
  const snaps = await db.select<
    Array<{
      student_id: number;
      previous_class: string;
      previous_grade_level: string;
      previous_status: string;
      previous_academic_year: string;
      previous_graduation_year: string | null;
    }>
  >('SELECT * FROM student_promotion_snapshots WHERE batch_id = $1;', [batchId]);
  for (const s of snaps) {
    await db.execute(
      `UPDATE students SET class_name = $1, grade_level = $2, status = $3, graduation_year = $4, updated_at = datetime('now') WHERE id = $5;`,
      [s.previous_class, s.previous_grade_level, s.previous_status, s.previous_graduation_year ?? null, s.student_id],
    );
  }
  if (batch.academic_year_before && batch.academic_year_before !== batch.academic_year_after) {
    await updateActiveAcademicYear(db, batch.academic_year_before);
  }
  await db.execute(`UPDATE student_promotion_batches SET rolled_back_at = datetime('now') WHERE id = $1;`, [batchId]);
  return {
    batchId,
    restoredCount: snaps.length,
    restoredAcademicYear: batch.academic_year_before,
  };
}

export async function getAlumniRestorePreview(
  db: SqlExecutor,
  studentIds: number[],
): Promise<AlumniRestorePreviewItem[]> {
  if (isTauriRuntime()) {
    return invoke<AlumniRestorePreviewItem[]>('students_get_alumni_restore_preview', { studentIds });
  }
  const all = await listStudents(db);
  const snaps = await db.select<
    Array<{ id: number; student_id: number; previous_class: string; previous_grade_level: string }>
  >('SELECT * FROM student_promotion_snapshots ORDER BY id DESC;');
  return studentIds.map((sid) => {
    const st = all.find((x) => x.id === sid);
    const snap = snaps.find((sn) => Number(sn.student_id) === sid && sn.previous_class.trim());
    return {
      studentId: sid,
      fullName: st?.full_name ?? `Siswa #${sid}`,
      currentClass: st?.class_name ?? '',
      previousClass: snap?.previous_class ?? null,
      previousGradeLevel: snap?.previous_grade_level ?? null,
      hasSnapshot: Boolean(snap),
    };
  });
}

export async function restoreAlumniStudents(
  db: SqlExecutor,
  items: RestoreAlumniItemInput[],
): Promise<RestoreAlumniResult> {
  if (isTauriRuntime()) {
    return invoke<RestoreAlumniResult>('students_restore_alumni', { items });
  }
  const previews = await getAlumniRestorePreview(
    db,
    items.map((i) => i.studentId),
  );
  const byId = new Map(previews.map((p) => [p.studentId, p]));
  let restoredCount = 0;
  for (const item of items) {
    const prev = byId.get(item.studentId);
    const resolvedClass = (item.targetClass ?? '').trim() || prev?.previousClass || '';
    if (!resolvedClass) {
      throw new Error(`Kelas tujuan wajib dipilih untuk memulihkan siswa #${item.studentId}.`);
    }
    const resolvedGrade = (item.targetGradeLevel ?? '').trim() || prev?.previousGradeLevel || '';
    await db.execute(
      `UPDATE students SET status = $1, class_name = $2, grade_level = $3, graduation_year = $4, updated_at = datetime('now') WHERE id = $5;`,
      ['active', resolvedClass, resolvedGrade, null, item.studentId],
    );
    restoredCount += 1;
  }
  return { restoredCount };
}

export interface DapodikUpsertPreview {
  newRows: Array<Omit<Student, 'id' | 'created_at' | 'updated_at'>>;
  updateMatches: Array<{
    incoming: Omit<Student, 'id' | 'created_at' | 'updated_at'>;
    existing: Student;
  }>;
}

export interface DapodikUpsertResult {
  insertedCount: number;
  updatedCount: number;
  totalProcessed: number;
}

export function buildDapodikImportPreview(
  existingStudents: Student[],
  parsedRows: Array<Omit<Student, 'id' | 'created_at' | 'updated_at'>>,
): DapodikUpsertPreview {
  const byNisn = new Map<string, Student>();
  for (const st of existingStudents) {
    const key = st.nisn.trim();
    if (!key) continue;
    const prev = byNisn.get(key);
    if (!prev || (isStudentActive(st) && !isStudentActive(prev))) {
      byNisn.set(key, st);
    }
  }

  const newRows: Array<Omit<Student, 'id' | 'created_at' | 'updated_at'>> = [];
  const updateMatches: DapodikUpsertPreview['updateMatches'] = [];
  const seenNisn = new Set<string>();

  for (const row of parsedRows) {
    const key = row.nisn.trim();
    if (key && byNisn.has(key)) {
      updateMatches.push({ incoming: row, existing: byNisn.get(key)! });
      seenNisn.add(key);
    } else if (key && seenNisn.has(key)) {
      // Duplicate NISN inside the same file updates the newly created row cleanly.
      continue;
    } else {
      newRows.push(row);
      if (key) seenNisn.add(key);
    }
  }
  return { newRows, updateMatches };
}

export async function upsertStudentsDapodik(
  db: SqlExecutor,
  rows: Array<Omit<Student, 'id' | 'created_at' | 'updated_at'>>,
): Promise<DapodikUpsertResult> {
  if (isTauriRuntime()) {
    return invoke<DapodikUpsertResult>('students_upsert_dapodik', {
      rows: rows.map((r) => ({
        nisn: r.nisn ?? '',
        nis: r.nis ?? '',
        fullName: r.full_name,
        gender: r.gender ?? 'L',
        className: r.class_name,
        gradeLevel: r.grade_level ?? '',
        cohortYear: r.cohort_year ?? '',
        birthPlaceDate: r.birth_place_date ?? '',
        birthPlace: r.birth_place ?? '',
        birthDate: r.birth_date ?? '',
        address: r.address ?? '',
        parentName: r.parent_name ?? '',
        parentPhone: r.parent_phone ?? '',
        fatherOrGuardianName: r.father_or_guardian_name ?? '',
        motherName: r.mother_name ?? '',
        fatherOrGuardianWa: r.father_or_guardian_wa ?? '',
        motherWa: r.mother_wa ?? '',
        parentStatus: r.parent_status ?? '',
        livingWith: r.living_with ?? '',
        familyCondition: r.family_condition ?? '',
        isKip: r.is_kip ?? 0,
        riskFlag: r.risk_flag ?? 0,
      })),
    });
  }

  const working = await listStudents(db);
  let insertedCount = 0;
  let updatedCount = 0;

  for (const row of rows) {
    const fullName = row.full_name.trim();
    const className = row.class_name.trim();
    if (!fullName || !className) continue;
    const nisn = row.nisn.trim();
    const existing = nisn
      ? working.find((s) => s.nisn.trim() === nisn)
      : undefined;

    if (existing) {
      const mergedFatherName =
        (row.father_or_guardian_name ?? '').trim() ||
        row.parent_name.trim() ||
        (existing.father_or_guardian_name ?? '').trim() ||
        existing.parent_name;
      const mergedMotherName = (row.mother_name ?? '').trim() || (existing.mother_name ?? '');
      const mergedFatherWa =
        (row.father_or_guardian_wa ?? '').trim() ||
        row.parent_phone.trim() ||
        (existing.father_or_guardian_wa ?? '').trim() ||
        existing.parent_phone;
      const mergedMotherWa = (row.mother_wa ?? '').trim() || (existing.mother_wa ?? '');
      const merged: Omit<Student, 'id' | 'created_at' | 'updated_at'> & { id: number } = {
        id: existing.id,
        nisn,
        nis: (row.nis ?? '').trim() || existing.nis || '',
        full_name: fullName,
        gender: row.gender === 'P' ? 'P' : 'L',
        class_name: className,
        grade_level: row.grade_level.trim() || existing.grade_level,
        cohort_year: (row.cohort_year ?? '').trim() || existing.cohort_year || '',
        birth_place: (row.birth_place ?? '').trim() || (existing.birth_place ?? ''),
        birth_date: (row.birth_date ?? '').trim() || (existing.birth_date ?? ''),
        birth_place_date: row.birth_place_date.trim() || existing.birth_place_date,
        address: row.address.trim() || existing.address,
        parent_name: mergedFatherName || mergedMotherName,
        parent_phone: mergedFatherWa || mergedMotherWa,
        father_or_guardian_name: mergedFatherName,
        mother_name: mergedMotherName,
        father_or_guardian_wa: mergedFatherWa,
        mother_wa: mergedMotherWa,
        parent_status: (row.parent_status ?? '').trim() || (existing.parent_status ?? ''),
        living_with: (row.living_with ?? '').trim() || (existing.living_with ?? ''),
        family_condition: row.family_condition.trim() || existing.family_condition,
        is_kip: row.is_kip || existing.is_kip,
        risk_flag: row.risk_flag || existing.risk_flag,
        status: 'active',
        graduation_year: null,
      };
      await saveStudent(db, merged);
      const idx = working.findIndex((s) => s.id === existing.id);
      if (idx >= 0) working[idx] = { ...existing, ...merged };
      updatedCount += 1;
    } else {
      const newId = await saveStudent(db, {
        ...row,
        nisn,
        full_name: fullName,
        class_name: className,
        status: 'active',
        graduation_year: null,
      });
      working.push({ ...row, id: newId, nisn, full_name: fullName, class_name: className, status: 'active', graduation_year: null });
      insertedCount += 1;
    }
  }

  return {
    insertedCount,
    updatedCount,
    totalProcessed: insertedCount + updatedCount,
  };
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
  await db.execute('UPDATE bk_case_documents SET student_id = NULL WHERE student_id = $1;', [studentId]);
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
    satuan_pendidikan?: string;
    kelas_semester?: string;
    jenis_layanan?: string;
    alokasi_waktu?: string;
    tanggal_pelaksanaan?: string;
    status_pelaksanaan?: 'Rencana' | 'Terlaksana' | string;
    identifikasi_layanan?: string;
    dimensi_profil_lulusan?: string[] | string;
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
  },
): Promise<number> {
  const komponenPop = toPopBkComponent(input.komponen_pop || input.service_component);
  const planDate = (input.tanggal_rencana ?? '').trim() || null;
  const startTime = (input.waktu_mulai ?? '').trim() || null;
  const endTime = (input.waktu_selesai ?? '').trim() || null;
  const realizedDate = (input.tanggal_realisasi ?? '').trim() || null;
  const status: RplTrackerStatus =
    input.status ??
    (input.status_pelaksanaan === 'Terlaksana' || input.evaluation.status === 'Terlaksana'
      ? 'terlaksana'
      : input.evaluation.status === 'Perlu Perbaikan'
        ? 'tertunda'
        : planDate
          ? 'terjadwal'
          : 'draft');
  const statusPelaksanaan =
    status === 'terlaksana' || input.status_pelaksanaan === 'Terlaksana' ? 'Terlaksana' : 'Rencana';
  const catatanTindakLanjut =
    (input.catatan_tindak_lanjut ?? '').trim() ||
    (input.catatan_evaluasi ?? '').trim() ||
    (input.evaluation.revisionNote ?? '').trim();
  const catatanEvaluasi = catatanTindakLanjut || null;

  const tujuanUmum = (input.tujuan_umum ?? '').trim() || (input.purpose ?? '').trim();
  const capaianLayanan = (input.capaian_layanan ?? '').trim() || (input.skkpd_goal ?? '').trim();
  const kegiatanAwal = (input.kegiatan_awal ?? '').trim() || (input.steps?.apersepsi ?? '').trim();
  const intiMemahami = (input.inti_memahami ?? '').trim() || (input.steps?.inti ?? '').trim();
  const kegiatanPenutup = (input.kegiatan_penutup ?? '').trim() || (input.steps?.penutup ?? '').trim();
  const asesmenProses = (input.asesmen_proses ?? '').trim() || (input.evaluation?.proses ?? '').trim();
  const asesmenHasil = (input.asesmen_hasil ?? '').trim() || (input.evaluation?.hasil ?? '').trim();
  const cleanMethod = (input.method ?? '').trim();
  const cleanMedia = (input.media ?? '').trim();
  const praktikPedagogis =
    (input.praktik_pedagogis ?? '').trim() ||
    [cleanMethod, cleanMedia ? `Media: ${cleanMedia}` : '']
      .filter(Boolean)
      .join('. ');
  const kelasSemester =
    (input.kelas_semester ?? '').trim() || `${(input.target_class ?? '').trim()} / ${input.semester}`;
  const alokasiWaktu =
    (input.alokasi_waktu ?? '').trim() || (input.steps?.durasi ?? '').trim() || '2 JP x @ 45 Menit';
  const tanggalPelaksanaan =
    (input.tanggal_pelaksanaan ?? '').trim() || realizedDate || planDate || '';
  const dimensiJson = Array.isArray(input.dimensi_profil_lulusan)
    ? JSON.stringify(input.dimensi_profil_lulusan)
    : typeof input.dimensi_profil_lulusan === 'string' && input.dimensi_profil_lulusan.trim().startsWith('[')
      ? input.dimensi_profil_lulusan
      : '[]';

  const syncedSteps: RplSteps = {
    durasi: alokasiWaktu,
    apersepsi: kegiatanAwal,
    inti: [intiMemahami, (input.inti_mengaplikasi ?? '').trim(), (input.inti_merefleksi ?? '').trim()]
      .filter(Boolean)
      .join('\n\n'),
    penutup: kegiatanPenutup,
  };
  const syncedEval: RplEvaluation = {
    proses: asesmenProses,
    hasil: asesmenHasil,
    status: toLegacyEvalStatus(status),
    revisionNote: catatanTindakLanjut,
  };

  if (input.id) {
    await db.execute(
      `UPDATE rpl_documents SET
        academic_year = $1, semester = $2, target_class = $3, service_component = $4,
        komponen_pop = $5, service_domain = $6, topic = $7, skkpd_goal = $8, purpose = $9,
        method = $10, media = $11, steps_json = $12, lkpd_text = $13, evaluation_json = $14,
        status = $15, tanggal_rencana = $16, waktu_mulai = $17, waktu_selesai = $18,
        tanggal_realisasi = $19, catatan_evaluasi = $20, last_synced_at = '',
        satuan_pendidikan = $21, kelas_semester = $22, jenis_layanan = $23, alokasi_waktu = $24,
        tanggal_pelaksanaan = $25, status_pelaksanaan = $26, identifikasi_layanan = $27,
        dimensi_profil_lulusan = $28, capaian_layanan = $29, tujuan_umum = $30, tujuan_khusus = $31,
        praktik_pedagogis = $32, mitra_layanan = $33, lingkungan_ruang_fisik = $34,
        lingkungan_ruang_virtual = $35, lingkungan_budaya_belajar = $36, pemanfaatan_digital = $37,
        kegiatan_awal = $38, inti_memahami = $39, inti_mengaplikasi = $40, inti_merefleksi = $41,
        kegiatan_penutup = $42, asesmen_proses = $43, asesmen_hasil = $44, catatan_tindak_lanjut = $45,
        counselor_id = COALESCE($46, counselor_id)
      WHERE id = $47;`,
      [
        input.academic_year,
        input.semester,
        input.target_class,
        input.service_component,
        komponenPop,
        input.service_domain,
        input.topic,
        capaianLayanan,
        tujuanUmum,
        cleanMethod,
        cleanMedia,
        JSON.stringify(syncedSteps),
        input.lkpd_text ?? '',
        JSON.stringify(syncedEval),
        status,
        planDate,
        startTime,
        endTime,
        realizedDate,
        catatanEvaluasi,
        (input.satuan_pendidikan ?? '').trim(),
        kelasSemester,
        (input.jenis_layanan ?? '').trim() || 'Bimbingan Klasikal',
        alokasiWaktu,
        tanggalPelaksanaan,
        statusPelaksanaan,
        (input.identifikasi_layanan ?? '').trim(),
        dimensiJson,
        capaianLayanan,
        tujuanUmum,
        (input.tujuan_khusus ?? '').trim(),
        praktikPedagogis,
        (input.mitra_layanan ?? '').trim(),
        (input.lingkungan_ruang_fisik ?? '').trim(),
        (input.lingkungan_ruang_virtual ?? '').trim(),
        (input.lingkungan_budaya_belajar ?? '').trim(),
        (input.pemanfaatan_digital ?? '').trim(),
        kegiatanAwal,
        intiMemahami,
        (input.inti_mengaplikasi ?? '').trim(),
        (input.inti_merefleksi ?? '').trim(),
        kegiatanPenutup,
        asesmenProses,
        asesmenHasil,
        catatanTindakLanjut,
        input.counselor_id?.trim() || null,
        input.id,
      ],
    );
    return input.id;
  }

  const res = await db.execute(
    `INSERT INTO rpl_documents (
      academic_year, semester, target_class, service_component, komponen_pop, service_domain,
      topic, skkpd_goal, purpose, method, media, steps_json, lkpd_text, evaluation_json,
      status, tanggal_rencana, waktu_mulai, waktu_selesai, tanggal_realisasi, catatan_evaluasi,
      satuan_pendidikan, kelas_semester, jenis_layanan, alokasi_waktu, tanggal_pelaksanaan,
      status_pelaksanaan, identifikasi_layanan, dimensi_profil_lulusan, capaian_layanan,
      tujuan_umum, tujuan_khusus, praktik_pedagogis, mitra_layanan, lingkungan_ruang_fisik,
      lingkungan_ruang_virtual, lingkungan_budaya_belajar, pemanfaatan_digital,
      kegiatan_awal, inti_memahami, inti_mengaplikasi, inti_merefleksi, kegiatan_penutup,
      asesmen_proses, asesmen_hasil, catatan_tindak_lanjut, counselor_id
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43,$44,$45,$46);`,
    [
      input.academic_year,
      input.semester,
      input.target_class,
      input.service_component,
      komponenPop,
      input.service_domain,
      input.topic,
      capaianLayanan,
      tujuanUmum,
      cleanMethod,
      cleanMedia,
      JSON.stringify(syncedSteps),
      input.lkpd_text ?? '',
      JSON.stringify(syncedEval),
      status,
      planDate,
      startTime,
      endTime,
      realizedDate,
      catatanEvaluasi,
      (input.satuan_pendidikan ?? '').trim(),
      kelasSemester,
      (input.jenis_layanan ?? '').trim() || 'Bimbingan Klasikal',
      alokasiWaktu,
      tanggalPelaksanaan,
      statusPelaksanaan,
      (input.identifikasi_layanan ?? '').trim(),
      dimensiJson,
      capaianLayanan,
      tujuanUmum,
      (input.tujuan_khusus ?? '').trim(),
      praktikPedagogis,
      (input.mitra_layanan ?? '').trim(),
      (input.lingkungan_ruang_fisik ?? '').trim(),
      (input.lingkungan_ruang_virtual ?? '').trim(),
      (input.lingkungan_budaya_belajar ?? '').trim(),
      (input.pemanfaatan_digital ?? '').trim(),
      kegiatanAwal,
      intiMemahami,
      (input.inti_mengaplikasi ?? '').trim(),
      (input.inti_merefleksi ?? '').trim(),
      kegiatanPenutup,
      asesmenProses,
      asesmenHasil,
      catatanTindakLanjut,
      input.counselor_id?.trim() || null,
    ],
  );
  return res.lastInsertId ?? 0;
}

export async function deleteRplDocument(db: SqlExecutor, id: number): Promise<void> {
  await db.execute('DELETE FROM rpl_documents WHERE id = $1;', [id]);
}

// ==================== JURNAL BK, REKAP KEGIATAN & EVALUASI BK ====================

export async function listBkJournals(db: SqlExecutor): Promise<BkJournalEntry[]> {
  return db.select<BkJournalEntry[]>('SELECT * FROM bk_journals ORDER BY tanggal DESC, id DESC;');
}

export async function saveBkJournal(
  db: SqlExecutor,
  input: Omit<BkJournalEntry, 'id' | 'created_at'> & { id?: number },
): Promise<number> {
  const cleanL = Math.max(0, Math.round(input.jumlah_laki || 0));
  const cleanP = Math.max(0, Math.round(input.jumlah_perempuan || 0));
  const cleanTotal = Math.max(cleanL + cleanP, Math.round(input.jumlah_peserta || 0));
  const bidang = normalizeDomain(input.bidang_layanan);
  const komponen = normalizeComponent4(input.komponen_layanan);
  const srcType = (input.source_type ?? 'manual').trim() || 'manual';
  const srcId = srcType === 'manual' ? null : (input.source_id ?? null);
  const counselorId = input.counselor_id?.trim() || null;

  if (input.id) {
    await db.execute(
      `UPDATE bk_journals SET
        tanggal = $1, waktu_jp = $2, bidang_layanan = $3, komponen_layanan = $4,
        jenis_kegiatan = $5, sasaran = $6, jumlah_peserta = $7, jumlah_laki = $8,
        jumlah_perempuan = $9, uraian_kegiatan = $10, hasil_tindak_lanjut = $11,
        counselor_id = COALESCE($12, counselor_id)
      WHERE id = $13;`,
      [
        input.tanggal.trim(),
        input.waktu_jp.trim(),
        bidang,
        komponen,
        input.jenis_kegiatan.trim(),
        input.sasaran.trim(),
        cleanTotal,
        cleanL,
        cleanP,
        input.uraian_kegiatan.trim(),
        input.hasil_tindak_lanjut.trim(),
        counselorId,
        input.id,
      ],
    );
    return input.id;
  }

  if (srcType !== 'manual' && srcId !== null) {
    const existing = await db.select<BkJournalEntry[]>(
      'SELECT * FROM bk_journals WHERE source_type = $1 AND source_id = $2;',
      [srcType, srcId],
    );
    if (existing[0]) {
      await saveBkJournal(db, { ...input, id: existing[0].id });
      return existing[0].id;
    }
  }

  const res = await db.execute(
    `INSERT INTO bk_journals (
      tanggal, waktu_jp, bidang_layanan, komponen_layanan, jenis_kegiatan,
      sasaran, jumlah_peserta, jumlah_laki, jumlah_perempuan,
      uraian_kegiatan, hasil_tindak_lanjut, source_type, source_id, counselor_id
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14);`,
    [
      input.tanggal.trim(),
      input.waktu_jp.trim(),
      bidang,
      komponen,
      input.jenis_kegiatan.trim(),
      input.sasaran.trim(),
      cleanTotal,
      cleanL,
      cleanP,
      input.uraian_kegiatan.trim(),
      input.hasil_tindak_lanjut.trim(),
      srcType,
      srcId,
      counselorId,
    ],
  );
  return res.lastInsertId ?? 0;
}

export async function deleteBkJournal(db: SqlExecutor, id: number): Promise<void> {
  await db.execute('DELETE FROM bk_journals WHERE id = $1;', [id]);
}

export async function markRplRealizedAndSyncJournal(
  db: SqlExecutor,
  input: {
    rplId: number;
    tanggalRealisasi?: string | null;
    waktuJp?: string | null;
    jumlahPeserta?: number | null;
    jumlahLaki?: number | null;
    jumlahPerempuan?: number | null;
    hasilTindakLanjut?: string | null;
  },
): Promise<BkJournalEntry> {
  if (isTauriRuntime()) {
    return invoke<BkJournalEntry>('rpl_mark_realized_and_sync_journal', {
      input: {
        rplId: input.rplId,
        tanggalRealisasi: input.tanggalRealisasi ?? null,
        waktuJp: input.waktuJp ?? null,
        jumlahPeserta: input.jumlahPeserta ?? null,
        jumlahLaki: input.jumlahLaki ?? null,
        jumlahPerempuan: input.jumlahPerempuan ?? null,
        hasilTindakLanjut: input.hasilTindakLanjut ?? null,
      },
    });
  }

  const rows = await db.select<RplDocument[]>('SELECT * FROM rpl_documents WHERE id = $1;', [input.rplId]);
  const rpl = rows[0];
  if (!rpl) throw new Error(`Dokumen RPL #${input.rplId} tidak ditemukan.`);

  const realizedDate =
    (input.tanggalRealisasi ?? '').trim() ||
    (rpl.tanggal_realisasi ?? '').trim() ||
    (rpl.tanggal_pelaksanaan ?? '').trim() ||
    (rpl.tanggal_rencana ?? '').trim() ||
    new Date().toISOString().slice(0, 10);

  await db.execute(
    `UPDATE rpl_documents SET
      status = 'terlaksana', status_pelaksanaan = 'Terlaksana',
      tanggal_realisasi = $1, tanggal_pelaksanaan = $2, last_synced_at = ''
     WHERE id = $3;`,
    [realizedDate, realizedDate, input.rplId],
  );

  const students = await listStudents(db);
  const active = students.filter((s) => isStudentActive(s));
  const cls = rpl.target_class.trim();
  const matched =
    !cls || cls.toLowerCase() === 'semua kelas'
      ? active
      : active.filter((s) => s.class_name.trim().toLowerCase() === cls.toLowerCase());
  const autoL = matched.filter((s) => s.gender === 'L').length;
  const autoP = matched.filter((s) => s.gender === 'P').length;
  const jumlahL = input.jumlahLaki ?? autoL;
  const jumlahP = input.jumlahPerempuan ?? autoP;
  const jumlahTot = input.jumlahPeserta ?? jumlahL + jumlahP;

  const jenisLbl = (rpl.jenis_layanan ?? '').trim() || 'Bimbingan Klasikal';
  const uraian =
    (rpl.identifikasi_layanan ?? '').trim()
      ? `Topik: ${rpl.topic}. ${(rpl.identifikasi_layanan ?? '').trim()}`
      : (rpl.inti_memahami ?? '').trim()
        ? `Topik: ${rpl.topic}. ${(rpl.inti_memahami ?? '').trim()}`
        : `Pelaksanaan layanan RPL Deep Learning topik "${rpl.topic}" pada sasaran ${rpl.target_class}.`;
  const hasil =
    (input.hasilTindakLanjut ?? '').trim() ||
    (rpl.catatan_tindak_lanjut ?? '').trim() ||
    (rpl.catatan_evaluasi ?? '').trim() ||
    'Layanan terlaksana sesuai RPL Deep Learning.';

  const journalId = await saveBkJournal(db, {
    tanggal: realizedDate,
    waktu_jp: (input.waktuJp ?? '').trim() || (rpl.alokasi_waktu ?? '').trim() || '2 JP x @ 45 Menit',
    bidang_layanan: normalizeDomain(rpl.service_domain),
    komponen_layanan: normalizeComponent4((rpl.komponen_pop ?? '').trim() || rpl.service_component),
    jenis_kegiatan: `${jenisLbl}: ${rpl.topic}`,
    sasaran: rpl.target_class,
    jumlah_peserta: jumlahTot,
    jumlah_laki: jumlahL,
    jumlah_perempuan: jumlahP,
    uraian_kegiatan: uraian,
    hasil_tindak_lanjut: hasil,
    source_type: 'rpl',
    source_id: rpl.id,
  });

  const saved = await db.select<BkJournalEntry[]>('SELECT * FROM bk_journals WHERE id = $1;', [journalId]);
  return saved[0];
}

export async function syncCounselingToJournal(
  db: SqlExecutor,
  counselingId: number,
): Promise<BkJournalEntry> {
  if (isTauriRuntime()) {
    return invoke<BkJournalEntry>('bk_sync_counseling_to_journal', { counselingId });
  }
  const recs = await db.select<CounselingRecord[]>('SELECT * FROM counseling_records WHERE id = $1;', [
    counselingId,
  ]);
  const rec = recs[0];
  if (!rec) throw new Error(`Rekam konseling #${counselingId} tidak ditemukan.`);
  const students = await db.select<Student[]>('SELECT * FROM students WHERE id = $1;', [rec.student_id]);
  const st = students[0];
  const isP = st?.gender === 'P';
  const sasaran = st ? `${st.full_name} (${st.class_name})` : `Siswa #${rec.student_id}`;
  const bidang = inferDomainFromText(`${rec.symptoms} ${rec.diagnosis} ${rec.summary}`);
  const id = await saveBkJournal(db, {
    tanggal: rec.session_date,
    waktu_jp: '1 JP (45 Menit)',
    bidang_layanan: bidang,
    komponen_layanan: 'Layanan Responsif',
    jenis_kegiatan: `Konseling ${rec.service_type}`,
    sasaran,
    jumlah_peserta: 1,
    jumlah_laki: isP ? 0 : 1,
    jumlah_perempuan: isP ? 1 : 0,
    uraian_kegiatan: rec.summary.trim() || rec.symptoms.trim() || `Sesi konseling ${rec.service_type}`,
    hasil_tindak_lanjut: rec.follow_up_plan.trim() || 'Sesi konseling terlaksana dan dicatat rahasia.',
    source_type: 'counseling',
    source_id: rec.id,
  });
  const saved = await db.select<BkJournalEntry[]>('SELECT * FROM bk_journals WHERE id = $1;', [id]);
  return saved[0];
}

export async function getServiceActivityReport(
  db: SqlExecutor,
  params: {
    mode: 'Bulanan' | 'Semester Ganjil' | 'Semester Genap' | 'Tahun Pelajaran';
    monthKey?: string;
    academicYear?: string;
  },
): Promise<ServiceActivityReport> {
  if (isTauriRuntime()) {
    return invoke<ServiceActivityReport>('bk_get_service_activity_report', {
      mode: params.mode,
      monthKey: params.monthKey ?? null,
      academicYear: params.academicYear ?? null,
      semester: params.mode === 'Semester Genap' ? 'Genap' : 'Ganjil',
    });
  }
  const [journals, rplDocuments, counselingRecords, students] = await Promise.all([
    listBkJournals(db),
    listRplDocuments(db),
    listCounselingRecords(db),
    listStudents(db),
  ]);
  return aggregateServiceActivityReport({
    mode: params.mode,
    monthKey: params.monthKey ?? new Date().toISOString().slice(0, 7),
    academicYear: params.academicYear ?? '2026/2027',
    journals,
    rplDocuments,
    counselingRecords,
    students,
  });
}

export async function listBkEvaluations(db: SqlExecutor): Promise<BkEvaluationEntry[]> {
  return db.select<BkEvaluationEntry[]>(
    'SELECT * FROM bk_evaluations ORDER BY tanggal_evaluasi DESC, id DESC;',
  );
}

export async function saveBkEvaluation(
  db: SqlExecutor,
  input: {
    id?: number;
    rpl_id?: number | null;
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
    proses_catatan: string;
    hasil_understanding_pct: number;
    hasil_comfortable_pct: number;
    hasil_action_pct: number;
    hasil_catatan: string;
    analisis_hasil: string;
    rekomendasi_tindak_lanjut: string;
  },
): Promise<BkEvaluationEntry> {
  if (isTauriRuntime()) {
    return invoke<BkEvaluationEntry>('bk_save_evaluation', {
      input: {
        id: input.id ?? null,
        rplId: input.rpl_id ?? null,
        judulProgram: input.judul_program,
        periode: input.periode,
        tanggalEvaluasi: input.tanggal_evaluasi,
        bidangLayanan: input.bidang_layanan,
        komponenLayanan: input.komponen_layanan,
        sasaran: input.sasaran,
        prosesSintaksJson: input.proses_sintaks_json,
        prosesKesesuaianWaktu: input.proses_kesesuaian_waktu,
        prosesKesesuaianMedia: input.proses_kesesuaian_media,
        prosesAntusiasmeSiswa: input.proses_antusiasme_siswa,
        prosesCatatan: input.proses_catatan,
        hasilUnderstandingPct: input.hasil_understanding_pct,
        hasilComfortablePct: input.hasil_comfortable_pct,
        hasilActionPct: input.hasil_action_pct,
        hasilCatatan: input.hasil_catatan,
        analisisHasil: input.analisis_hasil,
        rekomendasiTindakLanjut: input.rekomendasi_tindak_lanjut,
      },
    });
  }

  const metrics = computeBkEvaluationMetrics({
    sintaksJson: input.proses_sintaks_json,
    waktu: input.proses_kesesuaian_waktu,
    media: input.proses_kesesuaian_media,
    antusiasme: input.proses_antusiasme_siswa,
    understanding: input.hasil_understanding_pct,
    comfortable: input.hasil_comfortable_pct,
    action: input.hasil_action_pct,
  });
  const bidang = normalizeDomain(input.bidang_layanan);
  const komponen = normalizeComponent4(input.komponen_layanan);
  const tanggal = input.tanggal_evaluasi.trim() || new Date().toISOString().slice(0, 10);

  let targetId = input.id;
  if (targetId) {
    await db.execute(
      `UPDATE bk_evaluations SET
        rpl_id = $1, judul_program = $2, periode = $3, tanggal_evaluasi = $4,
        bidang_layanan = $5, komponen_layanan = $6, sasaran = $7,
        proses_sintaks_json = $8, proses_kesesuaian_waktu = $9,
        proses_kesesuaian_media = $10, proses_antusiasme_siswa = $11,
        proses_persentase = $12, proses_catatan = $13,
        hasil_understanding_pct = $14, hasil_comfortable_pct = $15,
        hasil_action_pct = $16, hasil_ketuntasan_pct = $17,
        hasil_kategori = $18, hasil_catatan = $19,
        analisis_hasil = $20, rekomendasi_tindak_lanjut = $21, updated_at = datetime('now')
      WHERE id = $22;`,
      [
        input.rpl_id ?? null,
        input.judul_program.trim(),
        input.periode.trim(),
        tanggal,
        bidang,
        komponen,
        input.sasaran.trim(),
        input.proses_sintaks_json,
        metrics.waktu,
        metrics.media,
        metrics.antusiasme,
        metrics.prosesPersentase,
        input.proses_catatan.trim(),
        metrics.understanding,
        metrics.comfortable,
        metrics.action,
        metrics.hasilKetuntasanPct,
        metrics.hasilKategori,
        input.hasil_catatan.trim(),
        input.analisis_hasil.trim(),
        input.rekomendasi_tindak_lanjut.trim(),
        targetId,
      ],
    );
  } else {
    const res = await db.execute(
      `INSERT INTO bk_evaluations (
        rpl_id, judul_program, periode, tanggal_evaluasi, bidang_layanan, komponen_layanan, sasaran,
        proses_sintaks_json, proses_kesesuaian_waktu, proses_kesesuaian_media, proses_antusiasme_siswa,
        proses_persentase, proses_catatan, hasil_understanding_pct, hasil_comfortable_pct,
        hasil_action_pct, hasil_ketuntasan_pct, hasil_kategori, hasil_catatan,
        analisis_hasil, rekomendasi_tindak_lanjut
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21);`,
      [
        input.rpl_id ?? null,
        input.judul_program.trim(),
        input.periode.trim(),
        tanggal,
        bidang,
        komponen,
        input.sasaran.trim(),
        input.proses_sintaks_json,
        metrics.waktu,
        metrics.media,
        metrics.antusiasme,
        metrics.prosesPersentase,
        input.proses_catatan.trim(),
        metrics.understanding,
        metrics.comfortable,
        metrics.action,
        metrics.hasilKetuntasanPct,
        metrics.hasilKategori,
        input.hasil_catatan.trim(),
        input.analisis_hasil.trim(),
        input.rekomendasi_tindak_lanjut.trim(),
      ],
    );
    targetId = res.lastInsertId ?? 0;
  }
  const saved = await db.select<BkEvaluationEntry[]>('SELECT * FROM bk_evaluations WHERE id = $1;', [
    targetId,
  ]);
  return saved[0];
}

export async function deleteBkEvaluation(db: SqlExecutor, id: number): Promise<void> {
  await db.execute('DELETE FROM bk_evaluations WHERE id = $1;', [id]);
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
  const counselorId = input.counselor_id?.trim() || null;
  if (input.id) {
    await db.execute(
      `UPDATE counseling_records SET
        student_id = $1, session_date = $2, session_number = $3, service_type = $4,
        referral_source = $5, symptoms = $6, diagnosis = $7, counseling_approach = $8,
        summary = $9, follow_up_plan = $10, next_session_date = $11,
        counselor_id = COALESCE($12, counselor_id), updated_at = datetime('now')
      WHERE id = $13;`,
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
        counselorId,
        input.id,
      ],
    );
    return input.id;
  }
  const res = await db.execute(
    `INSERT INTO counseling_records (
      student_id, session_date, session_number, service_type, referral_source,
      symptoms, diagnosis, counseling_approach, summary, follow_up_plan, next_session_date,
      counselor_id, updated_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,datetime('now'));`,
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
      counselorId,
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

// ==================== DOKUMEN KASUS & LEGALITAS POP BK ====================

export async function listBkCaseDocuments(
  db: SqlExecutor,
  docType?: BkCaseDocType,
  studentId?: number,
): Promise<BkCaseDocument[]> {
  if (isTauriRuntime()) {
    return invoke<BkCaseDocument[]>('bk_list_case_documents', {
      docType: docType ?? null,
      studentId: studentId ?? null,
    });
  }
  const rows = await db.select<BkCaseDocument[]>(
    'SELECT * FROM bk_case_documents ORDER BY event_date DESC, id DESC;',
  );
  return rows.filter((r) => {
    if (docType && r.doc_type !== docType) return false;
    if (studentId && r.student_id !== studentId) return false;
    return true;
  });
}

export async function nextBkCaseDocumentNumber(
  db: SqlExecutor,
  docType: BkCaseDocType,
  eventDate?: string,
): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>('bk_next_case_document_number', {
      docType,
      eventDate: eventDate ?? null,
    });
  }
  const effDate = (eventDate ?? '').trim() || new Date().toISOString().slice(0, 10);
  const year = effDate.slice(0, 4);
  const all = await listBkCaseDocuments(db);
  const existingSet = new Set(all.map((d) => d.document_number.trim().toLowerCase()));
  let maxSeq = 0;
  let count = 0;
  for (const d of all) {
    if (d.doc_type !== docType) continue;
    if (!d.event_date.startsWith(year) && !d.document_number.includes(`/${year}`)) continue;
    count += 1;
    const firstSeg = Number(d.document_number.split('/')[0]);
    if (Number.isFinite(firstSeg) && firstSeg > maxSeq) maxSeq = firstSeg;
  }
  let seq = Math.max(maxSeq, count) + 1;
  while (true) {
    const candidate = formatCaseDocNumber(seq, docType, effDate);
    if (!existingSet.has(candidate.toLowerCase())) return candidate;
    seq += 1;
  }
}

export async function saveBkCaseDocument(
  db: SqlExecutor,
  input: SaveBkCaseDocumentInput,
): Promise<SaveBkCaseDocumentResult> {
  if (isTauriRuntime()) {
    return invoke<SaveBkCaseDocumentResult>('bk_save_case_document', {
      input: {
        id: input.id ?? null,
        docType: input.doc_type,
        documentNumber: input.document_number ?? null,
        studentId: input.student_id,
        eventDate: input.event_date,
        eventTime: input.event_time,
        location: input.location,
        payloadJson: input.payload_json,
        summary: input.summary ?? '',
        counselorId: input.counselor_id ?? null,
        syncToJournal: Boolean(input.sync_to_journal),
      },
    });
  }

  const all = await listBkCaseDocuments(db);
  const rawNum = (input.document_number ?? '').trim();
  const docNumber = rawNum || (await nextBkCaseDocumentNumber(db, input.doc_type, input.event_date));
  const collision = all.find(
    (d) =>
      d.document_number.trim().toLowerCase() === docNumber.toLowerCase() &&
      d.id !== (input.id ?? 0),
  );
  if (collision) {
    throw new Error(
      `Nomor dokumen '${docNumber}' sudah digunakan. Gunakan nomor lain atau klik tombol nomor otomatis.`,
    );
  }

  const parsedPayload = JSON.parse(input.payload_json || '{}') as HomeVisitDocPayload & CaseConferenceDocPayload;
  const studentRows = input.student_id
    ? await db.select<Student[]>('SELECT * FROM students WHERE id = $1;', [input.student_id])
    : [];
  const student = studentRows[0] ?? null;
  const summary = (input.summary ?? '').trim() || buildCaseDocSummary(input.doc_type, parsedPayload, student);
  const eventDate = input.event_date.trim() || new Date().toISOString().slice(0, 10);

  let docId = input.id ?? 0;
  const counselorId = input.counselor_id?.trim() || null;
  if (docId > 0) {
    await db.execute(
      `UPDATE bk_case_documents SET
        doc_type = $1, document_number = $2, student_id = $3, event_date = $4,
        event_time = $5, location = $6, payload_json = $7, summary = $8,
        counselor_id = COALESCE($9, counselor_id), updated_at = datetime('now')
       WHERE id = $10;`,
      [
        input.doc_type,
        docNumber,
        input.student_id,
        eventDate,
        input.event_time.trim(),
        input.location.trim(),
        input.payload_json,
        summary,
        counselorId,
        docId,
      ],
    );
  } else {
    const res = await db.execute(
      `INSERT INTO bk_case_documents (
        doc_type, document_number, student_id, event_date, event_time,
        location, payload_json, summary, counselor_id, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,datetime('now'));`,
      [
        input.doc_type,
        docNumber,
        input.student_id,
        eventDate,
        input.event_time.trim(),
        input.location.trim(),
        input.payload_json,
        summary,
        counselorId,
      ],
    );
    docId = res.lastInsertId ?? 0;
  }

  const savedRows = await db.select<BkCaseDocument[]>('SELECT * FROM bk_case_documents WHERE id = $1;', [docId]);
  const document = savedRows[0];
  let journalEntry: BkJournalEntry | null = null;

  if (input.sync_to_journal && (input.doc_type === 'home_visit' || input.doc_type === 'case_conference')) {
    const isFemale = (student?.gender ?? '').toUpperCase() === 'P';
    const sasaran = student
      ? `${student.full_name} (${student.class_name})`
      : parsedPayload.studentName || 'Konseli';
    const uraian =
      input.doc_type === 'home_visit'
        ? (parsedPayload.purpose || parsedPayload.familyEnvironmentFindings || `Kunjungan Rumah ${docNumber}`)
        : (parsedPayload.problemDescription || `Konferensi Kasus ${docNumber}`);
    const hasil =
      input.doc_type === 'home_visit'
        ? (parsedPayload.agreementPlan || 'Kunjungan rumah terlaksana.')
        : (parsedPayload.jointDecision || 'Konferensi kasus terlaksana.');
    const jId = await saveBkJournal(db, {
      tanggal: eventDate,
      waktu_jp: input.event_time.trim() || '1 JP (45 Menit)',
      bidang_layanan: inferDomainFromText(`${uraian} ${hasil}`),
      komponen_layanan: 'Layanan Responsif',
      jenis_kegiatan:
        input.doc_type === 'home_visit'
          ? `Kunjungan Rumah (Home Visit) — ${docNumber}`
          : `Konferensi Kasus — ${docNumber}`,
      sasaran,
      jumlah_peserta: 1,
      jumlah_laki: isFemale ? 0 : 1,
      jumlah_perempuan: isFemale ? 1 : 0,
      uraian_kegiatan: uraian,
      hasil_tindak_lanjut: hasil,
      source_type: input.doc_type,
      source_id: docId,
      counselor_id: counselorId,
    });
    const jRows = await db.select<BkJournalEntry[]>('SELECT * FROM bk_journals WHERE id = $1;', [jId]);
    journalEntry = jRows[0] ?? null;
  }

  return { document, journalEntry };
}

export async function deleteBkCaseDocument(db: SqlExecutor, id: number): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('bk_delete_case_document', { id });
    return;
  }
  await db.execute('DELETE FROM bk_case_documents WHERE id = $1;', [id]);
}

// ==================== MULTI-GURU BK, PEMBAGIAN ROMBEL & DASBOR KEPALA SEKOLAH ====================

interface RawCounselorRow {
  id: string;
  name: string;
  nip?: string;
  role?: string;
  phone?: string;
  is_active?: number;
  created_at?: string;
  updated_at?: string;
}

interface RawClassAssignmentRow {
  id: string;
  counselor_id: string;
  academic_year: string;
  class_name: string;
  created_at?: string;
}

function inferGradeFromClass(gradeLevel: string | undefined, className: string): string {
  const explicit = (gradeLevel ?? '').trim();
  if (explicit) return explicit;
  const upper = className.trim().toUpperCase();
  for (const prefix of ['XII', 'XI', 'X', 'IX', 'VIII', 'VII', 'VI', 'V', 'IV', 'III', 'II', 'I', '12', '11', '10', '9', '8', '7']) {
    if (upper.startsWith(prefix)) {
      const next = upper.slice(prefix.length, prefix.length + 1);
      if (!next || !/[A-Z0-9]/.test(next)) return prefix;
    }
  }
  return upper.split(/[^A-Z0-9]+/)[0] || 'Umum';
}

export async function listBkCounselors(
  db: SqlExecutor,
  includeInactive = true,
): Promise<BkCounselor[]> {
  if (isTauriRuntime()) {
    return invoke<BkCounselor[]>('bk_list_counselors', { includeInactive });
  }
  const rows = await db.select<RawCounselorRow[]>('SELECT * FROM bk_counselors;');
  const mapped: BkCounselor[] = rows
    .map((r) => ({
      id: r.id,
      name: r.name,
      nip: r.nip ?? '',
      role: r.role === 'koordinator' ? 'koordinator' : 'guru_bk',
      phone: r.phone ?? '',
      isActive: (r.is_active ?? 1) !== 0,
      createdAt: r.created_at ?? '',
      updatedAt: r.updated_at ?? '',
    }))
    .filter((c) => includeInactive || c.isActive);
  return mapped.sort((a, b) => {
    if (a.role !== b.role) return a.role === 'koordinator' ? -1 : 1;
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    return a.name.localeCompare(b.name, 'id');
  });
}

export async function saveBkCounselor(
  db: SqlExecutor,
  input: SaveBkCounselorInput,
): Promise<BkCounselor> {
  if (isTauriRuntime()) {
    return invoke<BkCounselor>('bk_save_counselor', {
      input: {
        id: input.id ?? null,
        name: input.name,
        nip: input.nip ?? '',
        role: input.role ?? 'guru_bk',
        phone: input.phone ?? '',
        isActive: input.isActive ?? true,
      },
    });
  }
  const name = input.name.trim();
  if (!name) throw new Error('Nama Guru BK wajib diisi.');
  const nip = (input.nip ?? '').trim();
  const role = input.role === 'koordinator' ? 'koordinator' : 'guru_bk';
  const phone = (input.phone ?? '').trim();
  const isActive = input.isActive ?? true;
  const existing = await listBkCounselors(db, true);

  if (input.id) {
    if (!isActive && existing.filter((c) => c.isActive && c.id !== input.id).length === 0) {
      throw new Error('Minimal harus ada satu Guru BK aktif di sekolah.');
    }
    await db.execute(
      `UPDATE bk_counselors SET name = $1, nip = $2, role = $3, phone = $4, is_active = $5, updated_at = datetime('now') WHERE id = $6;`,
      [name, nip, role, phone, isActive ? 1 : 0, input.id],
    );
    const updated = (await listBkCounselors(db, true)).find((c) => c.id === input.id);
    if (!updated) throw new Error('Data Guru BK tidak ditemukan.');
    return updated;
  }

  const newId = `cns-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
  await db.execute(
    `INSERT INTO bk_counselors (id, name, nip, role, phone, is_active, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,datetime('now'),datetime('now'));`,
    [newId, name, nip, role, phone, isActive ? 1 : 0],
  );
  const created = (await listBkCounselors(db, true)).find((c) => c.id === newId);
  if (!created) throw new Error('Gagal menyimpan Guru BK baru.');
  return created;
}

export async function setBkCounselorActive(
  db: SqlExecutor,
  id: string,
  isActive: boolean,
): Promise<BkCounselor> {
  if (isTauriRuntime()) {
    return invoke<BkCounselor>('bk_set_counselor_active', { id, isActive });
  }
  const existing = await listBkCounselors(db, true);
  if (!isActive && existing.filter((c) => c.isActive && c.id !== id).length === 0) {
    throw new Error('Minimal harus ada satu Guru BK aktif di sekolah.');
  }
  await db.execute(`UPDATE bk_counselors SET is_active = $1, updated_at = datetime('now') WHERE id = $2;`, [
    isActive ? 1 : 0,
    id,
  ]);
  const updated = (await listBkCounselors(db, true)).find((c) => c.id === id);
  if (!updated) throw new Error('Data Guru BK tidak ditemukan.');
  return updated;
}

export async function listBkClassAssignments(
  db: SqlExecutor,
  academicYear: string,
): Promise<BkClassAssignment[]> {
  if (isTauriRuntime()) {
    return invoke<BkClassAssignment[]>('bk_list_class_assignments', { academicYear });
  }
  const [rawRows, counselors] = await Promise.all([
    db.select<RawClassAssignmentRow[]>('SELECT * FROM bk_class_assignments;'),
    listBkCounselors(db, true),
  ]);
  const nameById = new Map(counselors.map((c) => [c.id, c.name]));
  const yr = academicYear.trim();
  return rawRows
    .filter((r) => !yr || r.academic_year === yr)
    .map((r) => ({
      id: r.id,
      counselorId: r.counselor_id,
      counselorName: nameById.get(r.counselor_id) ?? '',
      academicYear: r.academic_year,
      className: r.class_name,
      createdAt: r.created_at ?? '',
    }))
    .sort((a, b) => a.className.localeCompare(b.className, 'id', { numeric: true }));
}

export async function getClassAssignmentMatrix(
  db: SqlExecutor,
  academicYear: string,
): Promise<ClassAssignmentMatrixRow[]> {
  if (isTauriRuntime()) {
    return invoke<ClassAssignmentMatrixRow[]>('bk_get_class_assignment_matrix', { academicYear });
  }
  const [students, assignments] = await Promise.all([
    listStudents(db),
    listBkClassAssignments(db, academicYear),
  ]);
  const map = new Map<string, { className: string; gradeLevel: string; studentCount: number }>();
  for (const s of students) {
    if (!isStudentActive(s) || !s.class_name.trim()) continue;
    const key = normalizeClassToken(s.class_name);
    const cur = map.get(key) ?? {
      className: s.class_name.trim(),
      gradeLevel: inferGradeFromClass(s.grade_level, s.class_name),
      studentCount: 0,
    };
    cur.studentCount += 1;
    map.set(key, cur);
  }
  const asgByKey = new Map<string, BkClassAssignment>();
  for (const a of assignments) {
    const key = normalizeClassToken(a.className);
    asgByKey.set(key, a);
    if (!map.has(key)) {
      map.set(key, {
        className: a.className,
        gradeLevel: inferGradeFromClass('', a.className),
        studentCount: 0,
      });
    }
  }
  return Array.from(map.entries())
    .map(([key, info]) => {
      const asg = asgByKey.get(key);
      return {
        className: info.className,
        gradeLevel: info.gradeLevel,
        studentCount: info.studentCount,
        assignmentId: asg?.id ?? null,
        counselorId: asg?.counselorId ?? null,
        counselorName: asg?.counselorName ?? null,
      };
    })
    .sort((a, b) => a.className.localeCompare(b.className, 'id', { numeric: true }));
}

export async function assignClassCounselor(
  db: SqlExecutor,
  input: { academicYear: string; className: string; counselorId: string | null },
): Promise<BkClassAssignment | null> {
  if (isTauriRuntime()) {
    return invoke<BkClassAssignment | null>('bk_assign_class_counselor', { input });
  }
  const academicYear = input.academicYear.trim();
  const className = input.className.trim();
  if (!academicYear || !className) {
    throw new Error('Tahun pelajaran dan nama rombel wajib diisi.');
  }
  if (!input.counselorId?.trim()) {
    await db.execute(
      'DELETE FROM bk_class_assignments WHERE academic_year = $1 AND class_name = $2;',
      [academicYear, className],
    );
    return null;
  }
  const cid = input.counselorId.trim();
  const counselors = await listBkCounselors(db, true);
  const found = counselors.find((c) => c.id === cid);
  if (!found || !found.isActive) {
    throw new Error('Guru BK tidak ditemukan atau berstatus nonaktif.');
  }
  const newId = `asg-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
  await db.execute(
    `INSERT INTO bk_class_assignments (id, counselor_id, academic_year, class_name, created_at)
     VALUES ($1,$2,$3,$4,datetime('now'))
     ON CONFLICT(academic_year, class_name) DO UPDATE SET counselor_id = excluded.counselor_id;`,
    [newId, cid, academicYear, className],
  );
  const list = await listBkClassAssignments(db, academicYear);
  return list.find((a) => a.className === className) ?? null;
}

export async function getPrincipalDashboardSummary(
  db: SqlExecutor,
  filter: { academicYear: string; semester?: string },
): Promise<PrincipalDashboardSummary> {
  if (isTauriRuntime()) {
    return invoke<PrincipalDashboardSummary>('bk_get_principal_dashboard_summary', {
      filter: {
        academicYear: filter.academicYear,
        semester: filter.semester ?? 'ALL',
      },
    });
  }

  // Fallback agregasi mode peramban web (hanya mengembalikan hitungan agregat non-rahasia)
  const [
    settings,
    students,
    counselors,
    assignments,
    rpls,
    journals,
    counseling,
    caseDocs,
    homeVisits,
    akpdQuestions,
    akpdResponses,
    behaviorLogs,
    sociometry,
  ] = await Promise.all([
    getSchoolSettings(db),
    listStudents(db),
    listBkCounselors(db, false),
    listBkClassAssignments(db, filter.academicYear),
    listRplDocuments(db),
    listBkJournals(db),
    listCounselingRecords(db),
    listBkCaseDocuments(db),
    listHomeVisits(db),
    listAkpdQuestions(db),
    listAkpdResponses(db, filter.academicYear),
    listBehaviorLogs(db),
    listSociometrySessions(db),
  ]);

  const sem = filter.semester === 'Ganjil' || filter.semester === 'Genap' ? filter.semester : 'ALL';
  const periodMode = sem === 'Ganjil' ? 'Semester Ganjil' : sem === 'Genap' ? 'Semester Genap' : 'Tahun Pelajaran';
  const activeStudents = students.filter((s) => isStudentActive(s));
  const activeClassKeys = new Set(activeStudents.map((s) => normalizeClassToken(s.class_name)).filter(Boolean));
  const classToCounselor = new Map(assignments.map((a) => [normalizeClassToken(a.className), a.counselorId]));
  const warnings = computeEarlyWarnings({
    students: activeStudents,
    akpdResponses,
    akpdQuestions,
    sociometrySessions: sociometry,
    behaviorLogs,
  });
  const warningIds = new Set(warnings.map((w) => w.student.id));
  const periodReport = aggregateServiceActivityReport({
    mode: periodMode,
    monthKey: '',
    academicYear: filter.academicYear,
    journals,
    rplDocuments: rpls,
    counselingRecords: counseling,
    students,
  });
  const filteredRpls = rpls.filter(
    (r) => r.academic_year === filter.academicYear && (sem === 'ALL' || r.semester === sem),
  );
  const rplTerlaksana = filteredRpls.filter((r) => r.status === 'terlaksana').length;
  const rplTerjadwal = filteredRpls.filter((r) => r.status === 'terjadwal').length;
  const rplDraft = filteredRpls.filter((r) => !r.status || r.status === 'draft').length;
  const rplTertunda = filteredRpls.filter((r) => r.status === 'tertunda').length;

  const qById = new Map(akpdQuestions.map((q) => [q.id, q]));
  const activeStudentIdSet = new Set(activeStudents.map((s) => s.id));
  const activeResps = akpdResponses.filter((r) => activeStudentIdSet.has(r.student_id));
  const itemCounts = new Map<string, number>();
  const domAffected: Record<string, Set<number>> = { Pribadi: new Set(), Sosial: new Set(), Belajar: new Set(), Karier: new Set() };
  for (const resp of activeResps) {
    try {
      const ids = JSON.parse(resp.answers_json) as string[];
      for (const qid of new Set(ids)) {
        itemCounts.set(qid, (itemCounts.get(qid) ?? 0) + 1);
        const q = qById.get(qid);
        if (q) domAffected[normalizeDomain(q.domain)].add(resp.student_id);
      }
    } catch {
      // Abaikan JSON rusak
    }
  }

  const studentMap = new Map(activeStudents.map((s) => [s.id, s]));
  const gradeMap = new Map<string, { classes: Set<string>; students: number; ew: number; rplTotal: number; rplDone: number; services: number }>();
  for (const s of activeStudents) {
    const gr = inferGradeFromClass(s.grade_level, s.class_name);
    const cur = gradeMap.get(gr) ?? { classes: new Set(), students: 0, ew: 0, rplTotal: 0, rplDone: 0, services: 0 };
    if (s.class_name.trim()) cur.classes.add(normalizeClassToken(s.class_name));
    cur.students += 1;
    if (warningIds.has(s.id)) cur.ew += 1;
    gradeMap.set(gr, cur);
  }
  for (const r of filteredRpls) {
    const ckey = normalizeClassToken(r.target_class);
    if (!ckey || ckey === 'semuakelas') continue;
    const gr = inferGradeFromClass('', r.target_class);
    const cur = gradeMap.get(gr) ?? { classes: new Set(), students: 0, ew: 0, rplTotal: 0, rplDone: 0, services: 0 };
    cur.rplTotal += 1;
    if (r.status === 'terlaksana') {
      cur.rplDone += 1;
      cur.services += 1;
    }
    gradeMap.set(gr, cur);
  }

  const hvDocs = caseDocs.filter((d) => d.doc_type === 'home_visit').length + homeVisits.length;
  const ccDocs = caseDocs.filter((d) => d.doc_type === 'case_conference').length;
  const rfDocs = caseDocs.filter((d) => d.doc_type === 'referral').length;
  const icDocs = caseDocs.filter((d) => d.doc_type === 'informed_consent').length;

  return {
    academicYear: filter.academicYear,
    semester: sem,
    schoolName: settings.school_name,
    educationLevel: settings.education_level,
    principalName: settings.principal_name,
    principalNip: settings.principal_nip,
    coordinatorName: settings.coordinator_name,
    keyMetrics: {
      totalActiveStudents: activeStudents.length,
      totalClasses: activeClassKeys.size,
      activeCounselorsCount: counselors.length,
      unassignedClassesCount: Array.from(activeClassKeys).filter((k) => !classToCounselor.has(k)).length,
      totalServicesRealized: periodReport.totalRealisasi,
      rplTotal: filteredRpls.length,
      rplTerlaksana,
      rplTerjadwal,
      rplDraft,
      rplTertunda,
      rplCompletionPercent:
        filteredRpls.length > 0 ? Math.round((rplTerlaksana / filteredRpls.length) * 1000) / 10 : 0,
      earlyWarningStudentsCount: warnings.length,
      behaviorEarlyWarningCount: 0,
    },
    counselorWorkloads: counselors.map((c) => {
      const assignedKeys = new Set(assignments.filter((a) => a.counselorId === c.id).map((a) => normalizeClassToken(a.className)));
      return {
        counselorId: c.id,
        counselorName: c.name,
        role: c.role,
        assignedClassesCount: assignedKeys.size,
        assignedStudentsCount: activeStudents.filter((s) => assignedKeys.has(normalizeClassToken(s.class_name))).length,
        idealRatioMaxStudents: 150,
        rplTotal: filteredRpls.filter((r) => (r.counselor_id ? r.counselor_id === c.id : assignedKeys.has(normalizeClassToken(r.target_class)))).length,
        rplTerlaksana: filteredRpls.filter((r) => r.status === 'terlaksana' && (r.counselor_id ? r.counselor_id === c.id : assignedKeys.has(normalizeClassToken(r.target_class)))).length,
        journalServicesCount: journals.filter((j) => (j.counselor_id ? j.counselor_id === c.id : assignedKeys.has(normalizeClassToken(j.sasaran)))).length,
        counselingSessionsCount: counseling.filter((cr) => {
          if (cr.counselor_id) return cr.counselor_id === c.id;
          const st = studentMap.get(cr.student_id);
          return st ? assignedKeys.has(normalizeClassToken(st.class_name)) : false;
        }).length,
        followUpDocsCount: caseDocs.filter((d) => {
          if (d.counselor_id) return d.counselor_id === c.id;
          const st = d.student_id ? studentMap.get(d.student_id) : undefined;
          return st ? assignedKeys.has(normalizeClassToken(st.class_name)) : false;
        }).length,
      };
    }),
    gradeLevelStats: Array.from(gradeMap.entries())
      .sort(([a], [b]) => a.localeCompare(b, 'id'))
      .map(([gradeLevel, g]) => ({
        gradeLevel,
        classesCount: g.classes.size,
        studentsCount: g.students,
        earlyWarningCount: g.ew,
        rplTotal: g.rplTotal,
        rplTerlaksana: g.rplDone,
        servicesRealizedCount: g.services,
      })),
    domainDistribution: periodReport.byBidang.map((b) => ({
      domain: b.key,
      rplCount: b.target,
      journalCount: b.realisasi,
      akpdAffectedStudents: domAffected[b.key]?.size ?? 0,
    })),
    componentDistribution: periodReport.byKomponen.map((c) => ({
      component: c.key,
      rplCount: c.target,
      journalCount: c.realisasi,
    })),
    topAssessmentTrends: Array.from(itemCounts.entries())
      .map(([qid, cnt]) => {
        const q = qById.get(qid);
        if (!q) return null;
        return {
          questionId: qid,
          itemNumber: q.item_number,
          domain: q.domain,
          topic: q.default_rpl_topic || q.statement,
          isCritical: q.is_critical === 1,
          respondentCount: cnt,
          percentage: activeResps.length > 0 ? Math.round((cnt / activeResps.length) * 1000) / 10 : 0,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
      .sort((a, b) => b.respondentCount - a.respondentCount || a.itemNumber - b.itemNumber)
      .slice(0, 8),
    followUpSummary: {
      homeVisitCount: hvDocs,
      caseConferenceCount: ccDocs,
      referralCount: rfDocs,
      informedConsentCount: icDocs,
      totalFollowUps: hvDocs + ccDocs + rfDocs + icDocs,
    },
  };
}

function validateClientLogoDataUrl(raw: string): void {
  const s = (raw ?? '').trim();
  if (!s) return;
  if (!/^data:image\/(png|jpeg|webp);base64,/i.test(s)) {
    throw new Error('Format logo wajib PNG, JPEG, atau WebP.');
  }
  const b64 = s.split(',')[1] ?? '';
  if (Math.floor((b64.length * 3) / 4) > 512 * 1024) {
    throw new Error('Ukuran logo maksimal 512 KB.');
  }
}

export async function saveSchoolLetterhead(
  db: SqlExecutor,
  input: SaveSchoolLetterheadInput,
): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('bk_save_school_letterhead', { input });
    return;
  }
  if (!input.schoolName.trim()) {
    throw new Error('Nama sekolah wajib diisi.');
  }
  validateClientLogoDataUrl(input.logoLeftDataUrl);
  validateClientLogoDataUrl(input.logoRightDataUrl);
  if (input.logoBase64.trim()) validateClientLogoDataUrl(input.logoBase64);
  const line2 = input.institutionHeaderLine2.trim() || input.departmentName.trim();
  const rightLogo = input.logoRightDataUrl.trim() || input.logoBase64.trim();
  const phoneEmail =
    input.phoneEmail.trim() ||
    [input.schoolPhone.trim(), input.schoolEmail.trim()].filter(Boolean).join(' • ');
  await db.execute(
    `UPDATE school_settings SET
      department_name = $1, school_name = $2, npsn = $3, education_level = $4,
      address = $5, phone_email = $6, logo_base64 = $7,
      institution_header_line1 = $8, institution_header_line2 = $9,
      school_phone = $10, school_email = $11, school_website = $12,
      logo_left_data_url = $13, logo_right_data_url = $14,
      principal_name = $15, principal_nip = $16, coordinator_name = $17,
      counselor_name = $18, counselor_nip = $19,
      auto_lock_minutes = $20, confirm_student_delete = $21,
      hide_sidebar_donation = $22, active_academic_year = $23,
      updated_at = datetime('now')
     WHERE id = 1;`,
    [
      line2,
      input.schoolName.trim(),
      input.npsn.trim(),
      input.educationLevel.trim() || 'SMA',
      input.address.trim(),
      phoneEmail,
      rightLogo,
      input.institutionHeaderLine1.trim(),
      line2,
      input.schoolPhone.trim(),
      input.schoolEmail.trim(),
      input.schoolWebsite.trim(),
      input.logoLeftDataUrl.trim(),
      rightLogo,
      input.principalName.trim(),
      input.principalNip.trim(),
      input.coordinatorName.trim(),
      input.counselorName.trim(),
      input.counselorNip.trim(),
      input.autoLockMinutes ?? 5,
      input.confirmStudentDelete ?? 1,
      input.hideSidebarDonation ?? 0,
      input.activeAcademicYear?.trim() || '2026/2027',
    ],
  );
}

export async function createSociometrySessionV2(
  db: SqlExecutor,
  input: CreateSociometrySessionV2Input,
): Promise<number> {
  if (isTauriRuntime()) {
    return invoke<number>('bk_create_sociometry_session_v2', { input });
  }
  const maxC = Math.max(1, Math.min(5, input.maxChoices ?? 3));
  const title = input.title.trim() || input.criterion.trim();
  const res = await db.execute(
    `INSERT INTO sociometry_sessions (
      academic_year, class_name, title, criterion, criteria_question, max_choices,
      session_date, counselor_id, weighting_mode, negative_enabled, negative_criteria,
      max_negative, choices_json
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, '[]');`,
    [
      input.academicYear.trim(),
      input.className.trim(),
      title,
      input.criterion.trim(),
      input.criterion.trim(),
      maxC,
      (input.sessionDate ?? '').trim() || new Date().toISOString().slice(0, 10),
      input.counselorId ?? null,
      input.weightingMode === 'rank' ? 'rank' : 'equal',
      input.negativeEnabled ? 1 : 0,
      input.negativeCriteria?.trim() ?? '',
      Math.max(1, Math.min(3, input.maxNegative ?? 1)),
    ],
  );
  return Number(res.lastInsertId ?? 0);
}

interface RawChoiceRow {
  id?: number;
  session_id: number;
  chooser_student_id: number;
  chosen_student_id: number;
  choice_rank: number;
  choice_type: string;
}

export async function saveSociometryChoicesV2(
  db: SqlExecutor,
  input: SaveSociometryChoicesV2Input,
): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('bk_save_sociometry_choices_v2', { input });
    return;
  }
  const existing = await db.select<RawChoiceRow[]>(
    'SELECT * FROM sociometry_choices WHERE session_id = $1;',
    [input.sessionId],
  );
  const byChooser = new Map<number, SociometryChoice>();
  for (const row of existing) {
    const entry = byChooser.get(row.chooser_student_id) ?? {
      studentId: row.chooser_student_id,
      chosenIds: [],
      rejectedIds: [],
    };
    if (row.choice_type === 'negative') entry.rejectedIds.push(row.chosen_student_id);
    else entry.chosenIds.push(row.chosen_student_id);
    byChooser.set(row.chooser_student_id, entry);
  }
  for (const e of input.entries) {
    byChooser.set(e.chooserStudentId, {
      studentId: e.chooserStudentId,
      chosenIds: e.positiveChosenIds.filter((id) => id !== e.chooserStudentId),
      rejectedIds: (e.negativeChosenIds ?? []).filter((id) => id !== e.chooserStudentId),
      positiveReason: e.positiveReason ?? '',
      negativeReason: e.negativeReason ?? '',
      submittedAt: new Date().toISOString(),
    });
  }

  await db.execute('DELETE FROM sociometry_choices WHERE session_id = $1;', [input.sessionId]);
  const choicesList: SociometryChoice[] = [];
  for (const entry of byChooser.values()) {
    choicesList.push(entry);
    for (let idx = 0; idx < entry.chosenIds.length; idx++) {
      await db.execute(
        `INSERT INTO sociometry_choices (session_id, chooser_student_id, chosen_student_id, choice_rank, choice_type)
         VALUES ($1, $2, $3, $4, 'positive');`,
        [input.sessionId, entry.studentId, entry.chosenIds[idx], idx + 1],
      );
    }
    for (let idx = 0; idx < entry.rejectedIds.length; idx++) {
      await db.execute(
        `INSERT INTO sociometry_choices (session_id, chooser_student_id, chosen_student_id, choice_rank, choice_type)
         VALUES ($1, $2, $3, $4, 'negative');`,
        [input.sessionId, entry.studentId, entry.rejectedIds[idx], idx + 1],
      );
    }
  }
  await db.execute('UPDATE sociometry_sessions SET choices_json = $1 WHERE id = $2;', [
    JSON.stringify(choicesList),
    input.sessionId,
  ]);
}

export async function getSociometryAnalysis(
  db: SqlExecutor,
  sessionId: number,
): Promise<SociometryAnalysisResult> {
  if (isTauriRuntime()) {
    return invoke<SociometryAnalysisResult>('bk_get_sociometry_analysis', { sessionId });
  }
  const sessions = await db.select<SociometrySession[]>(
    'SELECT * FROM sociometry_sessions WHERE id = $1;',
    [sessionId],
  );
  const sess = sessions[0];
  if (!sess) throw new Error(`Sesi sosiometri #${sessionId} tidak ditemukan.`);

  const allStudents = await db.select<Student[]>('SELECT * FROM students ORDER BY full_name ASC;');
  const classKey = normalizeClassToken(sess.class_name);
  const classStudents = allStudents.filter(
    (s) => isStudentActive(s) && normalizeClassToken(s.class_name) === classKey,
  );
  const classIdSet = new Set(classStudents.map((s) => s.id));

  let rows = await db.select<RawChoiceRow[]>(
    'SELECT * FROM sociometry_choices WHERE session_id = $1;',
    [sessionId],
  );
  if (rows.length === 0 && sess.choices_json) {
    try {
      const parsed = JSON.parse(sess.choices_json) as SociometryChoice[];
      rows = [];
      for (const c of parsed) {
        (c.chosenIds ?? []).forEach((tid, idx) =>
          rows.push({ session_id: sessionId, chooser_student_id: c.studentId, chosen_student_id: tid, choice_rank: idx + 1, choice_type: 'positive' }),
        );
        (c.rejectedIds ?? []).forEach((tid, idx) =>
          rows.push({ session_id: sessionId, chooser_student_id: c.studentId, chosen_student_id: tid, choice_rank: idx + 1, choice_type: 'negative' }),
        );
      }
    } catch {
      rows = [];
    }
  }

  const maxChoices = Math.max(1, sess.max_choices || 3);
  const posIn = new Map<number, number>();
  const negIn = new Map<number, number>();
  const weightSum = new Map<number, number>();
  const outgoing = new Map<number, number[]>();
  const respondents = new Set<number>();
  let hasNegative = false;

  for (const r of rows) {
    if (!classIdSet.has(r.chooser_student_id) || !classIdSet.has(r.chosen_student_id)) continue;
    if (r.chooser_student_id === r.chosen_student_id) continue;
    respondents.add(r.chooser_student_id);
    if (r.choice_type === 'negative') {
      hasNegative = true;
      negIn.set(r.chosen_student_id, (negIn.get(r.chosen_student_id) ?? 0) + 1);
      weightSum.set(r.chosen_student_id, (weightSum.get(r.chosen_student_id) ?? 0) - 1);
    } else {
      posIn.set(r.chosen_student_id, (posIn.get(r.chosen_student_id) ?? 0) + 1);
      const pts = sess.weighting_mode === 'rank' ? Math.max(1, maxChoices - r.choice_rank + 1) : 1;
      weightSum.set(r.chosen_student_id, (weightSum.get(r.chosen_student_id) ?? 0) + pts);
      const list = outgoing.get(r.chooser_student_id) ?? [];
      if (!list.includes(r.chosen_student_id)) list.push(r.chosen_student_id);
      outgoing.set(r.chooser_student_id, list);
    }
  }

  const maxPos = Math.max(0, ...classStudents.map((s) => posIn.get(s.id) ?? 0));
  const starThreshold = maxPos >= 2 ? Math.max(2, Math.ceil((maxPos * 2) / 3)) : Number.MAX_SAFE_INTEGER;
  const denom = Math.max(0, classStudents.length - 1);

  const studentScores: SociometryStudentScore[] = classStudents
    .map((s) => {
      const pos = posIn.get(s.id) ?? 0;
      const neg = negIn.get(s.id) ?? 0;
      const idx = denom > 0 ? Math.round((pos / denom) * 1000) / 1000 : 0;
      const category =
        neg > 0 && pos === 0
          ? 'Rejected'
          : pos === 0
            ? 'Isolated'
            : pos >= starThreshold || (maxPos > 0 && pos === maxPos)
              ? 'Star'
              : pos === 1 && classStudents.length >= 6
                ? 'Neglected'
                : 'Average';
      return {
        studentId: s.id,
        fullName: s.full_name,
        nisn: s.nisn,
        className: s.class_name,
        positiveReceived: pos,
        negativeReceived: neg,
        weightedScore: weightSum.get(s.id) ?? 0,
        choiceStatusIndex: idx,
        category,
        outgoingPositiveIds: outgoing.get(s.id) ?? [],
      };
    })
    .sort((a, b) => b.positiveReceived - a.positiveReceived || b.weightedScore - a.weightedScore || a.fullName.localeCompare(b.fullName));

  const nameMap = new Map(classStudents.map((s) => [s.id, s.full_name]));
  const mutualPairs: SociometryMutualPair[] = [];
  for (let i = 0; i < classStudents.length; i++) {
    for (let j = i + 1; j < classStudents.length; j++) {
      const a = classStudents[i].id;
      const b = classStudents[j].id;
      if ((outgoing.get(a) ?? []).includes(b) && (outgoing.get(b) ?? []).includes(a)) {
        mutualPairs.push({
          studentAId: a,
          studentAName: nameMap.get(a) ?? String(a),
          studentBId: b,
          studentBName: nameMap.get(b) ?? String(b),
        });
      }
    }
  }

  return {
    sessionId,
    academicYear: sess.academic_year,
    className: sess.class_name,
    title: sess.title || sess.criteria_question,
    criterion: sess.criterion || sess.criteria_question,
    sessionDate: sess.session_date || (sess.created_at ?? '').slice(0, 10),
    maxChoices,
    totalStudents: classStudents.length,
    respondentsCount: respondents.size,
    hasNegativeChoices: hasNegative,
    stars: studentScores.filter((s) => s.category === 'Star'),
    isolates: studentScores.filter((s) => s.positiveReceived === 0),
    mutualPairs,
    studentScores,
  };
}

interface RawAlumniTracer {
  student_id: string;
  status: string;
  institution_name: string;
  major_or_role: string;
  city: string;
  relevance: string;
  notes: string;
  updated_at: string;
}

export async function listAlumniTracer(
  db: SqlExecutor,
  graduationYear?: string | null,
): Promise<AlumniTracerRow[]> {
  if (isTauriRuntime()) {
    return invoke<AlumniTracerRow[]>('bk_list_alumni_tracer', {
      graduationYear: graduationYear ?? null,
    });
  }
  const yearFilter = (graduationYear ?? '').trim();
  const students = await db.select<Student[]>('SELECT * FROM students ORDER BY full_name ASC;');
  const tracers = await db.select<RawAlumniTracer[]>('SELECT * FROM alumni_tracer;');
  const tracerMap = new Map(tracers.map((t) => [String(t.student_id), t]));
  return students
    .filter((s) => {
      const st = (s.status ?? '').trim().toLowerCase();
      if (st !== 'alumni' && st !== 'lulus' && st !== 'pindah') return false;
      const gy = (s.graduation_year ?? '').trim() || (s.cohort_year ?? '').trim();
      return !yearFilter || yearFilter.toUpperCase() === 'ALL' || gy === yearFilter;
    })
    .map((s) => {
      const sid = String(s.id);
      const t = tracerMap.get(sid);
      return {
        studentId: sid,
        fullName: s.full_name,
        nisn: s.nisn ?? '',
        className: s.class_name,
        graduationYear: (s.graduation_year ?? '').trim() || (s.cohort_year ?? '').trim(),
        status: t?.status || 'belum_terdata',
        institutionName: t?.institution_name || '',
        majorOrRole: t?.major_or_role || '',
        city: t?.city || '',
        relevance: t?.relevance || 'sesuai',
        notes: t?.notes || '',
        updatedAt: t?.updated_at || '',
      };
    });
}

export async function getAlumniTracerSummary(
  db: SqlExecutor,
  graduationYear?: string | null,
): Promise<AlumniTracerSummary> {
  if (isTauriRuntime()) {
    return invoke<AlumniTracerSummary>('bk_get_alumni_tracer_summary', {
      graduationYear: graduationYear ?? null,
    });
  }
  const rows = await listAlumniTracer(db, graduationYear);
  const total = rows.length;
  let kuliah = 0;
  let bekerja = 0;
  let wirausaha = 0;
  let kursus = 0;
  let belum = 0;
  for (const r of rows) {
    if (r.status === 'kuliah') kuliah += 1;
    else if (r.status === 'bekerja') bekerja += 1;
    else if (r.status === 'wirausaha') wirausaha += 1;
    else if (r.status === 'kursus') kursus += 1;
    else belum += 1;
  }
  const pct = (n: number) => (total === 0 ? 0 : Math.round((n / total) * 1000) / 10);
  return {
    graduationYear: (graduationYear ?? '').trim() || 'ALL',
    totalAlumni: total,
    trackedCount: total - belum,
    kuliahCount: kuliah,
    bekerjaCount: bekerja,
    wirausahaCount: wirausaha,
    kursusCount: kursus,
    belumTerdataCount: belum,
    kuliahPct: pct(kuliah),
    bekerjaPct: pct(bekerja),
    wirausahaPct: pct(wirausaha),
    kursusPct: pct(kursus),
    belumTerdataPct: pct(belum),
  };
}

export async function saveAlumniTracer(
  db: SqlExecutor,
  input: SaveAlumniTracerInput,
): Promise<AlumniTracerRow> {
  if (isTauriRuntime()) {
    return invoke<AlumniTracerRow>('bk_save_alumni_tracer', { input });
  }
  await db.execute(
    `INSERT INTO alumni_tracer (
      student_id, status, institution_name, major_or_role, city, relevance, notes, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, datetime('now'))
    ON CONFLICT(student_id) DO UPDATE SET
      status = excluded.status,
      institution_name = excluded.institution_name,
      major_or_role = excluded.major_or_role,
      city = excluded.city,
      relevance = excluded.relevance,
      notes = excluded.notes,
      updated_at = datetime('now');`,
    [
      input.studentId,
      input.status || 'belum_terdata',
      input.institutionName.trim(),
      input.majorOrRole.trim(),
      input.city.trim(),
      input.relevance || 'sesuai',
      input.notes.trim(),
    ],
  );
  const rows = await listAlumniTracer(db, null);
  const found = rows.find((r) => r.studentId === input.studentId);
  if (!found) throw new Error('Siswa belum berstatus alumni.');
  return found;
}

interface RawSpjDoc {
  id: number;
  doc_type: string;
  doc_number: string;
  doc_date: string;
  school_name: string;
  treasurer_name: string;
  treasurer_nip: string;
  principal_name: string;
  principal_nip: string;
  package_description: string;
  amount_idr: number;
  amount_words: string;
  vendor_name: string;
  notes: string;
  created_at: string;
}

function mapSpjRow(r: RawSpjDoc): SpjDocument {
  return {
    id: r.id,
    docType: r.doc_type,
    docNumber: r.doc_number ?? '',
    docDate: r.doc_date,
    schoolName: r.school_name,
    treasurerName: r.treasurer_name ?? '',
    treasurerNip: r.treasurer_nip ?? '',
    principalName: r.principal_name ?? '',
    principalNip: r.principal_nip ?? '',
    packageDescription: r.package_description,
    amountIdr: r.amount_idr,
    amountWords: r.amount_words,
    vendorName: r.vendor_name ?? '',
    notes: r.notes ?? '',
    createdAt: r.created_at ?? '',
  };
}

export async function listSpjDocuments(db: SqlExecutor): Promise<SpjDocument[]> {
  if (isTauriRuntime()) {
    return invoke<SpjDocument[]>('bk_list_spj_documents');
  }
  const rows = await db.select<RawSpjDoc[]>(
    'SELECT * FROM spj_documents ORDER BY doc_date DESC, id DESC;',
  );
  return rows.map(mapSpjRow);
}

export async function saveSpjDocument(
  db: SqlExecutor,
  input: SaveSpjDocumentInput,
): Promise<SpjDocument> {
  if (isTauriRuntime()) {
    return invoke<SpjDocument>('bk_save_spj_document', { input });
  }
  const docType = input.docType === 'kuitansi' ? 'kuitansi' : 'invoice';
  const amount = Math.round(input.amountIdr);
  if (amount <= 0) throw new Error('Nominal Rupiah wajib lebih dari 0.');
  const words = (input.amountWords ?? '').trim() || toTerbilangRupiah(amount);
  const docDate = input.docDate.trim() || new Date().toISOString().slice(0, 10);
  const existing = await db.select<RawSpjDoc[]>('SELECT * FROM spj_documents;');
  const maxSeq = existing.reduce((max, row) => {
    const seq = Number.parseInt((row.doc_number ?? '').split('/')[0], 10);
    return Number.isFinite(seq) && seq > max ? seq : max;
  }, 0);
  const docNumber =
    input.docNumber.trim() ||
    `${String(maxSeq + 1).padStart(3, '0')}/${docType === 'invoice' ? 'INV-BOS' : 'KWT-BOS'}/${docDate.slice(0, 4)}`;

  if (input.id) {
    await db.execute(
      `UPDATE spj_documents SET
        doc_type = $1, doc_number = $2, doc_date = $3, school_name = $4,
        treasurer_name = $5, treasurer_nip = $6, principal_name = $7, principal_nip = $8,
        package_description = $9, amount_idr = $10, amount_words = $11, vendor_name = $12, notes = $13
       WHERE id = $14;`,
      [
        docType,
        docNumber,
        docDate,
        input.schoolName.trim(),
        input.treasurerName.trim(),
        input.treasurerNip.trim(),
        input.principalName.trim(),
        input.principalNip.trim(),
        input.packageDescription.trim(),
        amount,
        words,
        input.vendorName.trim(),
        input.notes.trim(),
        input.id,
      ],
    );
    const list = await listSpjDocuments(db);
    return list.find((d) => d.id === input.id)!;
  }

  const res = await db.execute(
    `INSERT INTO spj_documents (
      doc_type, doc_number, doc_date, school_name, treasurer_name, treasurer_nip,
      principal_name, principal_nip, package_description, amount_idr, amount_words, vendor_name, notes
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13);`,
    [
      docType,
      docNumber,
      docDate,
      input.schoolName.trim(),
      input.treasurerName.trim(),
      input.treasurerNip.trim(),
      input.principalName.trim(),
      input.principalNip.trim(),
      input.packageDescription.trim(),
      amount,
      words,
      input.vendorName.trim(),
      input.notes.trim(),
    ],
  );
  const newId = Number(res.lastInsertId ?? 0);
  const list = await listSpjDocuments(db);
  return list.find((d) => d.id === newId) ?? list[0];
}

export async function deleteSpjDocument(db: SqlExecutor, id: number): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('bk_delete_spj_document', { id });
    return;
  }
  await db.execute('DELETE FROM spj_documents WHERE id = $1;', [id]);
}

const BACKUP_TABLES = [
  'school_settings',
  'students',
  'akpd_questions',
  'akpd_responses',
  'sociometry_sessions',
  'sociometry_choices',
  'other_assessments',
  'custom_instruments',
  'custom_instrument_items',
  'rpl_documents',
  'bk_journals',
  'bk_evaluations',
  'counseling_records',
  'student_inbox',
  'behavior_logs',
  'home_visits',
  'guest_book',
  'generated_letters',
  'bk_case_documents',
  'calendar_events',
  'calendar_integrations',
  'bk_counselors',
  'bk_class_assignments',
  'alumni_tracer',
  'spj_documents',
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
    'phone_email', 'logo_base64', 'institution_header_line1', 'institution_header_line2',
    'school_phone', 'school_email', 'school_website', 'logo_left_data_url',
    'logo_right_data_url', 'principal_name', 'principal_nip', 'coordinator_name',
    'counselor_name', 'counselor_nip', 'counselors_json', 'pin_hash',
    'auto_lock_minutes', 'letter_counter', 'confirm_student_delete',
    'hide_sidebar_donation', 'active_academic_year', 'updated_at',
  ]),
  students: new Set([
    'id', 'nisn', 'nis', 'full_name', 'gender', 'class_name', 'grade_level',
    'cohort_year', 'birth_place_date', 'birth_place', 'birth_date', 'address',
    'parent_name', 'parent_phone', 'father_or_guardian_name', 'mother_name',
    'father_or_guardian_wa', 'mother_wa', 'parent_status', 'living_with',
    'family_condition', 'is_kip', 'risk_flag', 'status', 'graduation_year',
    'intervention_status', 'intervention_updated_at', 'synced_at', 'created_at', 'updated_at',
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
    'id', 'academic_year', 'class_name', 'title', 'criterion', 'criteria_question',
    'max_choices', 'session_date', 'counselor_id', 'weighting_mode', 'negative_enabled',
    'negative_criteria', 'max_negative', 'choices_json', 'synced_at', 'created_at',
  ]),
  sociometry_choices: new Set([
    'id', 'session_id', 'chooser_student_id', 'chosen_student_id', 'choice_rank', 'choice_type',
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
    'catatan_evaluasi', 'google_event_id', 'last_synced_at',
    'satuan_pendidikan', 'kelas_semester', 'jenis_layanan', 'alokasi_waktu',
    'tanggal_pelaksanaan', 'status_pelaksanaan', 'identifikasi_layanan',
    'dimensi_profil_lulusan', 'capaian_layanan', 'tujuan_umum', 'tujuan_khusus',
    'praktik_pedagogis', 'mitra_layanan', 'lingkungan_ruang_fisik',
    'lingkungan_ruang_virtual', 'lingkungan_budaya_belajar', 'pemanfaatan_digital',
    'kegiatan_awal', 'inti_memahami', 'inti_mengaplikasi', 'inti_merefleksi',
    'kegiatan_penutup', 'asesmen_proses', 'asesmen_hasil', 'catatan_tindak_lanjut',
    'counselor_id', 'created_at',
  ]),
  bk_journals: new Set([
    'id', 'tanggal', 'waktu_jp', 'bidang_layanan', 'komponen_layanan',
    'jenis_kegiatan', 'sasaran', 'jumlah_peserta', 'jumlah_laki', 'jumlah_perempuan',
    'uraian_kegiatan', 'hasil_tindak_lanjut', 'source_type', 'source_id', 'counselor_id', 'created_at',
  ]),
  bk_evaluations: new Set([
    'id', 'rpl_id', 'judul_program', 'periode', 'tanggal_evaluasi',
    'bidang_layanan', 'komponen_layanan', 'sasaran', 'proses_sintaks_json',
    'proses_kesesuaian_waktu', 'proses_kesesuaian_media', 'proses_antusiasme_siswa',
    'proses_persentase', 'proses_catatan', 'hasil_understanding_pct',
    'hasil_comfortable_pct', 'hasil_action_pct', 'hasil_ketuntasan_pct',
    'hasil_kategori', 'hasil_catatan', 'analisis_hasil',
    'rekomendasi_tindak_lanjut', 'created_at', 'updated_at',
  ]),
  counseling_records: new Set([
    'id', 'student_id', 'session_date', 'session_number', 'service_type',
    'referral_source', 'symptoms', 'diagnosis', 'counseling_approach', 'summary',
    'follow_up_plan', 'next_session_date', 'counselor_id', 'synced_at', 'updated_at',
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
  bk_case_documents: new Set([
    'id', 'doc_type', 'document_number', 'student_id', 'event_date',
    'event_time', 'location', 'payload_json', 'summary', 'counselor_id', 'created_at', 'updated_at',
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
  bk_counselors: new Set([
    'id', 'name', 'nip', 'role', 'phone', 'is_active', 'created_at', 'updated_at',
  ]),
  bk_class_assignments: new Set([
    'id', 'counselor_id', 'academic_year', 'class_name', 'created_at',
  ]),
  alumni_tracer: new Set([
    'student_id', 'status', 'institution_name', 'major_or_role', 'city',
    'relevance', 'notes', 'updated_at',
  ]),
  spj_documents: new Set([
    'id', 'doc_type', 'doc_number', 'doc_date', 'school_name', 'treasurer_name',
    'treasurer_nip', 'principal_name', 'principal_nip', 'package_description',
    'amount_idr', 'amount_words', 'vendor_name', 'notes', 'created_at',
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

// ==================== ABSENSI QR, POIN PERILAKU & KARTU QR (TAHAP C.2) ====================

export const QR_CARD_PREFIX = 'SBKQR:v1:';

export function formatStudentQrPayload(studentUuid: string): string {
  const clean = studentUuid.trim();
  if (!clean) {
    throw new Error('UUID siswa wajib diisi untuk membuat payload Kartu QR.');
  }
  return `${QR_CARD_PREFIX}${clean}`;
}

export function normalizeAttendanceStatusInput(raw: string): AttendanceStatus {
  const lower = raw.trim().toLowerCase();
  if (lower === 'hadir' || lower === 'terlambat' || lower === 'izin' || lower === 'sakit') {
    return lower;
  }
  if (lower === 'alpa' || lower === 'alpha') {
    return 'alpa';
  }
  throw new Error(`Status kehadiran '${raw}' tidak valid.`);
}

export function normalizeBehaviorPointValue(
  category: string,
  points: number,
): { category: BehaviorPointCategory; points: number } {
  const lower = category.trim().toLowerCase();
  if (lower !== 'prestasi' && lower !== 'pelanggaran') {
    throw new Error(`Kategori poin '${category}' harus 'prestasi' atau 'pelanggaran'.`);
  }
  const num = Math.trunc(Number(points));
  if (!Number.isFinite(num) || num === 0) {
    throw new Error('Nilai poin tidak boleh nol.');
  }
  return {
    category: lower,
    points: lower === 'prestasi' ? Math.abs(num) : -Math.abs(num),
  };
}

function browserUuidV4(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function ensureBrowserColumn(
  db: SqlExecutor,
  table: string,
  column: string,
  alterSql: string,
): Promise<void> {
  const cols = await db.select<Array<{ name: string }>>(`PRAGMA table_info(${table});`);
  if (!cols.some((c) => c.name === column)) {
    await db.execute(alterSql);
  }
}

async function ensureSyncC1BrowserTables(db: SqlExecutor): Promise<void> {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS attendance_logs (
      id TEXT PRIMARY KEY,
      student_id INTEGER NOT NULL,
      student_uuid TEXT NOT NULL,
      academic_year TEXT NOT NULL,
      log_date TEXT NOT NULL,
      check_in_time TEXT,
      status TEXT NOT NULL CHECK (status IN ('hadir', 'terlambat', 'izin', 'sakit', 'alpa')),
      recorded_by_counselor_id TEXT,
      recorded_by_device TEXT NOT NULL DEFAULT 'desktop',
      notes TEXT,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      UNIQUE(student_uuid, log_date)
    );
  `);
  await db.execute(
    `DELETE FROM attendance_logs
     WHERE rowid NOT IN (
       SELECT keep_rowid FROM (
         SELECT rowid AS keep_rowid,
                ROW_NUMBER() OVER (
                  PARTITION BY student_id, log_date
                  ORDER BY CASE WHEN deleted_at IS NULL THEN 0 ELSE 1 END ASC, updated_at DESC, rowid DESC
                ) AS rn
         FROM attendance_logs
       ) WHERE rn = 1
     );`,
  );
  await db.execute(
    `DELETE FROM attendance_logs
     WHERE rowid NOT IN (
       SELECT keep_rowid FROM (
         SELECT rowid AS keep_rowid,
                ROW_NUMBER() OVER (
                  PARTITION BY student_uuid, log_date
                  ORDER BY CASE WHEN deleted_at IS NULL THEN 0 ELSE 1 END ASC, updated_at DESC, rowid DESC
                ) AS rn
         FROM attendance_logs
       ) WHERE rn = 1
     );`,
  );
  await db.execute(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_logs_unique_student_uuid_date ON attendance_logs(student_uuid, log_date);',
  );
  await db.execute(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_logs_unique_student_id_date ON attendance_logs(student_id, log_date);',
  );
  await db.execute(`
    CREATE TABLE IF NOT EXISTS behavior_points (
      id TEXT PRIMARY KEY,
      student_id INTEGER NOT NULL,
      student_uuid TEXT NOT NULL,
      academic_year TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('pelanggaran', 'prestasi')),
      title TEXT NOT NULL,
      points INTEGER NOT NULL,
      notes TEXT,
      recorded_by_counselor_id TEXT,
      recorded_by_device TEXT NOT NULL DEFAULT 'desktop',
      share_with_parent INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );
  `);
  await ensureBrowserColumn(db, 'students', 'sync_uuid', 'ALTER TABLE students ADD COLUMN sync_uuid TEXT;');
  await ensureBrowserColumn(db, 'students', 'deleted_at', 'ALTER TABLE students ADD COLUMN deleted_at TEXT;');
  await ensureBrowserColumn(
    db,
    'bk_class_assignments',
    'deleted_at',
    'ALTER TABLE bk_class_assignments ADD COLUMN deleted_at TEXT;',
  );
  const missing = await db.select<Array<{ id: number }>>(
    "SELECT id FROM students WHERE sync_uuid IS NULL OR trim(sync_uuid) = '';",
  );
  const now = new Date().toISOString();
  for (const row of missing) {
    await db.execute('UPDATE students SET sync_uuid = $1, updated_at = $2 WHERE id = $3;', [
      browserUuidV4(),
      now,
      row.id,
    ]);
  }
}

async function getBrowserActiveYear(db: SqlExecutor): Promise<string> {
  const rows = await db.select<Array<{ active_academic_year?: string }>>(
    'SELECT active_academic_year FROM school_settings WHERE id = 1;',
  );
  return (rows[0]?.active_academic_year ?? '').trim() || '2025/2026';
}

async function resolveBrowserStudent(
  db: SqlExecutor,
  studentId?: number | null,
  studentUuid?: string | null,
): Promise<{
  id: number;
  syncUuid: string;
  fullName: string;
  nisn: string;
  className: string;
  status: string;
}> {
  const cleanUuid = (studentUuid ?? '').trim();
  const rows = cleanUuid
    ? await db.select<
        Array<{
          id: number;
          sync_uuid: string | null;
          full_name: string;
          nisn: string | null;
          class_name: string;
          status: string | null;
        }>
      >(
        'SELECT id, sync_uuid, full_name, nisn, class_name, status FROM students WHERE sync_uuid = $1 AND deleted_at IS NULL LIMIT 1;',
        [cleanUuid],
      )
    : await db.select<
        Array<{
          id: number;
          sync_uuid: string | null;
          full_name: string;
          nisn: string | null;
          class_name: string;
          status: string | null;
        }>
      >(
        'SELECT id, sync_uuid, full_name, nisn, class_name, status FROM students WHERE id = $1 AND deleted_at IS NULL LIMIT 1;',
        [studentId ?? -1],
      );
  const row = rows[0];
  if (!row) {
    throw new Error('Data siswa tidak ditemukan atau sudah dihapus.');
  }
  let syncUuid = (row.sync_uuid ?? '').trim();
  if (!syncUuid) {
    syncUuid = browserUuidV4();
    await db.execute('UPDATE students SET sync_uuid = $1 WHERE id = $2;', [syncUuid, row.id]);
  }
  return {
    id: row.id,
    syncUuid,
    fullName: row.full_name,
    nisn: row.nisn ?? '',
    className: row.class_name,
    status: row.status ?? 'active',
  };
}

async function getBrowserCounselorClassKeys(
  db: SqlExecutor,
  counselorId?: string | null,
  academicYear?: string | null,
): Promise<Set<string> | null> {
  const cid = (counselorId ?? '').trim();
  if (!cid) return null;
  const yr = (academicYear ?? '').trim();
  const rows = await db.select<Array<{ class_name: string; academic_year: string }>>(
    'SELECT class_name, academic_year FROM bk_class_assignments WHERE deleted_at IS NULL AND counselor_id = $1;',
    [cid],
  );
  return new Set(
    rows
      .filter((r) => !yr || r.academic_year === yr)
      .map((r) => normalizeClassToken(r.class_name))
      .filter(Boolean),
  );
}

export async function recordAttendance(
  db: SqlExecutor,
  items: AttendanceEntryInput[],
): Promise<AttendanceLog[]> {
  if (isTauriRuntime()) {
    return invoke<AttendanceLog[]>('bk_record_attendance', { items });
  }
  if (items.length === 0) {
    throw new Error('Daftar absensi tidak boleh kosong.');
  }
  await ensureSyncC1BrowserTables(db);
  const defaultYear = await getBrowserActiveYear(db);
  const now = new Date().toISOString();
  const out: AttendanceLog[] = [];

  for (const item of items) {
    const logDate = item.logDate.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(logDate)) {
      throw new Error('Tanggal absensi harus berformat YYYY-MM-DD.');
    }
    const status = normalizeAttendanceStatusInput(item.status);
    const st = await resolveBrowserStudent(db, item.studentId, item.studentUuid);
    if (!isStudentActive({ status: st.status })) {
      throw new Error(
        `Siswa '${st.fullName}' berstatus alumni/nonaktif dan tidak dapat dicatat absensinya.`,
      );
    }
    const academicYear = (item.academicYear ?? '').trim() || defaultYear;
    const checkInTime = (item.checkInTime ?? '').trim() || null;
    const counselorId = (item.recordedByCounselorId ?? '').trim() || null;
    const device = (item.recordedByDevice ?? '').trim() || 'desktop';
    const notes = (item.notes ?? '').trim() || null;
    const id = browserUuidV4();

    await db.execute(
      'UPDATE attendance_logs SET student_uuid = $1 WHERE student_id = $2 AND log_date = $3 AND student_uuid <> $1;',
      [st.syncUuid, st.id, logDate],
    );

    await db.execute(
      `INSERT INTO attendance_logs (
        id, student_id, student_uuid, academic_year, log_date, check_in_time,
        status, recorded_by_counselor_id, recorded_by_device, notes, updated_at, deleted_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULL)
      ON CONFLICT(student_uuid, log_date) DO UPDATE SET
        student_id = excluded.student_id,
        academic_year = excluded.academic_year,
        check_in_time = excluded.check_in_time,
        status = excluded.status,
        recorded_by_counselor_id = excluded.recorded_by_counselor_id,
        recorded_by_device = excluded.recorded_by_device,
        notes = excluded.notes,
        updated_at = excluded.updated_at,
        deleted_at = NULL;`,
      [id, st.id, st.syncUuid, academicYear, logDate, checkInTime, status, counselorId, device, notes, now],
    );
    const saved = await db.select<Array<{ id: string }>>(
      'SELECT id FROM attendance_logs WHERE student_uuid = $1 AND log_date = $2;',
      [st.syncUuid, logDate],
    );
    out.push({
      id: saved[0]?.id ?? id,
      studentId: st.id,
      studentUuid: st.syncUuid,
      studentName: st.fullName,
      nisn: st.nisn,
      className: st.className,
      academicYear,
      logDate,
      checkInTime,
      status,
      recordedByCounselorId: counselorId,
      recordedByDevice: device,
      notes,
      updatedAt: now,
    });
  }
  return out;
}

export async function listAttendance(
  db: SqlExecutor,
  filter: ListAttendanceFilter = {},
): Promise<AttendanceLog[]> {
  if (isTauriRuntime()) {
    return invoke<AttendanceLog[]>('bk_list_attendance', { filter });
  }
  await ensureSyncC1BrowserTables(db);
  const rows = await db.select<
    Array<{
      id: string;
      student_id: number;
      student_uuid: string;
      student_name: string;
      nisn: string | null;
      class_name: string;
      academic_year: string;
      log_date: string;
      check_in_time: string | null;
      status: string;
      recorded_by_counselor_id: string | null;
      recorded_by_device: string;
      notes: string | null;
      updated_at: string;
    }>
  >(
    `SELECT a.id, a.student_id, a.student_uuid, s.full_name AS student_name, s.nisn,
            s.class_name, a.academic_year, a.log_date, a.check_in_time, a.status,
            a.recorded_by_counselor_id, a.recorded_by_device, a.notes, a.updated_at
     FROM attendance_logs a
     JOIN students s ON s.id = a.student_id
     WHERE a.deleted_at IS NULL AND s.deleted_at IS NULL
     ORDER BY a.log_date DESC, s.class_name ASC, s.full_name ASC;`,
  );
  const year = (filter.academicYear ?? '').trim();
  const logDate = (filter.logDate ?? '').trim();
  const startDate = (filter.startDate ?? '').trim();
  const endDate = (filter.endDate ?? '').trim();
  const classKey = (filter.className ?? '').trim() ? normalizeClassToken(filter.className ?? '') : '';
  const allowedClasses = await getBrowserCounselorClassKeys(db, filter.counselorId, year || null);

  return rows
    .filter((r) => {
      if (year && r.academic_year !== year) return false;
      if (logDate && r.log_date !== logDate) return false;
      if (startDate && r.log_date < startDate) return false;
      if (endDate && r.log_date > endDate) return false;
      const rKey = normalizeClassToken(r.class_name);
      if (classKey && rKey !== classKey) return false;
      if (allowedClasses && !allowedClasses.has(rKey)) return false;
      return true;
    })
    .map((r) => ({
      id: r.id,
      studentId: r.student_id,
      studentUuid: r.student_uuid,
      studentName: r.student_name,
      nisn: r.nisn ?? '',
      className: r.class_name,
      academicYear: r.academic_year,
      logDate: r.log_date,
      checkInTime: r.check_in_time,
      status: r.status,
      recordedByCounselorId: r.recorded_by_counselor_id,
      recordedByDevice: r.recorded_by_device,
      notes: r.notes,
      updatedAt: r.updated_at,
    }));
}

export async function deleteAttendance(db: SqlExecutor, id: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('bk_delete_attendance', { id });
    return;
  }
  await ensureSyncC1BrowserTables(db);
  const now = new Date().toISOString();
  await db.execute(
    'UPDATE attendance_logs SET deleted_at = $1, updated_at = $2 WHERE id = $3 AND deleted_at IS NULL;',
    [now, now, id.trim()],
  );
}

export async function addBehaviorPoint(
  db: SqlExecutor,
  input: AddBehaviorPointInput,
): Promise<BehaviorPoint> {
  if (isTauriRuntime()) {
    return invoke<BehaviorPoint>('bk_add_behavior_point', { input });
  }
  await ensureSyncC1BrowserTables(db);
  const title = input.title.trim();
  if (!title) {
    throw new Error('Judul pelanggaran atau prestasi wajib diisi.');
  }
  const { category, points } = normalizeBehaviorPointValue(input.category, input.points);
  const st = await resolveBrowserStudent(db, input.studentId, input.studentUuid);
  const academicYear = (input.academicYear ?? '').trim() || (await getBrowserActiveYear(db));
  const now = new Date().toISOString();
  const occurredAt = (input.occurredAt ?? '').trim() || now.slice(0, 16).replace('T', ' ');
  const notes = (input.notes ?? '').trim() || null;
  const counselorId = (input.recordedByCounselorId ?? '').trim() || null;
  const device = (input.recordedByDevice ?? '').trim() || 'desktop';
  const shareWithParent = input.shareWithParent ?? true;
  const id = browserUuidV4();

  await db.execute(
    `INSERT INTO behavior_points (
      id, student_id, student_uuid, academic_year, occurred_at, category, title, points,
      notes, recorded_by_counselor_id, recorded_by_device, share_with_parent, updated_at, deleted_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NULL);`,
    [
      id,
      st.id,
      st.syncUuid,
      academicYear,
      occurredAt,
      category,
      title,
      points,
      notes,
      counselorId,
      device,
      shareWithParent ? 1 : 0,
      now,
    ],
  );
  return {
    id,
    studentId: st.id,
    studentUuid: st.syncUuid,
    studentName: st.fullName,
    nisn: st.nisn,
    className: st.className,
    academicYear,
    occurredAt,
    category,
    title,
    points,
    notes,
    recordedByCounselorId: counselorId,
    recordedByDevice: device,
    shareWithParent,
    updatedAt: now,
  };
}

export async function listBehaviorPoints(
  db: SqlExecutor,
  filter: ListBehaviorPointsFilter = {},
): Promise<BehaviorPoint[]> {
  if (isTauriRuntime()) {
    return invoke<BehaviorPoint[]>('bk_list_behavior_points', { filter });
  }
  await ensureSyncC1BrowserTables(db);
  const rows = await db.select<
    Array<{
      id: string;
      student_id: number;
      student_uuid: string;
      student_name: string;
      nisn: string | null;
      class_name: string;
      academic_year: string;
      occurred_at: string;
      category: string;
      title: string;
      points: number;
      notes: string | null;
      recorded_by_counselor_id: string | null;
      recorded_by_device: string;
      share_with_parent: number;
      updated_at: string;
    }>
  >(
    `SELECT b.id, b.student_id, b.student_uuid, s.full_name AS student_name, s.nisn,
            s.class_name, b.academic_year, b.occurred_at, b.category, b.title, b.points,
            b.notes, b.recorded_by_counselor_id, b.recorded_by_device,
            b.share_with_parent, b.updated_at
     FROM behavior_points b
     JOIN students s ON s.id = b.student_id
     WHERE b.deleted_at IS NULL AND s.deleted_at IS NULL
     ORDER BY b.occurred_at DESC, b.rowid DESC;`,
  );
  const year = (filter.academicYear ?? '').trim();
  const category = (filter.category ?? '').trim().toLowerCase();
  const classKey = (filter.className ?? '').trim() ? normalizeClassToken(filter.className ?? '') : '';
  const allowedClasses = await getBrowserCounselorClassKeys(db, filter.counselorId, year || null);

  return rows
    .filter((r) => {
      if (year && r.academic_year !== year) return false;
      if (filter.studentId && r.student_id !== filter.studentId) return false;
      if (category && r.category.toLowerCase() !== category) return false;
      const rKey = normalizeClassToken(r.class_name);
      if (classKey && rKey !== classKey) return false;
      if (allowedClasses && !allowedClasses.has(rKey)) return false;
      return true;
    })
    .map((r) => ({
      id: r.id,
      studentId: r.student_id,
      studentUuid: r.student_uuid,
      studentName: r.student_name,
      nisn: r.nisn ?? '',
      className: r.class_name,
      academicYear: r.academic_year,
      occurredAt: r.occurred_at,
      category: r.category,
      title: r.title,
      points: Number(r.points) || 0,
      notes: r.notes,
      recordedByCounselorId: r.recorded_by_counselor_id,
      recordedByDevice: r.recorded_by_device,
      shareWithParent: Number(r.share_with_parent) !== 0,
      updatedAt: r.updated_at,
    }));
}

export async function deleteBehaviorPoint(db: SqlExecutor, id: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('bk_delete_behavior_point', { id });
    return;
  }
  await ensureSyncC1BrowserTables(db);
  const now = new Date().toISOString();
  await db.execute(
    'UPDATE behavior_points SET deleted_at = $1, updated_at = $2 WHERE id = $3 AND deleted_at IS NULL;',
    [now, now, id.trim()],
  );
}

export async function getAttendancePointsSummary(
  db: SqlExecutor,
  filter: AttendancePointsSummaryFilter = {},
): Promise<AttendancePointsSummary> {
  if (isTauriRuntime()) {
    return invoke<AttendancePointsSummary>('bk_get_attendance_points_summary', { filter });
  }
  await ensureSyncC1BrowserTables(db);
  const academicYear = (filter.academicYear ?? '').trim() || (await getBrowserActiveYear(db));
  const referenceDate = (filter.referenceDate ?? '').trim() || new Date().toISOString().slice(0, 10);
  const cutoffDate = new Date(`${referenceDate}T00:00:00Z`);
  cutoffDate.setUTCDate(cutoffDate.getUTCDate() - 30);
  const cutoffYmd = cutoffDate.toISOString().slice(0, 10);

  const classKeyFilter = (filter.className ?? '').trim()
    ? normalizeClassToken(filter.className ?? '')
    : '';
  const allowedClasses = await getBrowserCounselorClassKeys(
    db,
    filter.counselorId,
    academicYear,
  );

  const students = await db.select<
    Array<{ id: number; sync_uuid: string | null; full_name: string; class_name: string; status: string | null }>
  >(
    'SELECT id, sync_uuid, full_name, class_name, status FROM students WHERE deleted_at IS NULL ORDER BY class_name ASC, full_name ASC;',
  );
  const summaryMap = new Map<number, EarlyWarningStudent>();
  const orderedIds: number[] = [];
  for (const s of students) {
    if (!isStudentActive(s)) continue;
    const rKey = normalizeClassToken(s.class_name);
    if (classKeyFilter && rKey !== classKeyFilter) continue;
    if (allowedClasses && !allowedClasses.has(rKey)) continue;
    orderedIds.push(s.id);
    summaryMap.set(s.id, {
      studentId: s.id,
      studentUuid: s.sync_uuid ?? '',
      studentName: s.full_name,
      className: s.class_name,
      hadirCount: 0,
      terlambatCount: 0,
      izinCount: 0,
      sakitCount: 0,
      alpaCount: 0,
      recent30dLateOrAlpa: 0,
      achievementPoints: 0,
      violationPoints: 0,
      netPoints: 0,
      isEarlyWarning: false,
      warningReasons: [],
    });
  }

  const attLogs = await listAttendance(db, {
    academicYear,
    className: filter.className,
    counselorId: filter.counselorId,
  });
  for (const a of attLogs) {
    const st = summaryMap.get(a.studentId);
    if (!st) continue;
    const in30d = a.logDate >= cutoffYmd && a.logDate <= referenceDate;
    if (a.status === 'hadir') st.hadirCount += 1;
    else if (a.status === 'terlambat') {
      st.terlambatCount += 1;
      if (in30d) st.recent30dLateOrAlpa += 1;
    } else if (a.status === 'izin') st.izinCount += 1;
    else if (a.status === 'sakit') st.sakitCount += 1;
    else if (a.status === 'alpa') {
      st.alpaCount += 1;
      if (in30d) st.recent30dLateOrAlpa += 1;
    }
  }

  const pointRows = await listBehaviorPoints(db, {
    academicYear,
    className: filter.className,
    counselorId: filter.counselorId,
  });
  for (const p of pointRows) {
    const st = summaryMap.get(p.studentId);
    if (!st) continue;
    if (p.category === 'prestasi') st.achievementPoints += Math.abs(p.points);
    else st.violationPoints += -Math.abs(p.points);
    st.netPoints = st.achievementPoints + st.violationPoints;
  }

  const classMap = new Map<string, ClassAttendancePointSummary>();
  const studentSummaries: EarlyWarningStudent[] = [];
  const earlyWarningStudents: EarlyWarningStudent[] = [];

  for (const sid of orderedIds) {
    const st = summaryMap.get(sid);
    if (!st) continue;
    if (st.recent30dLateOrAlpa >= 3) {
      st.warningReasons.push(`Terlambat/Alpa ${st.recent30dLateOrAlpa}x dalam 30 hari terakhir`);
    }
    if (st.violationPoints <= -30) {
      st.warningReasons.push(`Akumulasi poin pelanggaran ${st.violationPoints} poin`);
    }
    st.isEarlyWarning = st.warningReasons.length > 0;
    studentSummaries.push(st);
    if (st.isEarlyWarning) earlyWarningStudents.push(st);

    const cs = classMap.get(st.className) ?? {
      className: st.className,
      studentCount: 0,
      hadirCount: 0,
      terlambatCount: 0,
      izinCount: 0,
      sakitCount: 0,
      alpaCount: 0,
      achievementPoints: 0,
      violationPoints: 0,
      earlyWarningCount: 0,
    };
    cs.studentCount += 1;
    cs.hadirCount += st.hadirCount;
    cs.terlambatCount += st.terlambatCount;
    cs.izinCount += st.izinCount;
    cs.sakitCount += st.sakitCount;
    cs.alpaCount += st.alpaCount;
    cs.achievementPoints += st.achievementPoints;
    cs.violationPoints += st.violationPoints;
    if (st.isEarlyWarning) cs.earlyWarningCount += 1;
    classMap.set(st.className, cs);
  }

  return {
    academicYear,
    referenceDate,
    totalStudents: studentSummaries.length,
    earlyWarningCount: earlyWarningStudents.length,
    studentSummaries,
    classSummaries: Array.from(classMap.values()).sort((a, b) =>
      a.className.localeCompare(b.className, 'id', { numeric: true }),
    ),
    earlyWarningStudents,
  };
}

export async function listStudentQrCards(
  db: SqlExecutor,
  params: {
    className?: string | null;
    counselorId?: string | null;
    academicYear?: string | null;
  } = {},
): Promise<StudentQrCard[]> {
  if (isTauriRuntime()) {
    return invoke<StudentQrCard[]>('bk_list_student_qr_cards', {
      className: params.className ?? null,
      counselorId: params.counselorId ?? null,
      academicYear: params.academicYear ?? null,
    });
  }
  await ensureSyncC1BrowserTables(db);
  const classKeyFilter = (params.className ?? '').trim()
    ? normalizeClassToken(params.className ?? '')
    : '';
  const allowedClasses = await getBrowserCounselorClassKeys(
    db,
    params.counselorId,
    params.academicYear,
  );
  const rows = await db.select<
    Array<{
      id: number;
      sync_uuid: string | null;
      nisn: string | null;
      full_name: string;
      class_name: string;
      status: string | null;
    }>
  >(
    'SELECT id, sync_uuid, nisn, full_name, class_name, status FROM students WHERE deleted_at IS NULL ORDER BY class_name ASC, full_name ASC;',
  );
  const out: StudentQrCard[] = [];
  for (const r of rows) {
    if (!isStudentActive(r)) continue;
    const rKey = normalizeClassToken(r.class_name);
    if (classKeyFilter && rKey !== classKeyFilter) continue;
    if (allowedClasses && !allowedClasses.has(rKey)) continue;
    let suuid = (r.sync_uuid ?? '').trim();
    if (!suuid) {
      suuid = browserUuidV4();
      await db.execute('UPDATE students SET sync_uuid = $1 WHERE id = $2;', [suuid, r.id]);
    }
    out.push({
      studentId: r.id,
      studentUuid: suuid,
      nisn: r.nisn ?? '',
      fullName: r.full_name,
      className: r.class_name,
      qrPayload: formatStudentQrPayload(suuid),
    });
  }
  return out;
}

// =====================================================================
// Pro Sync Cloud & Lisensi Hybrid (Fase 2.2)
// =====================================================================

export const DEFAULT_PRO_SYNC_API_URL = 'https://sigurubk-api.bimantara-isf.workers.dev';

export const EMPTY_PRO_SYNC_STATUS: ProSyncStatus = {
  apiBaseUrl: DEFAULT_PRO_SYNC_API_URL,
  connected: false,
  schoolId: null,
  npsn: null,
  schoolCode: null,
  schoolName: null,
  deviceId: null,
  deviceName: null,
  role: null,
  plan: null,
  licenseStatus: 'free',
  expiresAt: null,
  gracePeriod: false,
  daysRemaining: null,
  graceDaysRemaining: null,
  devices: null,
  hasE2eeKey: false,
  lastPushAt: null,
  lastPullAt: null,
  lastSyncSummary: null,
  remoteRefreshed: false,
  offlineFallback: false,
  remoteError: null,
  updatedAt: '',
};

export interface ProSyncLicenseSummaryDisplay {
  badgeLabel: string;
  tone: 'neutral' | 'success' | 'warning' | 'danger';
  headline: string;
  detail: string;
}

export function formatProSyncLicenseSummary(status: ProSyncStatus): ProSyncLicenseSummaryDisplay {
  const st = status.licenseStatus;
  if (st === 'grace' || status.gracePeriod) {
    const graceDays = status.graceDaysRemaining;
    const daysText =
      typeof graceDays === 'number' && Number.isFinite(graceDays)
        ? `${Math.max(0, Math.trunc(graceDays))} hari tersisa`
        : 'Masa tenggang aktif';
    return {
      badgeLabel: 'Masa Tenggang 14 Hari',
      tone: 'warning',
      headline: `Masa Tenggang Lisensi (${daysText})`,
      detail:
        'Sinkronisasi cloud tetap berjalan selama masa tenggang. Segera perpanjang lisensi dan buat dokumen SPJ BOS di tab Invoice & Kuitansi.',
    };
  }
  if (st === 'active') {
    const days = status.daysRemaining;
    const daysText =
      typeof days === 'number' && Number.isFinite(days)
        ? `${Math.max(0, Math.trunc(days))} hari lagi`
        : 'Aktif';
    return {
      badgeLabel: 'Pro Sync Aktif',
      tone: 'success',
      headline: `Pro Sync Aktif (${daysText})`,
      detail: status.expiresAt
        ? `Berlaku hingga ${status.expiresAt.slice(0, 10)}.`
        : 'Sinkronisasi cloud & portal wali murid terhubung.',
    };
  }
  if (st === 'expired' || st === 'suspended') {
    const suspended = st === 'suspended';
    return {
      badgeLabel: suspended ? 'Lisensi Ditangguhkan' : 'Lisensi Kedaluwarsa',
      tone: 'danger',
      headline: suspended ? 'Sinkronisasi Cloud Ditangguhkan' : 'Sinkronisasi Cloud Dijeda',
      detail:
        'Sinkronisasi cloud dijeda sementara, tetapi seluruh data brankas lokal tetap 100% utuh dan dapat dipakai offline selamanya.',
    };
  }
  return {
    badgeLabel: 'Mode Gratis (Offline & Wi-Fi LAN)',
    tone: 'neutral',
    headline: 'Mode Gratis (Offline & Wi-Fi LAN)',
    detail:
      'Seluruh fitur administrasi BK desktop, asesmen, RPL, persuratan, dan sinkronisasi Wi-Fi LAN aktif selamanya tanpa batas waktu.',
  };
}

export async function proSyncGetStatus(refreshRemote = false): Promise<ProSyncStatus> {
  if (!isTauriRuntime()) {
    return { ...EMPTY_PRO_SYNC_STATUS };
  }
  return invoke<ProSyncStatus>('pro_sync_get_status', { refreshRemote });
}

export async function proSyncActivateLicense(params: {
  apiBaseUrl?: string;
  npsn: string;
  licenseKey: string;
  deviceName: string;
}): Promise<ProSyncStatus> {
  if (!isTauriRuntime()) {
    throw new Error('Aktivasi Pro Sync Cloud hanya tersedia di aplikasi desktop (Tauri).');
  }
  return invoke<ProSyncStatus>('pro_sync_activate_license', {
    apiBaseUrl: params.apiBaseUrl?.trim() || null,
    npsn: params.npsn,
    licenseKey: params.licenseKey,
    deviceName: params.deviceName,
  });
}

export async function proSyncDisconnect(): Promise<ProSyncStatus> {
  if (!isTauriRuntime()) {
    return { ...EMPTY_PRO_SYNC_STATUS };
  }
  return invoke<ProSyncStatus>('pro_sync_disconnect');
}

export async function proSyncCreatePairingTicket(params: {
  role: 'counselor' | 'piket';
  counselorId?: string | null;
}): Promise<CloudPairingTicket> {
  if (!isTauriRuntime()) {
    throw new Error('Pembuatan tiket pairing cloud hanya tersedia di aplikasi desktop (Tauri).');
  }
  return invoke<CloudPairingTicket>('pro_sync_create_pairing_ticket', {
    role: params.role,
    counselorId: params.counselorId ?? null,
  });
}

export async function proSyncListCloudDevices(): Promise<CloudPairedDevice[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invoke<CloudPairedDevice[]>('pro_sync_list_cloud_devices');
}

export async function proSyncRevokeCloudDevice(deviceId: string): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('Pencabutan perangkat cloud hanya tersedia di aplikasi desktop (Tauri).');
  }
  return invoke<void>('pro_sync_revoke_cloud_device', { deviceId });
}

export async function proSyncSyncNow(): Promise<ProSyncResult> {
  if (!isTauriRuntime()) {
    throw new Error('Sinkronisasi Pro Sync Cloud hanya tersedia di aplikasi desktop (Tauri).');
  }
  return invoke<ProSyncResult>('pro_sync_sync_now');
}

// ==================== KARTU AKSES PORTAL WALI MURID (TAHAP C.3) ====================

export async function listParentPortalCards(params?: {
  className?: string | null;
  academicYear?: string | null;
  counselorId?: string | null;
}): Promise<ParentPortalCard[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invoke<ParentPortalCard[]>('bk_list_parent_portal_cards', {
    className: params?.className ?? null,
    academicYear: params?.academicYear ?? null,
    counselorId: params?.counselorId ?? null,
  });
}

export async function generateParentPortalAccessBatch(
  input: GenerateParentPortalBatchInput = {},
): Promise<GenerateParentPortalBatchResult> {
  if (!isTauriRuntime()) {
    throw new Error('Pembuatan Kartu Akses Portal Wali hanya tersedia di aplikasi desktop (Tauri).');
  }
  return invoke<GenerateParentPortalBatchResult>('bk_generate_parent_portal_access_batch', {
    input: {
      className: input.className ?? null,
      studentIds: input.studentIds ?? null,
      counselorId: input.counselorId ?? null,
      academicYear: input.academicYear ?? null,
    },
  });
}

export async function resetParentPortalAccess(studentId: number): Promise<ParentPortalCard> {
  if (!isTauriRuntime()) {
    throw new Error('Reset PIN/Token Portal Wali hanya tersedia di aplikasi desktop (Tauri).');
  }
  return invoke<ParentPortalCard>('bk_reset_parent_portal_access', { studentId });
}

export async function setParentPortalActive(
  studentId: number,
  isActive: boolean,
): Promise<ParentPortalCard> {
  if (!isTauriRuntime()) {
    throw new Error('Pengaturan status Portal Wali hanya tersedia di aplikasi desktop (Tauri).');
  }
  return invoke<ParentPortalCard>('bk_set_parent_portal_active', { studentId, isActive });
}
