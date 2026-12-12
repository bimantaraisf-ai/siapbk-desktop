import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import ExcelJS from 'exceljs';

async function readTestWorkbook(bytes: Uint8Array): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  await wb.xlsx.load(ab);
  return wb;
}

function testSheetToJson(sheet: ExcelJS.Worksheet): Record<string, unknown>[] {
  const headers: Array<[number, string]> = [];
  sheet.getRow(1).eachCell({ includeEmpty: false }, (cell, colNumber) => {
    const text = String(cell.value ?? '').trim();
    if (text) headers.push([colNumber, text]);
  });
  const rows: Record<string, unknown>[] = [];
  for (let r = 2; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r);
    const obj: Record<string, unknown> = {};
    let hasValue = false;
    for (const [colIdx, key] of headers) {
      const val = row.getCell(colIdx).value ?? '';
      if (val !== '') hasValue = true;
      obj[key] = val;
    }
    if (hasValue) rows.push(obj);
  }
  return rows;
}

async function buildTestXlsx(rows: unknown[][], sheetName = 'Sheet1'): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet(sheetName).addRows(rows);
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
import {
  AKPD_BANK_SOAL,
  AKPD_PACKAGES,
  COUNSELING_APPROACHES,
  WHATSAPP_TEMPLATES,
  inferAkpdPackageKey,
  normalizeAkpdJenjang,
} from '../src/data/bkInstruments.ts';
import { createBrowserLocalDb, formatInvokeError, type SqlExecutor } from '../src/lib/db.ts';
import {
  calcProSyncBackoffMs,
  isProAutoSyncEligible,
  runProSyncGuarded,
} from '../src/lib/proAutoSync.ts';
import { toTerbilangRupiah } from '../src/lib/terbilang.ts';
import {
  addBehaviorPoint,
  archiveCohortStudents,
  assignClassCounselor,
  buildDapodikImportPreview,
  createGeneratedLetter,
  createSociometrySession,
  createSociometrySessionV2,
  createStudentInboxItem,
  deleteAttendance,
  deleteBehaviorPoint,
  deleteSpjDocument,
  deleteStudent,
  deleteBkCaseDocument,
  exportAllTables,
  formatStudentQrPayload,
  getAlumniTracerSummary,
  getAlumniRestorePreview,
  getAttendancePointsSummary,
  getClassAssignmentMatrix,
  getPrincipalDashboardSummary,
  getSchoolSettings,
  getServiceActivityReport,
  getSociometryAnalysis,
  getStudent360Detail,
  graduateCohortStudents,
  importStudentInboxBatch,
  importStudentsBatch,
  listAkpdQuestions,
  listAkpdResponses,
  listAlumniTracer,
  listAttendance,
  listBehaviorLogs,
  listBehaviorPoints,
  listBkCaseDocuments,
  listBkClassAssignments,
  listBkCounselors,
  listBkEvaluations,
  listBkJournals,
  listCounselingRecords,
  listCustomInstrumentItems,
  listCustomInstruments,
  listGeneratedLetters,
  listGuestBook,
  listHomeVisits,
  listPromotionBatches,
  listRplDocuments,
  listSociometrySessions,
  listSpjDocuments,
  listStudentInbox,
  EMPTY_PRO_SYNC_STATUS,
  formatProSyncLicenseSummary,
  listStudentQrCards,
  listStudents,
  listParentPortalCards,
  generateParentPortalAccessBatch,
  resetParentPortalAccess,
  setParentPortalActive,
  markRplRealizedAndSyncJournal,
  nextBkCaseDocumentNumber,
  normalizeBehaviorPointValue,
  proSyncActivateLicense,
  proSyncCreatePairingTicket,
  proSyncDisconnect,
  proSyncGetStatus,
  proSyncListCloudDevices,
  proSyncRevokeCloudDevice,
  proSyncSyncNow,
  promoteAndGraduateStudents,
  recordAttendance,
  restoreAllTables,
  restoreAlumniStudents,
  rollbackPromotionBatch,
  saveAkpdResponse,
  saveAlumniTracer,
  saveBehaviorLog,
  saveBkCaseDocument,
  saveBkCounselor,
  saveBkEvaluation,
  saveCounselingRecord,
  saveCustomInstrumentWithItems,
  saveGuestBookEntry,
  saveHomeVisit,
  saveOtherAssessment,
  saveRplDocument,
  saveSchoolLetterhead,
  saveSociometryChoicesV2,
  saveSpjDocument,
  saveStudent,
  setBkCounselorActive,
  syncCounselingToJournal,
  updateActiveAcademicYear,
  updateConfirmStudentDeletePref,
  updateHideDonationPref,
  updateStudentInboxStatus,
  updateStudentInterventionStatus,
  upsertStudentsDapodik,
  type BackupSnapshot,
} from '../src/db/queries.ts';
import { seedDatabase } from '../src/db/seed.ts';
import {
  LETTER_TYPE_OPTIONS,
  aggregateLapelprog,
  analyzeAkpdClass,
  analyzeSociometry,
  buildDuplicateNameClassSet,
  buildWhatsAppUrl,
  calculateWorkload24Jp,
  computeEarlyWarnings,
  countStudentConditionFilters,
  fillWhatsAppTemplate,
  formatAkpdSummaryLines,
  formatOfficialLetterNumber,
  formatStudentOptionLabel,
  formatStudentReportWhatsApp,
  generateLetterDefaults,
  generateProtaPromes,
  generateRplDraft,
  getVisibleStudentBadges,
  inferCohortYear,
  isStudentActive,
  matchesStudentConditionFilters,
  resolveStudentMatch,
  scoreAumPtsdlAssessment,
  scoreDcmAssessment,
  scoreRiasecAssessment,
  scoreVakAssessment,
  suggestNextGradeAndClass,
  summarizeStudentAkpdResponse,
  validateSociometryChoice,
  analyzeAkpdDashboard,
  computePopBkRplAllocations,
  formatAkpdAffectedLabel,
  formatAkpdPopWeightLabel,
} from '../src/lib/bkLogic.ts';
import {
  computeRplTrackerStats,
  exportCalendarIcs,
  listUnifiedCalendarEvents,
  updateRplTrackerStatus,
  upsertCalendarEvent,
} from '../src/lib/calendar.ts';
import {
  calcDownloadProgressPercent,
  formatReleaseSummary,
  formatUpdaterErrorMessage,
} from '../src/lib/updater.ts';
import {
  buildAkpdTemplateXlsxBytes,
  buildCustomInstrumentTemplateXlsxBytes,
  buildInboxTemplateXlsxBytes,
  buildOtherAssessmentResultTemplateXlsxBytes,
  buildStudentTemplateXlsxBytes,
  formatExcelDateOrText,
  parseAkpdSpreadsheet,
  parseCustomInstrumentSpreadsheet,
  parseDapodikStudentsWithPreview,
  parseInboxSpreadsheet,
  parseOtherAssessmentResultsSpreadsheet,
  parseStudentsSpreadsheet,
} from '../src/lib/excel.ts';
import { applyAppTheme, getStoredTheme } from '../src/lib/theme.ts';
import {
  buildCaseDocumentDocxBytes,
  buildCaseDocumentPdfBytes,
  buildEvaluationDocxBytes,
  buildEvaluationPdfBytes,
  buildJournalDocxBytes,
  buildJournalPdfBytes,
  buildLapelprogDocxBytes,
  buildLapelprogPdfBytes,
  buildLetterDocxBytes,
  buildLetterPdfBytes,
  buildProtaDocxBytes,
  buildProtaPdfBytes,
  buildRplDocxBytes,
  buildRplPdfBytes,
  buildServiceReportDocxBytes,
  buildServiceReportPdfBytes,
  buildStudentReportPdfBytes,
} from '../src/lib/exporters.ts';
import {
  appendWifiSyncLog,
  buildSyncDelta,
  clearWifiSyncLogs,
  isSyncedRecently,
  loadWifiSyncState,
  mergeSyncDelta,
  parseSyncTimestampMs,
  SYNC_LOG_MAX_ENTRIES,
  SYNC_NEW_BADGE_MAX_AGE_MS,
} from '../src/lib/sync.ts';
import {
  decryptBackupPayload,
  encryptBackupPayload,
  hashPin,
  verifyPin,
} from '../src/lib/security.ts';
import {
  encryptAssessmentSubmission,
  extractPublicKeyFromHash,
  extractSessionTokenFromLocation,
} from '../src/mobile/portalCrypto.ts';
import type { CustomInstrumentItemRow } from '../src/types/models.ts';

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function toPositionalQuestionSql(sql: string): string {
  return sql.replace(/\$\d+/g, '?');
}

function createSqliteTestExecutor(): { db: SqlExecutor; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  const ddl = readFileSync(new URL('../src-tauri/migrations/001_initial.sql', import.meta.url), 'utf8');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(ddl);

  const db: SqlExecutor = {
    async execute(query: string, bindValues: unknown[] = []) {
      const converted = toPositionalQuestionSql(query);
      if (bindValues.length === 0) {
        raw.exec(converted);
        return { rowsAffected: 0, lastInsertId: 0 };
      }
      const stmt = raw.prepare(converted);
      const res = stmt.run(...(bindValues as (string | number | null)[]));
      return {
        rowsAffected: Number(res.changes),
        lastInsertId: Number(res.lastInsertRowid),
      };
    },
    async select<T>(query: string, bindValues: unknown[] = []): Promise<T> {
      const converted = toPositionalQuestionSql(query);
      const stmt = raw.prepare(converted);
      const rows = stmt.all(...(bindValues as (string | number | null)[]));
      return rows.map((r) => ({ ...r })) as T;
    },
  };

  return { db, raw };
}

async function runEndToEndVerification(db: SqlExecutor) {
  await seedDatabase(db);

  const settings = await getSchoolSettings(db);
  assert.equal(settings.id, 1);

  const questions = await listAkpdQuestions(db);
  assert.equal(questions.length, AKPD_BANK_SOAL.length);

  await saveSchoolLetterhead(db, {
    departmentName: 'Dinas Pendidikan Prov. DIY',
    schoolName: 'SMA Negeri 1 Yogyakarta',
    npsn: '20403174',
    educationLevel: settings.education_level,
    address: settings.address,
    phoneEmail: settings.phone_email,
    logoBase64: TINY_PNG_DATA_URL,
    institutionHeaderLine1: settings.institution_header_line1 ?? '',
    institutionHeaderLine2: 'Dinas Pendidikan Prov. DIY',
    schoolPhone: settings.school_phone ?? '',
    schoolEmail: settings.school_email ?? '',
    schoolWebsite: settings.school_website ?? '',
    logoLeftDataUrl: settings.logo_left_data_url ?? '',
    logoRightDataUrl: TINY_PNG_DATA_URL,
    principalName: settings.principal_name,
    principalNip: settings.principal_nip,
    coordinatorName: settings.coordinator_name,
    counselorName: 'Dra. Siti Aminah',
    counselorNip: '197801012005012001',
    autoLockMinutes: settings.auto_lock_minutes,
    confirmStudentDelete: settings.confirm_student_delete,
    hideSidebarDonation: settings.hide_sidebar_donation,
    activeAcademicYear: settings.active_academic_year,
  });
  const pinHash = await hashPin('246810');
  assert.equal(await verifyPin('246810', pinHash), true);
  assert.equal(await verifyPin('000000', pinHash), false);

  const tplBytes = await buildStudentTemplateXlsxBytes();
  const parsedSample = await parseStudentsSpreadsheet(tplBytes);
  assert.equal(parsedSample.length, 1);
  const importRes1 = await importStudentsBatch(db, parsedSample);
  assert.equal(importRes1.inserted, 1);
  const importRes2 = await importStudentsBatch(db, parsedSample);
  assert.equal(importRes2.updated, 1);

  const noNisnRes = await importStudentsBatch(db, [
    { ...parsedSample[0], nisn: '', nis: '', full_name: 'Siswa Tanpa NISN 1', class_name: 'X-B' },
    { ...parsedSample[0], nisn: '', nis: '', full_name: 'Siswa Tanpa NISN 2', class_name: 'X-B' },
  ]);
  assert.equal(noNisnRes.inserted, 2);

  const bimaId = await saveStudent(db, {
    nisn: '0089991111',
    full_name: 'Bima Pratama',
    gender: 'L',
    class_name: 'X-A',
    grade_level: 'X',
    birth_place_date: 'Yogyakarta, 10 Juni 2010',
    address: 'Jl. Magelang',
    parent_name: 'Pak Hendra',
    parent_phone: '081234567890',
    family_condition: 'Lengkap',
    is_kip: 0,
    risk_flag: 0,
    status: 'Aktif',
  });
  const cindyId = await saveStudent(db, {
    nisn: '0089992222',
    full_name: 'Cindy Lestari',
    gender: 'P',
    class_name: 'X-A',
    grade_level: 'X',
    birth_place_date: 'Bantul, 2 Maret 2010',
    address: 'Jl. Parangtritis',
    parent_name: 'Ibu Ratna',
    parent_phone: '085611122233',
    family_condition: 'Yatim',
    is_kip: 1,
    risk_flag: 0,
    status: 'Aktif',
  });

  const students = await listStudents(db);
  assert.equal(students.length, 5);
  const waText = fillWhatsAppTemplate(WHATSAPP_TEMPLATES[0].template, {
    nama_ortu: 'Pak Hendra',
    nama_siswa: 'Bima Pratama',
    kelas: 'X-A',
    nama_sekolah: 'SMA Negeri 1 Yogyakarta',
  });
  const waUrl = buildWhatsAppUrl('0812-3456-7890', waText);
  assert.ok(waUrl.startsWith('https://wa.me/6281234567890?text='));

  const smaXQuestions = await listAkpdQuestions(db, 'SMA-X');
  assert.equal(smaXQuestions.length, 50);

  await saveAkpdResponse(db, {
    academic_year: '2026/2027',
    student_id: bimaId,
    package_key: 'SMA-X',
    answerIds: ['AKPD-SMA-X-01'],
    questions: smaXQuestions,
  });
  await saveAkpdResponse(db, {
    academic_year: '2026/2027',
    student_id: bimaId,
    package_key: 'SMA-X',
    answerIds: ['AKPD-SMA-X-15', 'AKPD-SMA-X-32'],
    questions: smaXQuestions,
  });
  const akpdTpl = await buildAkpdTemplateXlsxBytes(smaXQuestions, students);
  const parsedAkpd = await parseAkpdSpreadsheet(akpdTpl, students, smaXQuestions);
  assert.ok(parsedAkpd.matched.length >= 1);

  const responses = await listAkpdResponses(db, '2026/2027');
  assert.equal(responses.length, 1);
  const analysis = analyzeAkpdClass(smaXQuestions, responses);
  assert.equal(analysis.respondentCount, 1);
  assert.equal(analysis.totalYesCount, 2);
  const critTopic = analysis.rankedTopics.find((t) => t.questionId === 'AKPD-SMA-X-15');
  assert.ok(critTopic && critTopic.isCritical);
  assert.equal(critTopic.percentage, 100);
  assert.equal(critTopic.relativeWeight, 50);

  const xaStudents = students.filter((s) => s.class_name === 'X-A');
  const socAnalysis = analyzeSociometry(xaStudents, [
    { studentId: xaStudents[0].id, chosenIds: [xaStudents[1].id], rejectedIds: [cindyId] },
    { studentId: xaStudents[1].id, chosenIds: [xaStudents[0].id], rejectedIds: [cindyId] },
  ]);
  const cindyNode = socAnalysis.nodes.find((n) => n.student.id === cindyId);
  assert.equal(cindyNode?.category, 'Rejected');

  await saveCustomInstrumentWithItems(
    db,
    {
      id: 'VAK-TEST',
      instrument_type: 'VAK',
      title: 'LJD VAK Test',
      mode: 'LJD',
      scale_mode: 'ABC',
    },
    [
      {
        id: 'VAK-T-001',
        item_number: 1,
        domain_code: 'ABC',
        domain_label: 'ABC',
        statement: '',
        scoring_direction: 'positif',
        option_a_label: '',
        option_b_label: '',
        option_c_label: '',
      },
      {
        id: 'VAK-T-002',
        item_number: 2,
        domain_code: 'ABC',
        domain_label: 'ABC',
        statement: '',
        scoring_direction: 'positif',
        option_a_label: '',
        option_b_label: '',
        option_c_label: '',
      },
    ],
  );
  const savedVakItems = await listCustomInstrumentItems(db, 'VAK-TEST');
  assert.equal((await listCustomInstruments(db, 'VAK')).length, 1);
  const vak = scoreVakAssessment(savedVakItems, { 'VAK-T-001': 'A', 'VAK-T-002': 'A' });
  assert.equal(vak.dominants[0], 'Visual');
  const riasec = scoreRiasecAssessment(
    [
      { id: 'RI-1', instrument_id: 'R', item_number: 1, domain_code: 'I', domain_label: 'I', statement: '', scoring_direction: 'positif', option_a_label: '', option_b_label: '', option_c_label: '' },
      { id: 'RI-2', instrument_id: 'R', item_number: 2, domain_code: 'R', domain_label: 'R', statement: '', scoring_direction: 'positif', option_a_label: '', option_b_label: '', option_c_label: '' },
    ],
    { 'RI-1': 5, 'RI-2': 2 },
  );
  assert.equal(riasec.hollandCode[0], 'I');
  const dcm = scoreDcmAssessment(
    [
      { id: 'DCM-1', instrument_id: 'D', item_number: 1, domain_code: '7. Belajar', domain_label: '7. Belajar', statement: '', scoring_direction: 'positif', option_a_label: '', option_b_label: '', option_c_label: '' },
      { id: 'DCM-2', instrument_id: 'D', item_number: 2, domain_code: '7. Belajar', domain_label: '7. Belajar', statement: '', scoring_direction: 'positif', option_a_label: '', option_b_label: '', option_c_label: '' },
    ],
    ['DCM-1', 'DCM-2'],
  );
  assert.equal(dcm.totalChecked, 2);

  await saveOtherAssessment(db, {
    student_id: bimaId,
    assessment_type: 'VAK',
    result_summary: vak.summary,
    detail: vak,
  });
  const p360 = await getStudent360Detail(db, bimaId);
  assert.equal(p360.akpdResponses.length, 1);
  assert.equal(p360.otherAssessments.length, 1);

  const ews = computeEarlyWarnings({
    students,
    akpdResponses: responses,
    akpdQuestions: questions,
    sociometrySessions: [
      {
        id: 1,
        academic_year: '2026/2027',
        class_name: 'X-A',
        criteria_question: 'Teman kelompok',
        max_choices: 2,
        choices_json: JSON.stringify([
          { studentId: xaStudents[0].id, chosenIds: [xaStudents[1].id], rejectedIds: [cindyId] },
          { studentId: xaStudents[1].id, chosenIds: [xaStudents[0].id], rejectedIds: [cindyId] },
        ]),
        created_at: '2026-11-25',
      },
    ],
  });
  assert.ok(ews.some((w) => w.student.id === bimaId && w.severity === 'high'));
  assert.ok(ews.some((w) => w.student.id === cindyId && w.severity === 'high'));

  const prota = generateProtaPromes(analysis.rankedTopics, 'X-A');
  assert.ok(prota.some((p) => p.component === 'Dukungan Sistem'));
  const topTopic = analysis.rankedTopics[0];
  const draft = generateRplDraft({
    topic: topTopic.topic,
    domain: topTopic.domain,
    component: topTopic.recommendedComponent,
    skkpdGoal: topTopic.skkpdAspect,
    targetClass: 'X-A',
    academicYear: '2026/2027',
    semester: 'Ganjil',
  });
  const rplId = await saveRplDocument(db, {
    academic_year: '2026/2027',
    semester: 'Ganjil',
    target_class: 'X-A',
    service_component: topTopic.recommendedComponent,
    service_domain: topTopic.domain,
    topic: topTopic.topic,
    skkpd_goal: topTopic.skkpdAspect,
    purpose: draft.purpose,
    method: draft.method,
    media: draft.media,
    steps: draft.steps,
    lkpd_text: draft.lkpdText,
    evaluation: draft.evaluation,
  });
  assert.ok(rplId > 0);
  const savedRpls = await listRplDocuments(db);
  assert.equal(savedRpls.length, 1);

  const updatedSettings = await getSchoolSettings(db);
  const docxBytes = await buildRplDocxBytes(savedRpls[0], updatedSettings);
  assert.equal(String.fromCharCode(docxBytes[0], docxBytes[1]), 'PK');

  const protaDocx = await buildProtaDocxBytes(
    prota,
    { academicYear: '2026/2027', targetClass: 'X-A' },
    updatedSettings,
  );
  assert.equal(String.fromCharCode(protaDocx[0], protaDocx[1]), 'PK');

  const pdfBytes = buildRplPdfBytes(savedRpls[0], updatedSettings);
  assert.equal(String.fromCharCode(...pdfBytes.slice(0, 4)), '%PDF');

  const protaPdf = buildProtaPdfBytes(
    prota,
    { academicYear: '2026/2027', targetClass: 'X-A' },
    updatedSettings,
  );
  assert.equal(String.fromCharCode(...protaPdf.slice(0, 4)), '%PDF');

  // 5b. Modul 5: Konseling, Kotak Masalah, Buku Perilaku -> EWS, Home Visit, Buku Tamu, Profil 360
  await saveCounselingRecord(db, {
    student_id: bimaId,
    session_date: '2026-11-25',
    session_number: 1,
    service_type: 'Individu',
    referral_source: 'Wali Kelas',
    symptoms: 'Sering terlambat dan cemas ujian',
    diagnosis: 'Manajemen waktu belajar belum stabil',
    counseling_approach: COUNSELING_APPROACHES[0].name,
    summary: 'Menyusun jadwal belajar harian',
    follow_up_plan: 'Evaluasi jadwal belajar pekan depan',
    next_session_date: '2026-12-02',
  });
  const inboxId = await createStudentInboxItem(db, {
    student_name: 'Aulia',
    class_name: 'X-A',
    category: 'Kesulitan Belajar',
    message: 'Ingin konsultasi persiapan ujian semester',
    preferred_time: 'Jam istirahat',
  });
  await updateStudentInboxStatus(db, inboxId, 'Dijadwalkan');
  assert.equal((await listStudentInbox(db))[0].status, 'Dijadwalkan');

  const noNisnStudent = students.find((s) => s.full_name === 'Siswa Tanpa NISN 1')!;
  await saveBehaviorLog(db, {
    student_id: noNisnStudent.id,
    log_date: '2026-11-25',
    category: 'Pelanggaran',
    description: 'Pelanggaran tata tertib berulang',
    points: -55,
    action_taken: 'Pembinaan dan panggilan orang tua',
  });
  await saveHomeVisit(db, {
    student_id: bimaId,
    visit_date: '2026-11-25',
    attendees: 'Guru BK, Orang Tua',
    family_condition: 'Mendukung pendidikan anak',
    findings: 'Kurang pengawasan gawai malam hari',
    agreement: 'Orang tua mendampingi jam belajar 19.00-20.30',
    photo_path: TINY_PNG_DATA_URL,
  });
  await saveGuestBookEntry(db, {
    visit_date: '2026-11-25',
    visitor_name: 'Pak Hendra',
    visitor_role: 'Orang Tua',
    related_student_id: bimaId,
    purpose: 'Konsultasi perkembangan belajar',
    follow_up: 'Pemantauan mingguan wali kelas',
  });

  const behaviorList = await listBehaviorLogs(db);
  const ewsWithBehavior = computeEarlyWarnings({
    students,
    akpdResponses: responses,
    akpdQuestions: questions,
    sociometrySessions: [],
    behaviorLogs: behaviorList,
  });
  assert.ok(ewsWithBehavior.some((w) => w.student.id === noNisnStudent.id && w.severity === 'high'));

  const p360Full = await getStudent360Detail(db, bimaId);
  assert.equal(p360Full.counselingRecords.length, 1);
  assert.equal(p360Full.homeVisits.length, 1);

  // 5c. Modul 6: 6 Jenis Surat Resmi + Penomoran Berurutan + Ekspor Word & PDF
  let currentCounter = updatedSettings.letter_counter;
  for (const opt of LETTER_TYPE_OPTIONS) {
    currentCounter += 1;
    const num = formatOfficialLetterNumber(currentCounter, opt.type, '2026-11-25');
    const content = generateLetterDefaults({
      type: opt.type,
      student: students[0],
      settings: updatedSettings,
      issueDate: '2026-11-25',
    });
    await createGeneratedLetter(db, {
      letter_number: num,
      letter_type: opt.type,
      student_id: students[0].id,
      issue_date: '2026-11-25',
      content_json: JSON.stringify(content),
      nextCounter: currentCounter,
    });
  }
  assert.equal((await getSchoolSettings(db)).letter_counter, 6);
  const letters = await listGeneratedLetters(db);
  assert.equal(letters.length, 6);
  const sampleLetterContent = JSON.parse(letters[0].content_json);
  const letterDocx = await buildLetterDocxBytes(
    { letterNumber: letters[0].letter_number, issueDate: '2026-11-25', content: sampleLetterContent },
    updatedSettings,
  );
  assert.equal(String.fromCharCode(letterDocx[0], letterDocx[1]), 'PK');
  const letterPdf = buildLetterPdfBytes(
    { letterNumber: letters[0].letter_number, issueDate: '2026-11-25', content: sampleLetterContent },
    updatedSettings,
  );
  assert.equal(String.fromCharCode(...letterPdf.slice(0, 4)), '%PDF');

  // 5d. Modul 7: Kalkulator 24 JP + Lapelprog Bulanan & Semesteran + Ekspor Word & PDF
  const jpExact = calculateWorkload24Jp(150);
  assert.equal(jpExact.equivalentJp, 24);
  assert.equal(jpExact.status, 'Memenuhi');

  const lapelprog = aggregateLapelprog({
    mode: 'Bulanan',
    monthKey: '2026-11',
    academicYear: '2026/2027',
    semester: 'Ganjil',
    rplDocuments: savedRpls,
    counselingRecords: await listCounselingRecords(db),
    homeVisits: await listHomeVisits(db),
    behaviorLogs: behaviorList,
    guestBook: await listGuestBook(db),
  });
  assert.ok(lapelprog.counselingCount >= 1);
  assert.ok(lapelprog.homeVisitCount >= 1);
  assert.ok(lapelprog.guestBookCount >= 1);
  assert.ok(lapelprog.behaviorCount >= 1);

  const lapDocx = await buildLapelprogDocxBytes(lapelprog, jpExact, updatedSettings);
  assert.equal(String.fromCharCode(lapDocx[0], lapDocx[1]), 'PK');
  const lapPdf = buildLapelprogPdfBytes(lapelprog, jpExact, updatedSettings);
  assert.equal(String.fromCharCode(...lapPdf.slice(0, 4)), '%PDF');

  const snap = await exportAllTables(db);
  const encrypted = await encryptBackupPayload(snap, 'rahasia123');
  await assert.rejects(() => decryptBackupPayload(encrypted, 'salah'), /Kata sandi cadangan salah/);
  const decrypted = await decryptBackupPayload<BackupSnapshot>(encrypted, 'rahasia123');

  await deleteStudent(db, bimaId);
  assert.equal((await listStudents(db)).length, 4);
  await restoreAllTables(db, decrypted);
  assert.equal((await listStudents(db)).length, 5);
}

test('Fondasi SQLite + Modul 1-4 end-to-end verification (SQLite)', async () => {
  const { db, raw } = createSqliteTestExecutor();
  try {
    const tables = await db.select<{ name: string }[]>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%';",
    );
    assert.equal(tables.length, 27);
    assert.ok(tables.some((t) => t.name === 'bk_case_documents'));
    assert.ok(tables.some((t) => t.name === 'bk_counselors'));
    assert.ok(tables.some((t) => t.name === 'bk_class_assignments'));
    assert.ok(tables.some((t) => t.name === 'sociometry_choices'));
    assert.ok(tables.some((t) => t.name === 'alumni_tracer'));
    assert.ok(tables.some((t) => t.name === 'spj_documents'));
    assert.ok(tables.some((t) => t.name === 'student_promotion_batches'));
    assert.ok(tables.some((t) => t.name === 'student_promotion_snapshots'));
    await runEndToEndVerification(db);
  } finally {
    raw.close();
  }
});

test('Mode Browser localStorage fallback end-to-end verification', async () => {
  const store = new Map<string, string>();
  const prevStorage = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    },
  });
  try {
    const browserDb = createBrowserLocalDb('test_sigurubk_browser_v1');
    await runEndToEndVerification(browserDb);
    assert.ok(store.has('test_sigurubk_browser_v1'));
    // Re-buka instance kedua memakai localStorage yang sama untuk memastikan persistensi.
    const reopened = createBrowserLocalDb('test_sigurubk_browser_v1');
    assert.equal((await listStudents(reopened)).length, 5);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage });
  }
});

test('Sosiometri mendeteksi Star, Isolated, dan Neglected dengan tepat', () => {
  const mk = (id: number, name: string) => ({
    id,
    nisn: '',
    full_name: name,
    gender: 'L' as const,
    class_name: 'VIII-A',
    grade_level: 'VIII',
    birth_place_date: '',
    address: '',
    parent_name: '',
    parent_phone: '',
    family_condition: '',
    is_kip: 0,
    risk_flag: 0,
    status: 'Aktif' as const,
  });
  const pupils = [mk(1, 'Adi'), mk(2, 'Budi'), mk(3, 'Citra'), mk(4, 'Dina'), mk(5, 'Eko')];
  const res = analyzeSociometry(pupils, [
    { studentId: 2, chosenIds: [1], rejectedIds: [] },
    { studentId: 3, chosenIds: [1], rejectedIds: [] },
    { studentId: 4, chosenIds: [1], rejectedIds: [] },
    { studentId: 5, chosenIds: [2], rejectedIds: [] },
  ]);
  const byId = new Map(res.nodes.map((n) => [n.student.id, n.category]));
  assert.equal(byId.get(1), 'Star');
  assert.equal(byId.get(2), 'Neglected');
  assert.equal(byId.get(3), 'Isolated');
  assert.equal(byId.get(4), 'Isolated');
  assert.equal(byId.get(5), 'Isolated');
});

test('portalCrypto berjalan tanpa crypto.subtle dan cocok dengan vektor lintas-bahasa Rust', () => {
  const hash = '#pk=E75P6uryBMf9M1j8nAByGIHRdCeBKCJ-xnTzf3_pe20&t=tok_uji_123';
  const serverPk = extractPublicKeyFromHash(hash);
  assert.equal(serverPk, 'E75P6uryBMf9M1j8nAByGIHRdCeBKCJ-xnTzf3_pe20');
  assert.equal(extractSessionTokenFromLocation(hash, ''), 'tok_uji_123');
  assert.equal(extractSessionTokenFromLocation('#pk=x', '?token=tok_q'), 'tok_q');
  assert.equal(extractSessionTokenFromLocation('#pk=x', ''), '');
  assert.throws(() => extractPublicKeyFromHash('#pk=pendek'));

  const prevCrypto = globalThis.crypto;
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: {
      getRandomValues: (arr: Uint8Array) => {
        arr.fill(arr.length === 32 ? 11 : 22);
        return arr;
      },
    },
  });
  try {
    const packet = encryptAssessmentSubmission(
      { studentId: 42, assessmentType: 'AKPD', checkedIds: ['AKPD-P01', 'AKPD-B02'] },
      serverPk,
    );
    assert.equal(packet.epk, 'c7LYt2qptTZgAyvI9di-46OuTjs6f9Sa3oH3NHo0qmg');
    assert.equal(packet.nonce, 'FhYWFhYWFhYWFhYW');
    assert.equal(
      packet.ciphertext,
      '96eT1n1rj62vDmQDWH_HcVelfbJZ549nXIZGpeU-BuKqmW71rOtyDnO4bFNOoZDpadz7CtQPkK8SyItHhHzkFYfbEGmclBQfQUdlmG2_7ZoEBgyCYKsBmrry3gXH',
    );
  } finally {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: prevCrypto });
  }
});

test('Bank AKPD 9 paket x 50 butir (450 butir) & 3 perbaikan redaksi terverifikasi lengkap', () => {
  assert.equal(AKPD_PACKAGES.length, 9);
  assert.equal(AKPD_BANK_SOAL.length, 450);

  for (const pkg of AKPD_PACKAGES) {
    const items = AKPD_BANK_SOAL.filter((q) => q.packageKey === pkg.key);
    assert.equal(items.length, 50, `Paket ${pkg.key} harus berisi tepat 50 butir`);
    const numbers = items.map((i) => i.itemNumber).sort((a, b) => a - b);
    assert.deepEqual(numbers, Array.from({ length: 50 }, (_, idx) => idx + 1));
  }

  // Periksa pemecahan butir 9-12 pada SMP Kelas 7
  assert.equal(
    AKPD_BANK_SOAL.find((q) => q.id === 'AKPD-SMP-7-09')?.statement,
    'Saya merasa malu dengan kondisi fisik (jasmani) yang dimiliki',
  );
  assert.equal(
    AKPD_BANK_SOAL.find((q) => q.id === 'AKPD-SMP-7-10')?.statement,
    'Saya merasa kurang mendapatkan perhatian dari orang tua',
  );
  assert.equal(
    AKPD_BANK_SOAL.find((q) => q.id === 'AKPD-SMP-7-11')?.statement,
    'Saya belum tahu cara menjaga kesehatan yang baik dan benar',
  );
  assert.equal(
    AKPD_BANK_SOAL.find((q) => q.id === 'AKPD-SMP-7-12')?.statement,
    'Saya belum tahu tentang potensi diri saya sendiri',
  );

  // Periksa 3 perbaikan redaksi wajib
  assert.equal(
    AKPD_BANK_SOAL.find((q) => q.id === 'AKPD-SMA-XI-14')?.statement,
    'Saya kadang masih membuang sampah sembarangan',
  );
  assert.equal(
    AKPD_BANK_SOAL.find((q) => q.id === 'AKPD-SMA-XII-06')?.statement,
    'Saya merasa tertekan (stres) akan menghadapi Ujian Sekolah / Asesmen Akhir / SNBT',
  );
  assert.equal(
    AKPD_BANK_SOAL.find((q) => q.id === 'AKPD-SMP-9-15')?.statement,
    'Saya merasa sulit mengendalikan ketergantungan pada handphone',
  );

  // Periksa pemetaan SMK memakai Bidang 1-13 Pribadi, 14-25 Sosial, 26-37 Belajar, 38-50 Karir
  const smkX = AKPD_BANK_SOAL.filter((q) => q.packageKey === 'SMK-X');
  assert.equal(smkX.filter((q) => q.domain === 'Pribadi').length, 13);
  assert.equal(smkX.filter((q) => q.domain === 'Sosial').length, 12);
  assert.equal(smkX.filter((q) => q.domain === 'Belajar').length, 12);
  assert.equal(smkX.filter((q) => q.domain === 'Karier').length, 13);

  assert.equal(inferAkpdPackageKey('SMP', '9A'), 'SMP-9');
  assert.equal(inferAkpdPackageKey('SMK', 'XII TKJ 1'), 'SMK-XII');
});

test('Validasi pilihan ilegal Sosiometri dan perhitungan indeks Ip, Ir, Ik, bobot ranking, klik', () => {
  const mk = (id: number, name: string) => ({
    id,
    nisn: '',
    full_name: name,
    gender: 'P' as const,
    class_name: 'XI-A',
    grade_level: 'XI',
    birth_place_date: '',
    address: '',
    parent_name: '',
    parent_phone: '',
    family_condition: '',
    is_kip: 0,
    risk_flag: 0,
    status: 'Aktif' as const,
  });
  const pupils = [mk(1, 'Ani'), mk(2, 'Bela'), mk(3, 'Cinta'), mk(4, 'Dina'), mk(5, 'Eka')];
  const classIds = new Set(pupils.map((p) => p.id));

  // Tolak pilih diri sendiri, duplikat, negatif nonaktif, tumpang tindih, beda kelas
  assert.ok(validateSociometryChoice({ studentId: 1, chosenIds: [1], classStudentIds: classIds, maxChoices: 3, negativeEnabled: false, maxNegative: 1 }).error);
  assert.ok(validateSociometryChoice({ studentId: 1, chosenIds: [2, 2], classStudentIds: classIds, maxChoices: 3, negativeEnabled: false, maxNegative: 1 }).error);
  assert.ok(validateSociometryChoice({ studentId: 1, chosenIds: [2], rejectedIds: [3], classStudentIds: classIds, maxChoices: 3, negativeEnabled: false, maxNegative: 1 }).error);
  assert.ok(validateSociometryChoice({ studentId: 1, chosenIds: [2], rejectedIds: [2], classStudentIds: classIds, maxChoices: 3, negativeEnabled: true, maxNegative: 1 }).error);
  assert.ok(validateSociometryChoice({ studentId: 1, chosenIds: [99], classStudentIds: classIds, maxChoices: 3, negativeEnabled: false, maxNegative: 1 }).error);

  // Klik {1,2,3} saling memilih; siswa #5 absen/belum mengisi namun tetap jadi sasaran sah #4
  const analysis = analyzeSociometry(
    pupils,
    [
      { studentId: 1, chosenIds: [2, 3], rejectedIds: [] },
      { studentId: 2, chosenIds: [1, 3], rejectedIds: [] },
      { studentId: 3, chosenIds: [1, 2], rejectedIds: [] },
      { studentId: 4, chosenIds: [1, 5], rejectedIds: [] },
    ],
    { weightingMode: 'rank', negativeEnabled: false },
  );

  assert.equal(analysis.respondentCount, 4);
  assert.equal(analysis.mutualPairs.length, 3); // (1,2), (1,3), (2,3)
  assert.equal(analysis.cliques.length, 1);
  assert.deepEqual(analysis.cliques[0].memberIds.slice().sort((a, b) => a - b), [1, 2, 3]);
  // Ik = 2*3 / (5*4) = 0.3
  assert.equal(analysis.cohesionIndex, 0.3);
  const ani = analysis.nodes.find((n) => n.student.id === 1)!;
  assert.equal(ani.chosenCount, 3);
  assert.equal(ani.ip, 0.75); // 3 / (5 - 1)
  assert.equal(ani.ir, 0);
  // 2 memberi #1 (+3), 3 memberi #1 (+3), 4 memberi #1 (+3) -> weightedScore = 9
  assert.equal(ani.weightedScore, 9);
  const eka = analysis.nodes.find((n) => n.student.id === 5)!;
  assert.equal(eka.hasSubmitted, false); // belum mengisi tapi dipilih oleh Dina
  assert.equal(eka.chosenCount, 1);
});

test('Scoring BYOI/LJD AUM PTSDL (positif/negatif + openQuestions), Excel BYOI, & bersih dari soal berhak cipta', async () => {
  const { db, raw } = createSqliteTestExecutor();
  try {
    await seedDatabase(db);
    await createSociometrySession(db, {
      academic_year: '2026/2027',
      class_name: 'X-A',
      criteria_question: 'Teman diskusi',
      max_choices: 2,
      weighting_mode: 'rank',
      negative_enabled: false,
    });
    const sessions = await listSociometrySessions(db);
    assert.equal(sessions[0].negative_enabled, 0);
    assert.equal(sessions[0].weighting_mode, 'rank');

    const aumItems = [
      { id: 'A1', instrument_id: 'AUM', item_number: 1, domain_code: 'P', domain_label: 'P', statement: '', scoring_direction: 'positif' as const, option_a_label: '', option_b_label: '', option_c_label: '' },
      { id: 'A2', instrument_id: 'AUM', item_number: 2, domain_code: 'T', domain_label: 'T', statement: '', scoring_direction: 'negatif' as const, option_a_label: '', option_b_label: '', option_c_label: '' },
      { id: 'A3', instrument_id: 'AUM', item_number: 3, domain_code: 'T', domain_label: 'T', statement: '', scoring_direction: 'positif' as const, option_a_label: '', option_b_label: '', option_c_label: '' },
    ];
    // A1 positif U=3; A2 negatif SL=4 -> reversed 0; A3 positif J=0 => total 3/12 = 25%
    const aumRes = scoreAumPtsdlAssessment(aumItems, { A1: 'U', A2: 'SL', A3: 'J' }, ['Kurang buku', '', 'Butuh tutor']);
    assert.equal(aumRes.totalScore, 3);
    assert.equal(aumRes.maxTotalScore, 12);
    assert.equal(aumRes.overallPercentage, 25);
    assert.equal(aumRes.domains.find((d) => d.code === 'P')?.percentage, 75);
    assert.equal(aumRes.domains.find((d) => d.code === 'T')?.percentage, 0);
    assert.equal(aumRes.openAnswers[2], 'Butuh tutor');

    const tpl = await buildCustomInstrumentTemplateXlsxBytes('AUM_PTSDL');
    const parsedItems = await parseCustomInstrumentSpreadsheet(tpl, 'AUM_PTSDL', 'AUM-XLSX');
    assert.equal(parsedItems.length, 3);
    assert.equal(parsedItems[1].scoring_direction, 'negatif');
  } finally {
    raw.close();
  }

  // Pastikan tidak ada butir soal hardcoded VAK/RIASEC/DCM/AUM yang tersisa
  const inspectedFiles = [
    new URL('../src/data/bkInstruments.ts', import.meta.url),
    new URL('../src/lib/bkLogic.ts', import.meta.url),
    new URL('../src/mobile/studentPortal.ts', import.meta.url),
    new URL('../src-tauri/src/student_portal.html', import.meta.url),
  ];
  const forbiddenLiterals = [
    'Saya lebih mudah mengingat materi jika membaca catatan berwarna',
    'Sering pusing, lelah, atau kurang tidur sehingga sulit berkonsentrasi',
    'Saya suka merakit, memperbaiki alat elektronik, mesin',
    'VAK_QUESTIONS',
    'RIASEC_QUESTIONS',
    'DCM_ITEMS',
  ];
  for (const url of inspectedFiles) {
    const content = readFileSync(url, 'utf8');
    for (const needle of forbiddenLiterals) {
      assert.ok(!content.includes(needle), `Teks terlarang "${needle}" tidak boleh ada di ${url.pathname}`);
    }
  }
});

test('Template Excel AKPD memuat 3 sheet + Detail_Aspek 4 aspek (50 butir) & parser menerima No_1..No_50 serta memperingatkan saat jawaban 0', async () => {
  const { db, raw } = createSqliteTestExecutor();
  try {
    await seedDatabase(db);
    const smkX = await listAkpdQuestions(db, 'SMK-X');
    assert.equal(smkX.length, 50);

    const students = [
      {
        id: 1,
        nisn: '0091112223',
        full_name: 'Nadia Putri',
        gender: 'P' as const,
        class_name: 'X-TKJ-1',
        grade_level: 'X',
        birth_place_date: '',
        address: '',
        parent_name: '',
        parent_phone: '',
        family_condition: '',
        is_kip: 0,
        risk_flag: 0,
        status: 'Aktif' as const,
      },
    ];

    const tplBytes = await buildAkpdTemplateXlsxBytes(smkX, students);
    const wb = await readTestWorkbook(tplBytes);
    assert.deepEqual(
      wb.worksheets.map((ws) => ws.name),
      ['Impor_AKPD', 'Daftar_Kode_Soal', 'Detail_Aspek'],
    );

    const kodeRows = testSheetToJson(wb.getWorksheet('Daftar_Kode_Soal')!);
    assert.equal(kodeRows.length, 50);
    assert.ok('Aspek' in kodeRows[0]);

    const aspekRows = testSheetToJson(wb.getWorksheet('Detail_Aspek')!);
    assert.equal(aspekRows.length, 5); // Pribadi, Sosial, Belajar, Karier + Total
    assert.deepEqual(
      aspekRows.slice(0, 4).map((r) => r['Aspek']),
      ['Pribadi', 'Sosial', 'Belajar', 'Karier'],
    );
    assert.equal(
      aspekRows.slice(0, 4).reduce((s, r) => s + Number(r['Jumlah Butir']), 0),
      50,
    );
    assert.equal(aspekRows[4]['Aspek'], 'Total');
    assert.equal(Number(aspekRows[4]['Jumlah Butir']), 50);

    // Template kosong harus memunculkan warning agar 0 jawaban tidak disimpan diam-diam
    const blankParsed = await parseAkpdSpreadsheet(tplBytes, students, smkX);
    assert.equal(blankParsed.matched.length, 1);
    assert.ok(blankParsed.warning);

    // Uji variasi header: No_1..No_50 plus variasi #2, Q3, No.4, 5
    const customHeaders = [
      'NISN',
      'Nama Siswa',
      'Kelas',
      ...Array.from({ length: 50 }, (_, idx) => {
        const n = idx + 1;
        if (n === 2) return '#2';
        if (n === 3) return 'Q3';
        if (n === 4) return 'No.4';
        if (n === 5) return '5';
        return `No_${n}`;
      }),
    ];
    const customRow = [
      '0091112223',
      'Nadia Putri',
      'X-TKJ-1',
      ...Array.from({ length: 50 }, (_, idx) => {
        const n = idx + 1;
        return [1, 2, 3, 4, 5, 50].includes(n) ? (n % 2 === 0 ? 'Ya' : '1') : '';
      }),
    ];
    const customBytes = await buildTestXlsx([customHeaders, customRow], 'Impor');

    const parsed = await parseAkpdSpreadsheet(customBytes, students, smkX);
    assert.equal(parsed.warning, undefined);
    assert.equal(parsed.recognizedColumnsCount, 50);
    assert.equal(parsed.matched.length, 1);
    assert.deepEqual(parsed.matched[0].answerIds, [
      'AKPD-SMK-X-01',
      'AKPD-SMK-X-02',
      'AKPD-SMK-X-03',
      'AKPD-SMK-X-04',
      'AKPD-SMK-X-05',
      'AKPD-SMK-X-50',
    ]);
  } finally {
    raw.close();
  }
});

test('Impor Excel menangani serial tanggal lahir (desimal), format tanggal, nama ortu/wali tanpa tertimpa kolom NIK/HP atau "-"', async () => {
  assert.equal(formatExcelDateOrText(40562.291666666664), '2011-01-19');
  assert.equal(formatExcelDateOrText('40562.291666666664'), '2011-01-19');
  assert.equal(formatExcelDateOrText('19/01/2011'), '2011-01-19');
  assert.equal(formatExcelDateOrText('19-01-2011'), '2011-01-19');
  assert.equal(formatExcelDateOrText('2011-01-19'), '2011-01-19');

  const rows = [
    [
      'NISN',
      'Nama Lengkap',
      'Kelas',
      'Tingkat',
      'Tempat Lahir',
      'Tanggal Lahir',
      'NIK Ayah',
      'No HP Ortu',
      'Nama Orang Tua',
      'Angkatan',
    ],
    [
      '0110001',
      'Citra Lestari',
      'X-A',
      'X',
      'Sleman',
      40562.291666666664,
      '3404010101800001',
      '08123456789',
      'Hendra Wijaya',
      '',
    ],
    [
      '0110002',
      'Dimas Pratama',
      'XII-B',
      'XII',
      'Bantul',
      '14/08/2008',
      '3402010101780002',
      '08561112223',
      '-',
      '2024',
    ],
  ];
  const bytes = await buildTestXlsx(rows, 'Data_Siswa');

  const parsed = await parseStudentsSpreadsheet(bytes);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].birth_place_date, 'Sleman, 2011-01-19');
  assert.equal(parsed[0].parent_name, 'Hendra Wijaya');
  assert.equal(parsed[0].parent_phone, '08123456789');
  assert.equal(parsed[1].birth_place_date, 'Bantul, 2008-08-14');
  assert.equal(parsed[1].parent_name, '');
  assert.equal(parsed[1].cohort_year, '2024');

  // Kolom alternatif Nama Wali & TTL tergabung serial
  const bytes2 = await buildTestXlsx([
    ['Nama Siswa', 'Rombel', 'TTL', 'Nama Wali', 'Pekerjaan Ayah'],
    ['Rina Kartika', 'VIII-C', 40562.291666666664, 'Ibu Sri Wahyuni', 'Wiraswasta'],
  ]);
  const parsed2 = await parseStudentsSpreadsheet(bytes2);
  assert.equal(parsed2[0].birth_place_date, '2011-01-19');
  assert.equal(parsed2[0].parent_name, 'Ibu Sri Wahyuni');

  // Re-impor parsial tidak menimpa nama orang tua yang sudah ada
  const { db, raw } = createSqliteTestExecutor();
  try {
    await seedDatabase(db);
    await importStudentsBatch(db, [parsed[0]]);
    await importStudentsBatch(db, [{ ...parsed[0], parent_name: '', birth_place_date: '' }]);
    const stored = await listStudents(db);
    assert.equal(stored[0].parent_name, 'Hendra Wijaya');
    assert.equal(stored[0].birth_place_date, 'Sleman, 2011-01-19');
  } finally {
    raw.close();
  }
});

test('Angkatan, Riwayat Angkatan, Profil 360° lengkap, Laporan PDF/WA & preferensi konfirmasi hapus berfungsi', async () => {
  assert.equal(inferCohortYear('XII', 'XII-A', 2026), '2024');
  assert.equal(inferCohortYear('XI', 'XI-B', 2026), '2025');
  assert.equal(inferCohortYear('X', 'X-C', 2026), '2026');

  const { db, raw } = createSqliteTestExecutor();
  try {
    await seedDatabase(db);
    const id24 = await saveStudent(db, {
      nisn: '24001',
      full_name: 'Alumni Angkatan 2024',
      gender: 'L',
      class_name: 'XII-IPA-1',
      grade_level: 'XII',
      cohort_year: '2024',
      birth_place_date: 'Yogyakarta, 2008-03-10',
      address: 'Jl. Kenanga No. 2',
      parent_name: 'Bapak Hasan',
      parent_phone: '08139990001',
      family_condition: 'Lengkap',
      is_kip: 0,
      risk_flag: 0,
      status: 'Aktif',
    });
    const id26 = await saveStudent(db, {
      nisn: '26001',
      full_name: 'Siswa Baru 2026',
      gender: 'P',
      class_name: 'X-A',
      grade_level: 'X',
      cohort_year: '2026',
      birth_place_date: 'Sleman, 2011-01-19',
      address: 'Jl. Melati No. 5',
      parent_name: 'Ibu Aminah',
      parent_phone: '08139990002',
      family_condition: 'Lengkap',
      is_kip: 1,
      risk_flag: 0,
      status: 'Aktif',
    });

    // Arsipkan Angkatan 2024 -> alumni, tidak mengganggu siswa Angkatan 2026
    const moved = await archiveCohortStudents(db, '2024', 'Lulus');
    assert.equal(moved, 1);
    let all = await listStudents(db);
    assert.equal(all.find((s) => s.id === id24)?.status, 'alumni');
    assert.equal(isStudentActive(all.find((s) => s.id === id26)!), true);

    // Pulihkan kembali ke active
    const restored = await archiveCohortStudents(db, '2024', 'Aktif');
    assert.equal(restored, 1);
    all = await listStudents(db);
    assert.equal(all.find((s) => s.id === id24)?.status, 'active');

    // Isi rekam lengkap 360° (surat panggilan, tamu, konseling, AKPD)
    await createGeneratedLetter(db, {
      letter_number: '099/BK-SIGURUBK/2026',
      letter_type: 'PANGGILAN_ORTU',
      student_id: id26,
      issue_date: '2026-11-28',
      content_json: JSON.stringify({ title: 'SURAT PANGGILAN ORANG TUA', subject: 'Koordinasi Belajar', details: [] }),
      nextCounter: 99,
    });
    await saveGuestBookEntry(db, {
      visit_date: '2026-11-28',
      visitor_name: 'Ibu Aminah',
      visitor_role: 'Orang Tua',
      related_student_id: id26,
      purpose: 'Menghadiri panggilan orang tua',
      follow_up: 'Pendampingan belajar di rumah',
    });
    const detail = await getStudent360Detail(db, id26);
    assert.equal(detail.generatedLetters.length, 1);
    assert.equal(detail.guestBookEntries.length, 1);

    const cfg = await getSchoolSettings(db);
    assert.equal(cfg.confirm_student_delete ?? 1, 1);
    await updateConfirmStudentDeletePref(db, false);
    assert.equal((await getSchoolSettings(db)).confirm_student_delete, 0);
    await updateConfirmStudentDeletePref(db, true);
    assert.equal((await getSchoolSettings(db)).confirm_student_delete, 1);

    const pdfBytes = buildStudentReportPdfBytes(detail, cfg, []);
    assert.equal(String.fromCharCode(...pdfBytes.slice(0, 4)), '%PDF');
    const waSummary = formatStudentReportWhatsApp(detail, cfg, []);
    assert.ok(waSummary.includes('Siswa Baru 2026'));
    assert.ok(waSummary.includes('099/BK-SIGURUBK/2026'));
  } finally {
    raw.close();
  }
});

test('Sinkronisasi Delta Wi-Fi menghindari duplikasi antar perangkat dan membatasi log maksimal 50 entri', async () => {
  const { db: dbA, raw: rawA } = createSqliteTestExecutor();
  const { db: dbB, raw: rawB } = createSqliteTestExecutor();
  const store = new Map<string, string>();
  const prevStorage = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    },
  });
  try {
    await seedDatabase(dbA);
    await seedDatabase(dbB);

    const sidA = await saveStudent(dbA, {
      nisn: '90011',
      full_name: 'Siswa Perangkat A',
      gender: 'L',
      class_name: 'X-A',
      grade_level: 'X',
      cohort_year: '2026',
      birth_place_date: '',
      address: '',
      parent_name: 'Pak Rudi',
      parent_phone: '0812000111',
      family_condition: '',
      is_kip: 0,
      risk_flag: 0,
      status: 'Aktif',
    });
    await saveCounselingRecord(dbA, {
      student_id: sidA,
      session_date: '2026-11-20',
      session_number: 1,
      service_type: 'Individu',
      referral_source: 'Wali Kelas',
      symptoms: 'Sulit mengatur jadwal',
      diagnosis: '',
      counseling_approach: 'SFBC',
      summary: 'Menyusun jadwal harian',
      follow_up_plan: 'Evaluasi 1 minggu',
      next_session_date: '2026-11-27',
    });

    const deltaFromA = await buildSyncDelta(dbA, '', 'dev-a');
    assert.equal(deltaFromA.students.length, 1);
    assert.equal(deltaFromA.counselingRecords.length, 1);

    const merge1 = await mergeSyncDelta(dbB, deltaFromA);
    assert.equal(merge1.inserted, 2);
    // Sinkron ulang dengan delta yang sama harus bebas duplikat
    const merge2 = await mergeSyncDelta(dbB, deltaFromA);
    assert.equal(merge2.inserted, 0);
    assert.equal((await listStudents(dbB)).length, 1);
    assert.equal((await listCounselingRecords(dbB)).length, 1);

    // Uji batas maksimal 50 log dan pembersihan log/tembolok
    let syncState = loadWifiSyncState();
    for (let i = 0; i < 65; i++) {
      syncState = appendWifiSyncLog(syncState, {
        timestamp: `2026-11-28 10:${String(i % 60).padStart(2, '0')}:00`,
        direction: 'Peer',
        peerLabel: '192.168.1.10:43780',
        pushed: 1,
        pulledInserted: 1,
        pulledUpdated: 0,
        skipped: 0,
        status: 'Sukses',
        note: `Sesi ${i + 1}`,
      });
    }
    assert.equal(syncState.logs.length, SYNC_LOG_MAX_ENTRIES);
    assert.equal(syncState.logs[0].note, 'Sesi 65');
    syncState = clearWifiSyncLogs(syncState, true);
    assert.equal(syncState.logs.length, 0);
    assert.equal(syncState.lastSyncAt, '');
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage });
    rawA.close();
    rawB.close();
  }
});

test('Kotak Masalah Template, Parser Google Form (Excel/CSV), Deduplikasi Impor, Preferensi Donasi & Tema Gelap/Terang', async () => {
  const tplBytes = await buildInboxTemplateXlsxBytes();
  const tplWb = await readTestWorkbook(tplBytes);
  assert.deepEqual(
    tplWb.worksheets.map((ws) => ws.name),
    ['Templat_Kotak_Masalah', 'Panduan_Google_Form'],
  );

  const students = [
    {
      id: 101,
      nisn: '0081234567',
      full_name: 'Aulia Rahma Putri',
      gender: 'P' as const,
      class_name: 'X-A',
      grade_level: 'X',
      cohort_year: '2026',
      birth_place_date: '',
      address: '',
      parent_name: '',
      parent_phone: '',
      family_condition: '',
      is_kip: 0,
      risk_flag: 0,
      status: 'Aktif' as const,
    },
    {
      id: 102,
      nisn: '0087654321',
      full_name: 'Rafi Pratama',
      gender: 'L' as const,
      class_name: 'XI-B',
      grade_level: 'XI',
      cohort_year: '2025',
      birth_place_date: '',
      address: '',
      parent_name: '',
      parent_phone: '',
      family_condition: '',
      is_kip: 0,
      risk_flag: 0,
      status: 'Aktif' as const,
    },
  ];

  // Uji format respons khas Google Form + baris belum cocok + baris kosong
  const gfRows = [
    [
      'Cap Waktu',
      'NISN',
      'Nama Kamu',
      'Kelas Saat Ini',
      'Topik Masalah',
      'Ceritakan masalahmu',
      'Seberapa mendesak?',
      'No. WhatsApp',
      'Waktu Luang',
    ],
    [
      46354.354166666664,
      '0081234567',
      'Aulia Putri',
      'X A',
      'Belajar',
      'Sulit mengatur jadwal belajar menjelang PAS.',
      'Mendesak / Tinggi',
      '081234567890',
      'Jam Istirahat',
    ],
    [
      '28/11/2026 09:15:00',
      '',
      'Rafi Pratama',
      'XI B',
      'Sosial',
      'Merasa canggung beradaptasi di kelompok tugas.',
      '1',
      '',
      'Sepulang Sekolah',
    ],
    [
      '28/11/2026 10:00:00',
      '',
      'Siswa Baru Belum Terdata',
      'XII-Z',
      'Pribadi',
      'Ingin berkonsultasi mengenai pilihan studi lanjut.',
      '',
      '0899887766',
      'Kapan saja',
    ],
    ['', '', '', '', '', '', '', '', ''],
  ];
  const gfBytes = await buildTestXlsx(gfRows, 'Form Responses 1');

  const parsed = await parseInboxSpreadsheet(gfBytes, students);
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.skippedEmpty, 1);
  assert.equal(parsed.unmatchedCount, 1);
  assert.equal(parsed.rows[0].student_name, 'Aulia Rahma Putri');
  assert.equal(parsed.rows[0].class_name, 'X-A');
  assert.equal(parsed.rows[0].urgency, 'Tinggi');
  assert.ok(parsed.rows[0].reported_at.startsWith('2026-11-28'));
  assert.equal(parsed.rows[1].matched_student_id, 102);
  assert.equal(parsed.rows[1].urgency, 'Rendah');
  assert.equal(parsed.rows[2].matched_student_id, null);
  assert.equal(parsed.rows[2].urgency, 'Sedang');

  const { db, raw } = createSqliteTestExecutor();
  const store = new Map<string, string>();
  const prevStorage = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    },
  });
  try {
    await seedDatabase(db);

    const imp1 = await importStudentInboxBatch(db, parsed);
    assert.equal(imp1.inserted, 3);
    assert.equal(imp1.duplicates, 0);
    assert.equal(imp1.unmatchedCount, 1);

    // Re-impor ulang berkas yang sama wajib bebas duplikat
    const imp2 = await importStudentInboxBatch(db, parsed);
    assert.equal(imp2.inserted, 0);
    assert.equal(imp2.duplicates, 3);
    assert.equal((await listStudentInbox(db)).length, 3);

    // Uji status & catatan perbaikan RPL
    await saveRplDocument(db, {
      academic_year: '2026/2027',
      semester: 'Ganjil',
      target_class: 'X-A',
      service_component: 'Layanan Dasar',
      service_domain: 'Belajar',
      topic: 'Manajemen Waktu PAS',
      skkpd_goal: 'Kematangan Intelektual',
      purpose: 'Mengatur jadwal belajar',
      method: 'Diskusi',
      media: 'LKPD',
      steps: { durasi: '45 Menit', apersepsi: 'A', inti: 'B', penutup: 'C' },
      lkpd_text: 'Refleksi',
      evaluation: {
        proses: 'Aktif',
        hasil: 'Baik',
        status: 'Perlu Perbaikan',
        revisionNote: 'Tambah contoh jadwal harian',
      },
    });
    const rpls = await listRplDocuments(db);
    assert.equal(rpls.length, 1);
    const ev = JSON.parse(rpls[0].evaluation_json) as { status?: string; revisionNote?: string };
    assert.equal(ev.status, 'Perlu Perbaikan');
    assert.equal(ev.revisionNote, 'Tambah contoh jadwal harian');

    // Uji preferensi sembunyikan tombol donasi kiri
    const initCfg = await getSchoolSettings(db);
    assert.equal(initCfg.hide_sidebar_donation ?? 0, 0);
    await updateHideDonationPref(db, true);
    assert.equal((await getSchoolSettings(db)).hide_sidebar_donation, 1);
    await updateHideDonationPref(db, false);
    assert.equal((await getSchoolSettings(db)).hide_sidebar_donation, 0);

    // Uji preferensi tema gelap/terang
    assert.equal(getStoredTheme(), 'light');
    applyAppTheme('dark');
    assert.equal(getStoredTheme(), 'dark');
    applyAppTheme('light');
    assert.equal(getStoredTheme(), 'light');
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage });
    raw.close();
  }
});

test('twin same-name same-class students: student/AKPD/inbox resolution, no overwrite, ambiguity warnings & UI labels', async () => {
  const { db, raw } = createSqliteTestExecutor();
  const makeXlsx = buildTestXlsx;

  try {
    await seedDatabase(db);
    const questions = (await listAkpdQuestions(db)).filter((q) => q.package_key === 'SMA-X');
    assert.ok(questions.length >= 2);

    // 1. Impor Data Siswa awal: 2 siswa bernama persis sama di kelas X-A + 1 teman sekelas beda nama
    const initialBytes = await makeXlsx([
      ['NISN', 'NIS / NIPD', 'Nama Lengkap', 'L/P', 'Kelas', 'Nama Orang Tua/Wali'],
      ['0090001111', '1001', 'Ahmad Fauzi', 'L', 'X-A', 'Pak Hendra'],
      ['0090002222', '1002', 'Ahmad Fauzi', 'L', 'X-A', 'Bu Siti'],
      ['0090003333', '1003', 'Budi Santoso', 'L', 'X-A', 'Pak Joko'],
    ]);
    const initialParsed = await parseStudentsSpreadsheet(initialBytes);
    assert.equal(initialParsed.length, 3);
    const impInit = await importStudentsBatch(db, initialParsed);
    assert.equal(impInit.inserted, 3);
    assert.equal(impInit.ambiguousCount, 0);
    assert.ok(impInit.duplicateNamesInFile.some((d) => d.includes('Ahmad Fauzi (X-A)')));

    let allStudents = await listStudents(db);
    assert.equal(allStudents.length, 3);
    const twinA = allStudents.find((s) => s.nisn === '0090001111');
    const twinB = allStudents.find((s) => s.nisn === '0090002222');
    const peerBudi = allStudents.find((s) => s.nisn === '0090003333');
    assert.ok(twinA && twinB && peerBudi);
    assert.notEqual(twinA.id, twinB.id);

    // 2. Re-impor: update twinB via NIS (tanpa NISN), tambah twinC (tanpa NISN) via NIS baru, dan 1 baris ambigu tanpa NISN/NIS
    const followUpBytes = await makeXlsx([
      ['NISN', 'NIS / NIPD', 'Nama Lengkap', 'L/P', 'Kelas', 'Nama Orang Tua/Wali'],
      ['', '1002', 'Ahmad Fauzi', 'L', 'X-A', 'Bu Siti (Diperbarui)'],
      ['', '1004', 'Ahmad Fauzi', 'L', 'X-A', 'Pak Dedi'],
      ['', '', 'Ahmad Fauzi', 'L', 'X-A', 'Harus Dilewati'],
    ]);
    const impFollow = await importStudentsBatch(db, await parseStudentsSpreadsheet(followUpBytes));
    assert.equal(impFollow.inserted, 1);
    assert.equal(impFollow.updated, 1);
    assert.equal(impFollow.skipped, 1);
    assert.equal(impFollow.ambiguousCount, 1);
    assert.equal(impFollow.ambiguousRows.length, 1);

    allStudents = await listStudents(db);
    assert.equal(allStudents.length, 4);
    assert.equal(allStudents.find((s) => s.nisn === '0090001111')?.parent_name, 'Pak Hendra');
    assert.equal(allStudents.find((s) => s.nis === '1002')?.parent_name, 'Bu Siti (Diperbarui)');
    const twinC = allStudents.find((s) => s.nis === '1004');
    assert.ok(twinC);
    assert.equal(twinC.nisn, '');

    // Pastikan NISN yang dimiliki twinB tidak tertukar ke twinA walau nama+kelas sama
    const directRes = resolveStudentMatch(
      { nisn: '0090002222', fullName: 'Ahmad Fauzi', className: 'X-A' },
      allStudents,
    );
    assert.equal(directRes.kind, 'matched');
    assert.equal(directRes.student?.id, twinB.id);

    // 3. Impor AKPD: pisahkan twinA lewat NISN, twinC lewat NIS, dan flag baris ambigu tanpa NISN/NIS
    const akpdBytes = await makeXlsx([
      ['NISN', 'NIS', 'Nama Siswa', 'Kelas', questions[0].id, questions[1].id],
      ['0090001111', '', 'Ahmad Fauzi', 'X-A', '1', ''],
      ['', '1004', 'Ahmad Fauzi', 'X-A', '', 'Ya'],
      ['', '', 'Ahmad Fauzi', 'X-A', '1', '1'],
    ], 'Impor_AKPD');
    const akpdParsed = await parseAkpdSpreadsheet(akpdBytes, allStudents, questions);
    assert.equal(akpdParsed.warning, undefined);
    assert.equal(akpdParsed.matched.length, 2);
    assert.equal(akpdParsed.matched[0].studentId, twinA.id);
    assert.deepEqual(akpdParsed.matched[0].answerIds, [questions[0].id]);
    assert.equal(akpdParsed.matched[1].studentId, twinC.id);
    assert.deepEqual(akpdParsed.matched[1].answerIds, [questions[1].id]);
    assert.equal(akpdParsed.ambiguousNames.length, 1);
    assert.ok(akpdParsed.duplicateNameClassNames.some((d) => d.includes('Ahmad Fauzi (X-A)')));

    // 4. Impor Kotak Masalah: pisahkan twinA (NISN) & twinB (NIS) dengan isi identik di hari sama + deteksi baris ambigu
    const inboxBytes = await makeXlsx([
      ['Cap Waktu', 'NISN', 'NIS', 'Nama Siswa', 'Kelas', 'Kategori', 'Isi Pesan'],
      ['28/11/2026 08:00', '0090001111', '', 'Ahmad Fauzi', 'X-A', 'Belajar', 'Jadwal belajar padat'],
      ['28/11/2026 08:00', '', '1002', 'Ahmad Fauzi', 'X-A', 'Belajar', 'Jadwal belajar padat'],
      ['28/11/2026 09:00', '', '', 'Ahmad Fauzi', 'X-A', 'Pribadi', 'Butuh konsultasi pribadi'],
    ]);
    const inboxParsed = await parseInboxSpreadsheet(inboxBytes, allStudents);
    assert.equal(inboxParsed.rows.length, 3);
    assert.equal(inboxParsed.rows[0].matched_student_id, twinA.id);
    assert.equal(inboxParsed.rows[1].matched_student_id, twinB.id);
    assert.equal(inboxParsed.rows[2].matched_student_id, null);
    assert.equal(inboxParsed.rows[2].is_ambiguous, true);
    assert.equal(inboxParsed.ambiguousCount, 1);
    assert.ok(inboxParsed.duplicateNameClassNames.some((d) => d.includes('Ahmad Fauzi (X-A)')));

    const inboxImp = await importStudentInboxBatch(db, inboxParsed);
    assert.equal(inboxImp.inserted, 3);
    assert.equal(inboxImp.duplicates, 0);
    assert.equal(inboxImp.ambiguousCount, 1);

    // 5. Label UI pembeda untuk nama kembar di kelas yang sama + info ringkas NISN/NIS
    const dupSet = buildDuplicateNameClassSet(allStudents);
    assert.match(formatStudentOptionLabel(twinA, dupSet), /NISN 0090001111/);
    assert.match(formatStudentOptionLabel(twinC, dupSet), /NIS 1004/);
    assert.equal(formatStudentOptionLabel(peerBudi, dupSet), 'Budi Santoso (X-A • NISN 0090003333)');
    assert.equal(
      formatStudentOptionLabel(
        { id: 99, full_name: 'Ahmad Fauzi', class_name: 'X-A', nisn: '', nis: '' },
        dupSet,
      ),
      'Ahmad Fauzi (X-A • ID #99)',
    );
    assert.equal(
      formatStudentOptionLabel(
        { id: 100, full_name: 'Citra Kirana', class_name: 'X-A', nisn: '', nis: '' },
        dupSet,
      ),
      'Citra Kirana (X-A)',
    );
  } finally {
    raw.close();
  }
});

test('Student PDF report renders 4-domain AKPD horizontal bar chart & readable priority summary', async () => {
  const { db, raw } = createSqliteTestExecutor();
  try {
    await seedDatabase(db);
    const allQuestions = await listAkpdQuestions(db);
    const smaX = allQuestions.filter((q) => q.package_key === 'SMA-X');
    const pribadiIds = smaX.filter((q) => q.domain === 'Pribadi').slice(0, 3).map((q) => q.id);
    const sosialIds = smaX.filter((q) => q.domain === 'Sosial').slice(0, 1).map((q) => q.id);
    const belajarIds = smaX.filter((q) => q.domain === 'Belajar').slice(0, 2).map((q) => q.id);
    const karierIds = smaX.filter((q) => q.domain === 'Karier').slice(0, 1).map((q) => q.id);
    const chosenIds = [...pribadiIds, ...sosialIds, ...belajarIds, ...karierIds];

    const sid = await saveStudent(db, {
      nisn: '0091234567',
      nis: '26999',
      full_name: 'Nadia Kusuma',
      gender: 'P',
      class_name: 'X-A',
      grade_level: 'X',
      cohort_year: '2026',
      birth_place_date: 'Sleman, 2010-08-17',
      address: 'Jl. Magelang Km 5',
      parent_name: 'Ibu Dewi',
      parent_phone: '081233445566',
      family_condition: 'Lengkap',
      is_kip: 0,
      risk_flag: 0,
      status: 'Aktif',
    });
    await saveAkpdResponse(db, {
      academic_year: '2026/2027',
      student_id: sid,
      package_key: 'SMA-X',
      answerIds: chosenIds,
      questions: smaX,
    });

    const detail = await getStudent360Detail(db, sid);
    assert.equal(detail.akpdResponses.length, 1);

    const summary = summarizeStudentAkpdResponse(detail.akpdResponses[0], allQuestions);
    assert.equal(summary.totalScore, 7);
    assert.deepEqual(summary.topDomains, ['Pribadi']);
    assert.equal(summary.domains.find((d) => d.domain === 'Pribadi')?.score, 3);
    assert.equal(summary.domains.find((d) => d.domain === 'Pribadi')?.sharePercent, 43);
    assert.equal(
      summary.domains.reduce((s, d) => s + d.domainQuestionCount, 0),
      smaX.length,
    );

    const summaryLines = formatAkpdSummaryLines(summary);
    assert.equal(summaryLines.length, 4);
    assert.ok(summaryLines[0].startsWith('• Pribadi (3 butir, 43% • Prioritas):'));
    assert.ok(summaryLines[0].includes('(+1 butir lainnya)'));

    const fallbackSummary = summarizeStudentAkpdResponse(detail.akpdResponses[0], []);
    const fallbackLines = formatAkpdSummaryLines(fallbackSummary);
    assert.equal(fallbackLines.length, 4);
    assert.equal(fallbackLines[0], '• Pribadi (3 butir, 43% • Prioritas)');

    const cfg = await getSchoolSettings(db);
    const pdfBytes = buildStudentReportPdfBytes(detail, cfg, allQuestions);
    assert.equal(String.fromCharCode(...pdfBytes.slice(0, 4)), '%PDF');
    const pdfLatin = new TextDecoder('latin1').decode(pdfBytes);
    assert.ok(pdfLatin.includes('Komposisi Kebutuhan 4 Bidang AKPD'));
    assert.ok(pdfLatin.includes('3 butir \\(43%\\) [Prioritas]') || pdfLatin.includes('3 butir (43%) [Prioritas]'));
    assert.ok(pdfLatin.includes('Belajar'));
    assert.ok(pdfLatin.includes('Karier'));
  } finally {
    raw.close();
  }
});

test('Migrasi & status intervensi siswa + lencana Aktif berdampingan EWS + sinkronisasi', async () => {
  const { db, raw } = createSqliteTestExecutor();
  const { db: dbPeer, raw: rawPeer } = createSqliteTestExecutor();
  try {
    // Simulasikan tabel siswa lama sebelum kolom intervention_status ditambahkan, lalu jalankan migrasi aman
    const legacy = new DatabaseSync(':memory:');
    legacy.exec(`
      CREATE TABLE students (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nisn TEXT NOT NULL DEFAULT '',
        full_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'Aktif'
      );
      INSERT INTO students (nisn, full_name, status) VALUES ('0077770001', 'Rafi Lama', 'Aktif');
    `);
    const cols = legacy.prepare('PRAGMA table_info(students);').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'intervention_status')) {
      legacy.exec("ALTER TABLE students ADD COLUMN intervention_status TEXT NOT NULL DEFAULT 'none';");
    }
    if (!cols.some((c) => c.name === 'intervention_updated_at')) {
      legacy.exec("ALTER TABLE students ADD COLUMN intervention_updated_at TEXT NOT NULL DEFAULT '';");
    }
    const migratedRow = legacy.prepare("SELECT intervention_status, status FROM students WHERE nisn = '0077770001';").get() as {
      intervention_status: string;
      status: string;
    };
    assert.equal(migratedRow.intervention_status, 'none');
    assert.equal(migratedRow.status, 'Aktif');
    legacy.close();

    await seedDatabase(db);
    await seedDatabase(dbPeer);

    const sid = await saveStudent(db, {
      nisn: '0095550001',
      nis: '26555',
      full_name: 'Bagas Prasetyo',
      gender: 'L',
      class_name: 'XI-A',
      grade_level: 'XI',
      cohort_year: '2025',
      birth_place_date: '',
      address: '',
      parent_name: 'Ibu Lina',
      parent_phone: '081299990000',
      family_condition: 'Lengkap',
      is_kip: 1,
      risk_flag: 0,
      status: 'Aktif',
    });

    let student = (await listStudents(db)).find((s) => s.id === sid)!;
    assert.equal(student.intervention_status, 'none');

    // Siswa Aktif + EWS Tinggi + default 'none': wajib tampil 'Aktif' + 'EWS Tinggi', TIDAK menampilkan 'Tidak Ada Intervensi'
    const defaultBadges = getVisibleStudentBadges(student, { severity: 'high' });
    assert.deepEqual(
      defaultBadges.map((b) => b.label),
      ['Aktif', 'EWS Tinggi', 'KIP'],
    );
    assert.ok(!defaultBadges.some((b) => b.label.includes('Tidak Ada Intervensi')));

    // Ubah status intervensi menjadi Sedang Intervensi
    await updateStudentInterventionStatus(db, sid, 'in_progress');
    student = (await listStudents(db)).find((s) => s.id === sid)!;
    assert.equal(student.intervention_status, 'in_progress');
    assert.ok((student.intervention_updated_at ?? '').length >= 10);
    assert.deepEqual(
      getVisibleStudentBadges(student, { severity: 'high' }).map((b) => b.label),
      ['Aktif', 'EWS Tinggi', 'Sedang Intervensi', 'KIP'],
    );

    // Ubah ke Intervensi Selesai & pastikan re-impor data siswa tidak menghapus status intervensi
    await updateStudentInterventionStatus(db, sid, 'completed');
    await importStudentsBatch(db, [
      {
        nisn: '0095550001',
        nis: '26555',
        full_name: 'Bagas Prasetyo',
        gender: 'L',
        class_name: 'XI-A',
        grade_level: 'XI',
        cohort_year: '2025',
        birth_place_date: 'Sleman, 2009-01-01',
        address: '',
        parent_name: '',
        parent_phone: '',
        family_condition: '',
        is_kip: 1,
        risk_flag: 0,
        status: 'Aktif',
      },
    ]);
    student = (await listStudents(db)).find((s) => s.id === sid)!;
    assert.equal(student.intervention_status, 'completed');
    assert.deepEqual(
      getVisibleStudentBadges(student, { severity: 'medium' }).map((b) => b.label),
      ['Aktif', 'EWS Pantau', 'Intervensi Selesai', 'KIP'],
    );

    // Pastikan kolom intervensi ikut tersinkronisasi melalui Wi-Fi delta sync
    const delta = await buildSyncDelta(db, '', 'dev-intv');
    assert.equal(delta.students[0].intervention_status, 'completed');
    await mergeSyncDelta(dbPeer, delta);
    const peerStudents = await listStudents(dbPeer);
    assert.equal(peerStudents.length, 1);
    assert.equal(peerStudents[0].intervention_status, 'completed');
  } finally {
    raw.close();
    rawPeer.close();
  }
});

test('Template & Impor Hasil Excel VAK, RIASEC, DCM, dan AUM PTSDL (Mode Rekap Bidang & Mode Per Butir)', async () => {
  const { db, raw } = createSqliteTestExecutor();
  const makeXlsx = buildTestXlsx;

  try {
    await seedDatabase(db);
    const idTwin1 = await saveStudent(db, {
      nisn: '0081110001',
      nis: '3001',
      full_name: 'Citra Dewi',
      gender: 'P',
      class_name: 'X-A',
      grade_level: 'X',
      cohort_year: '2026',
      birth_place_date: '',
      address: '',
      parent_name: '',
      parent_phone: '',
      family_condition: '',
      is_kip: 0,
      risk_flag: 0,
      status: 'Aktif',
    });
    const idTwin2 = await saveStudent(db, {
      nisn: '',
      nis: '3002',
      full_name: 'Citra Dewi',
      gender: 'P',
      class_name: 'X-A',
      grade_level: 'X',
      cohort_year: '2026',
      birth_place_date: '',
      address: '',
      parent_name: '',
      parent_phone: '',
      family_condition: '',
      is_kip: 0,
      risk_flag: 0,
      status: 'Aktif',
    });
    const students = await listStudents(db);

    // 1. Cek Template Excel tiap instrumen (NISN & NIS teks '@', 1 baris contoh, sheet Petunjuk)
    for (const instrType of ['VAK', 'RIASEC', 'DCM', 'AUM_PTSDL'] as const) {
      const bytes = await buildOtherAssessmentResultTemplateXlsxBytes(instrType, students);
      const wb = await readTestWorkbook(bytes);
      assert.equal(wb.worksheets.length, 2);
      assert.equal(wb.worksheets[1].name, 'Petunjuk');
      const sheet = wb.worksheets[0];
      assert.equal(sheet.getCell('A2').numFmt, '@');
      assert.equal(sheet.getCell('B2').numFmt, '@');
      assert.equal(typeof sheet.getCell('A2').value, 'string');
      assert.equal(typeof sheet.getCell('B2').value, 'string');
      const rows = testSheetToJson(sheet);
      assert.equal(rows.length, 1);
    }

    // 2. Uji Mode Rekap Skor untuk VAK & RIASEC & DCM & AUM_PTSDL + validasi baris gagal/ambigu
    const vakRekapBytes = await makeXlsx([
      ['NISN', 'NIS', 'Nama Siswa', 'Kelas', 'Tanggal Asesmen', 'Visual', 'Auditori', 'Kinestetik'],
      ['0081110001', '', 'Citra Dewi', 'X-A', '2026-11-28', 18, 8, 4],
      ['', '3002', 'Citra Dewi', 'X-A', '2026-11-28', 6, 15, 9],
      ['', '', 'Citra Dewi', 'X-A', '2026-11-28', 10, 10, 10], // ambigu kembar tanpa NISN/NIS
      ['0099999999', '', 'Tidak Ada', 'X-Z', '2026-11-28', 12, 9, 8], // tidak cocok DB
      ['0081110001', '', 'Citra Dewi', 'X-A', '2026-11-28', '', '', ''], // nilai kosong
    ]);
    const vakRekap = await parseOtherAssessmentResultsSpreadsheet(vakRekapBytes, 'VAK', students);
    assert.equal(vakRekap.detectedFormat, 'rekap');
    assert.equal(vakRekap.matched.length, 2);
    assert.equal(vakRekap.matched[0].studentId, idTwin1);
    assert.match(vakRekap.matched[0].resultSummary, /Dominan Visual/);
    assert.equal(vakRekap.matched[1].studentId, idTwin2);
    assert.match(vakRekap.matched[1].resultSummary, /Dominan Auditori/);
    assert.equal(vakRekap.ambiguousCount, 1);
    assert.equal(vakRekap.skippedReasons.length, 3);

    const riasecRekapBytes = await makeXlsx([
      ['NISN', 'NIS', 'Nama Siswa', 'Kelas', 'Tanggal Asesmen', 'R', 'I', 'A', 'S', 'E', 'C'],
      ['', '3002', 'Citra Dewi', 'X-A', '2026-11-28', 4, 15, 11, 13, 6, 3],
    ]);
    const riasecRekap = await parseOtherAssessmentResultsSpreadsheet(riasecRekapBytes, 'RIASEC', students);
    assert.equal(riasecRekap.detectedFormat, 'rekap');
    assert.equal(riasecRekap.matched[0].studentId, idTwin2);
    assert.match(riasecRekap.matched[0].resultSummary, /Kode Holland ISA/);

    const dcmRekapBytes = await buildOtherAssessmentResultTemplateXlsxBytes('DCM', students);
    const dcmRekap = await parseOtherAssessmentResultsSpreadsheet(dcmRekapBytes, 'DCM', students);
    assert.equal(dcmRekap.detectedFormat, 'rekap');
    assert.equal(dcmRekap.matched.length, 1);
    assert.match(dcmRekap.matched[0].resultSummary, /Total 4 butir/);

    const aumRekapBytes = await buildOtherAssessmentResultTemplateXlsxBytes('AUM_PTSDL', students);
    const aumRekap = await parseOtherAssessmentResultsSpreadsheet(aumRekapBytes, 'AUM_PTSDL', students);
    assert.equal(aumRekap.detectedFormat, 'rekap');
    assert.equal(aumRekap.matched.length, 1);
    assert.match(aumRekap.matched[0].resultSummary, /P:75 T:80 S:70 D:68 L:82/);

    // 3. Uji Mode Jawaban per Nomor Butir untuk VAK (A/B/C), RIASEC (1/0/Ya), DCM (1/0/Ya/V), AUM_PTSDL (J/K/S/U/SL & 1-5 +/-)
    const vakItemBytes = await makeXlsx([
      ['NISN', 'Nama Siswa', 'Kelas', '1', '2', '3', '4'],
      ['0081110001', 'Citra Dewi', 'X-A', 'C', 'C', 'A', 'C'],
    ]);
    const vakItemsParsed = await parseOtherAssessmentResultsSpreadsheet(vakItemBytes, 'VAK', students);
    assert.equal(vakItemsParsed.detectedFormat, 'butir');
    assert.equal(vakItemsParsed.matched.length, 1);
    assert.match(vakItemsParsed.matched[0].resultSummary, /Dominan Kinestetik/);

    const riasecBank: CustomInstrumentItemRow[] = [
      { id: 'RI-1', instrument_id: 'RI', item_number: 1, domain_code: 'S', domain_label: 'Social', statement: '', scoring_direction: 'positif', option_a_label: '', option_b_label: '', option_c_label: '' },
      { id: 'RI-2', instrument_id: 'RI', item_number: 2, domain_code: 'E', domain_label: 'Enterprising', statement: '', scoring_direction: 'positif', option_a_label: '', option_b_label: '', option_c_label: '' },
      { id: 'RI-3', instrument_id: 'RI', item_number: 3, domain_code: 'A', domain_label: 'Artistic', statement: '', scoring_direction: 'positif', option_a_label: '', option_b_label: '', option_c_label: '' },
    ];
    const riasecItemBytes = await makeXlsx([
      ['NIS', 'Nama Siswa', 'Kelas', '1', '2', '3'],
      ['3002', 'Citra Dewi', 'X-A', 'Ya', 5, '0'],
    ]);
    const riasecItemParsed = await parseOtherAssessmentResultsSpreadsheet(riasecItemBytes, 'RIASEC', students, riasecBank);
    assert.equal(riasecItemParsed.detectedFormat, 'butir');
    assert.equal(riasecItemParsed.matched[0].studentId, idTwin2);
    assert.match(riasecItemParsed.matched[0].resultSummary, /Kode Holland ES/);

    const dcmBank: CustomInstrumentItemRow[] = [
      { id: 'D-1', instrument_id: 'DC', item_number: 1, domain_code: '1. Kesehatan', domain_label: '1. Kesehatan', statement: '', scoring_direction: 'positif', option_a_label: '', option_b_label: '', option_c_label: '' },
      { id: 'D-2', instrument_id: 'DC', item_number: 2, domain_code: '7. Kebiasaan Belajar', domain_label: '7. Kebiasaan Belajar', statement: '', scoring_direction: 'positif', option_a_label: '', option_b_label: '', option_c_label: '' },
    ];
    const dcmItemBytes = await makeXlsx([
      ['NISN', 'Nama Siswa', 'Kelas', 'No 1', 'No 2'],
      ['0081110001', 'Citra Dewi', 'X-A', '0', 'V'],
    ]);
    const dcmItemParsed = await parseOtherAssessmentResultsSpreadsheet(dcmItemBytes, 'DCM', students, dcmBank);
    assert.equal(dcmItemParsed.detectedFormat, 'butir');
    assert.match(dcmItemParsed.matched[0].resultSummary, /1\/2 butir — Fokus: 7\. Kebiasaan Belajar/);

    const aumBank: CustomInstrumentItemRow[] = [
      { id: 'AU-1', instrument_id: 'AU', item_number: 1, domain_code: 'P', domain_label: 'P', statement: '', scoring_direction: 'positif', option_a_label: '', option_b_label: '', option_c_label: '' },
      { id: 'AU-2', instrument_id: 'AU', item_number: 2, domain_code: 'T', domain_label: 'T', statement: '', scoring_direction: 'negatif', option_a_label: '', option_b_label: '', option_c_label: '' },
    ];
    // Uji campuran huruf (SL=4) & angka skala 1-5 (5 => 4, negatif dibalik => 0), jadi total 4/8 = 50%
    const aumItemBytes = await makeXlsx([
      ['NISN', 'Nama Siswa', 'Kelas', '1', '2'],
      ['0081110001', 'Citra Dewi', 'X-A', 'SL', 5],
    ]);
    const aumItemParsed = await parseOtherAssessmentResultsSpreadsheet(aumItemBytes, 'AUM_PTSDL', students, aumBank);
    assert.equal(aumItemParsed.detectedFormat, 'butir');
    assert.match(aumItemParsed.matched[0].resultSummary, /50% \(4\/8\)/);

    // Simpan ke DB dan pastikan aman tanpa crash pada file tidak valid
    await saveOtherAssessment(db, {
      student_id: aumItemParsed.matched[0].studentId,
      assessment_type: 'AUM_PTSDL',
      result_summary: aumItemParsed.matched[0].resultSummary,
      detail: aumItemParsed.matched[0].detail,
      taken_at: aumItemParsed.matched[0].takenAt,
    });
    assert.equal((await getStudent360Detail(db, idTwin1)).otherAssessments.length, 1);

    const invalidFileRes = await parseOtherAssessmentResultsSpreadsheet(
      new Uint8Array([1, 2, 3, 4]),
      'VAK',
      students,
    );
    assert.equal(invalidFileRes.matched.length, 0);
    assert.ok(invalidFileRes.skippedReasons.length >= 1);
  } finally {
    raw.close();
  }
});

test('Helper pembaruan aplikasi memformat error non-teknis, progres, dan catatan rilis dengan aman', () => {
  assert.match(
    formatUpdaterErrorMessage(new Error('error sending request for url: dns error')),
    /Tidak dapat terhubung ke internet/,
  );
  assert.match(
    formatUpdaterErrorMessage(new Error('404 Not Found')),
    /Belum ada paket pembaruan resmi/,
  );
  assert.match(
    formatUpdaterErrorMessage(new Error('signature verification failed')),
    /belum dapat diverifikasi keamanannya/,
  );
  assert.doesNotMatch(
    formatUpdaterErrorMessage(new Error('error sending request')),
    /endpoint|latest\.json|pubkey|http/i,
  );

  assert.equal(calcDownloadProgressPercent(500, 1000), 50);
  assert.equal(calcDownloadProgressPercent(1500, 1000), 100);
  assert.equal(calcDownloadProgressPercent(500, null), null);
  assert.equal(calcDownloadProgressPercent(500, 0), null);

  assert.match(formatReleaseSummary(''), /Penyempurnaan fitur/);
  assert.equal(formatReleaseSummary('  - Perbaikan laporan PDF\r\n- Optimasi performa  '), '- Perbaikan laporan PDF\n- Optimasi performa');
});

test('Deduplikasi multi-entitas sinkronisasi Wi-Fi & lencana Baru (< 1 jam vs >= 1 jam)', async () => {
  const dbA = createBrowserLocalDb();
  const dbB = createBrowserLocalDb();
  try {
    await dbA.execute(
      `INSERT INTO students (nisn, full_name, gender, class_name, grade_level, cohort_year, status, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8);`,
      ['9900112233', 'Citra Kirana', 'P', 'X-A', 'X', '2026', 'Aktif', '2026-11-29 03:00:00'],
    );
    await dbA.execute(
      `INSERT INTO students (nisn, full_name, gender, class_name, grade_level, cohort_year, status, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8);`,
      ['9900112244', 'Doni Pratama', 'L', 'X-A', 'X', '2026', 'Aktif', '2026-11-29 03:00:00'],
    );
    const studentsA = await listStudents(dbA);
    const s1Id = studentsA[0].id;
    const s2Id = studentsA[1].id;

    await createSociometrySession(dbA, {
      academic_year: '2026/2027',
      class_name: 'X-A',
      criteria_question: 'Teman diskusi terbaik',
      max_choices: 2,
      choices: [{ studentId: s1Id, chosenIds: [s2Id], rejectedIds: [] }],
    });
    await createStudentInboxItem(dbA, {
      student_name: 'Citra Kirana',
      class_name: 'X-A',
      nisn: '9900112233',
      category: 'Sosial',
      message: 'Kesulitan kerja kelompok',
      urgency: 'Sedang',
      reported_at: '2026-11-29 03:05:00',
      preferred_time: 'Istirahat',
    });
    await saveGuestBookEntry(dbA, {
      visit_date: '2026-11-29',
      visitor_name: 'Ibu Citra',
      visitor_role: 'Orang Tua',
      related_student_id: s1Id,
      purpose: 'Diskusi perkembangan belajar',
      follow_up: 'Monitoring mingguan',
    });
    await saveOtherAssessment(dbA, {
      student_id: s1Id,
      assessment_type: 'VAK',
      result_summary: 'Visual (V:6 A:3 K:2)',
      detail: { mode: 'ABC' },
      taken_at: '2026-11-29 03:05:00',
    });

    const delta1 = await buildSyncDelta(dbA, '', 'dev-a');
    const firstMerge = await mergeSyncDelta(dbB, delta1);
    assert.ok(firstMerge.inserted >= 6);

    // Sinkronisasi ulang identik: tidak boleh menumpuk atau meng-update baris sama
    const secondMerge = await mergeSyncDelta(dbB, delta1);
    assert.equal(secondMerge.inserted, 0);
    assert.equal(secondMerge.updated, 0);
    assert.ok(secondMerge.skipped >= 6);

    const studentsB = await listStudents(dbB);
    assert.equal(studentsB.length, 2);
    assert.ok(isSyncedRecently(studentsB[0].synced_at));
    assert.equal((await listSociometrySessions(dbB)).length, 1);
    assert.equal((await listStudentInbox(dbB)).length, 1);
    assert.equal((await listGuestBook(dbB)).length, 1);

    // Pembaruan entitas dengan waktu lebih baru harus meng-update tanpa menggandakan baris
    await dbA.execute(
      `UPDATE students SET parent_phone = '08123456789', updated_at = '2026-11-29 04:00:00' WHERE id = $1;`,
      [s1Id],
    );
    const delta2 = await buildSyncDelta(dbA, '', 'dev-a');
    const thirdMerge = await mergeSyncDelta(dbB, delta2);
    assert.equal(thirdMerge.inserted, 0);
    assert.equal(thirdMerge.updated, 1);
    assert.equal((await listStudents(dbB)).length, 2);

    // Uji batas tepat 1 jam (60 menit) untuk lencana "Baru" dengan format UTC SQLite tanpa suffix Z
    const fixedNow = Date.parse('2026-11-29T10:00:00Z');
    assert.equal(parseSyncTimestampMs('2026-11-29 09:55:00'), Date.parse('2026-11-29T09:55:00Z'));
    assert.equal(isSyncedRecently('', fixedNow), false);
    assert.equal(isSyncedRecently('2026-11-29 09:55:00', fixedNow), true);
    assert.equal(isSyncedRecently('2026-11-29 09:00:01', fixedNow), true);
    assert.equal(
      isSyncedRecently(new Date(fixedNow - SYNC_NEW_BADGE_MAX_AGE_MS).toISOString(), fixedNow),
      false,
    );
    assert.equal(isSyncedRecently('2026-11-29 08:59:59', fixedNow), false);
  } finally {
    if (typeof localStorage !== 'undefined') localStorage.clear();
  }
});

test('Phase 2: Tracker Progres RPL menghitung komponen POP BK, alokasi bidang, dan Lapelprog realisasi', async () => {
  const db = createBrowserLocalDb();
  try {
    await seedDatabase(db);
    const rpl1Id = await saveRplDocument(db, {
      academic_year: '2026/2027',
      semester: 'Ganjil',
      target_class: 'X-A',
      service_component: 'Layanan Dasar',
      komponen_pop: 'Layanan Dasar',
      service_domain: 'Pribadi',
      topic: 'Kepercayaan Diri',
      skkpd_aspect: 'Kematangan Emosi',
      purpose: 'Meningkatkan kepercayaan diri',
      method: 'Diskusi',
      media: 'Slide',
      steps: { durasi: '1x45', apersepsi: 'A', inti: 'B', penutup: 'C' },
      lkpd_text: 'LKPD',
      evaluation: { proses: '', hasil: '', status: 'Direncanakan', revisionNote: '' },
      status: 'draft',
    });
    await saveRplDocument(db, {
      academic_year: '2026/2027',
      semester: 'Ganjil',
      target_class: 'X-B',
      service_component: 'Perencanaan Individual',
      komponen_pop: 'Peminatan & Perencanaan Individual',
      service_domain: 'Karier',
      topic: 'Perencanaan Karier',
      skkpd_aspect: 'Wawasan Kesiapan Karier',
      purpose: 'Memetakan minat karier',
      method: 'Workshop',
      media: 'Kartu Minat',
      steps: { durasi: '1x45', apersepsi: 'A', inti: 'B', penutup: 'C' },
      lkpd_text: 'LKPD',
      evaluation: { proses: '', hasil: '', status: 'Terjadwal', revisionNote: '' },
      status: 'terjadwal',
      tanggal_rencana: '2026-10-14',
    });

    await updateRplTrackerStatus(db, {
      id: rpl1Id,
      status: 'terlaksana',
      tanggalRealisasi: '2026-10-18',
      catatanEvaluasi: 'Siswa antusias berdiskusi.',
    });

    const rpls = await listRplDocuments(db);
    const stats = computeRplTrackerStats(rpls, { academicYear: '2026/2027' });
    assert.equal(stats.total, 2);
    assert.equal(stats.terlaksana, 1);
    assert.equal(stats.terjadwal, 1);
    assert.equal(stats.completionPercent, 50);
    assert.equal(stats.byComponent.find((c) => c.key === 'Layanan Dasar')?.terlaksana, 1);
    assert.equal(
      stats.byComponent.find((c) => c.key === 'Peminatan & Perencanaan Individual')?.terjadwal,
      1,
    );
    const lapelprog = aggregateLapelprog({
      mode: 'Bulanan',
      monthKey: '2026-10',
      academicYear: '2026/2027',
      semester: 'Ganjil',
      rplDocuments: rpls,
      counselingRecords: [],
      homeVisits: [],
      behaviorLogs: [],
      guestBook: [],
    });
    assert.equal(lapelprog.rplCount, 1);
    assert.equal(lapelprog.categories[0].count, 1);
  } finally {
    if (typeof localStorage !== 'undefined') localStorage.clear();
  }
});

test('Phase 3: Kalender Internal menyatukan RPL, tindak lanjut konseling, agenda umum, dan ekspor .ics', async () => {
  const db = createBrowserLocalDb();
  try {
    await seedDatabase(db);
    const stId = await saveStudent(db, {
      nisn: '0099112233',
      nis: '101',
      full_name: 'Nadia Kartika',
      gender: 'P',
      class_name: 'X-A',
      grade_level: 'X',
      birth_place_date: '',
      address: '',
      parent_name: '',
      parent_phone: '',
      family_condition: '',
      is_kip: 0,
      risk_flag: 0,
      status: 'Aktif',
    });

    await saveRplDocument(db, {
      academic_year: '2026/2027',
      semester: 'Ganjil',
      target_class: 'X-A',
      service_component: 'Layanan Dasar',
      komponen_pop: 'Layanan Dasar',
      service_domain: 'Belajar',
      topic: 'Manajemen Waktu Ujian',
      skkpd_aspect: 'Kematangan Intelektual',
      purpose: 'Strategi belajar',
      method: 'Ceramah interaktif',
      media: 'Infografis',
      steps: { durasi: '1x45', apersepsi: 'A', inti: 'B', penutup: 'C' },
      lkpd_text: 'LKPD',
      evaluation: { proses: '', hasil: '', status: 'Terjadwal', revisionNote: '' },
      status: 'terjadwal',
      tanggal_rencana: '2026-10-12',
      waktu_mulai: '08:00',
      waktu_selesai: '08:45',
    });

    await saveCounselingRecord(db, {
      student_id: stId,
      session_date: '2026-10-10',
      session_number: 1,
      service_type: 'Individu',
      referral_source: 'Datang Sendiri',
      symptoms: 'Cemas menghadapi ujian',
      diagnosis: '',
      counseling_approach: 'SFBC',
      summary: 'Sesi awal',
      follow_up_plan: 'Evaluasi jadwal belajar',
      next_session_date: '2026-10-15',
    });

    await upsertCalendarEvent(db, {
      title: 'Rapat Pleno Kenaikan Kelas',
      category: 'umum',
      startAt: '2026-10-20T09:00',
      endAt: '2026-10-20T11:00',
      allDay: false,
      location: 'Aula Sekolah',
    });

    const items = await listUnifiedCalendarEvents(db);
    assert.ok(items.some((e) => e.category === 'rpl' && e.title.includes('Manajemen Waktu Ujian')));
    assert.ok(items.some((e) => e.category === 'layanan' && e.title.includes('Nadia Kartika')));
    assert.ok(items.some((e) => e.category === 'umum' && e.title.includes('Rapat Pleno')));

    const ics = await exportCalendarIcs(db, { startDate: '2026-10-01', endDate: '2026-10-31' });
    assert.ok(ics.includes('BEGIN:VCALENDAR'));
    assert.ok(ics.includes('VERSION:2.0'));
    assert.ok(ics.includes('SUMMARY:'));
    assert.ok(ics.includes('END:VCALENDAR'));
  } finally {
    if (typeof localStorage !== 'undefined') localStorage.clear();
  }
});

test('Phase 4: Analisis AKPD menghasilkan label dual metrik, alokasi POP BK persis sama target, & profil kelas', () => {
  const sampleStudents = [
    {
      id: 1,
      nisn: '1001',
      full_name: 'Aldi Pratama',
      gender: 'L' as const,
      class_name: 'X-A',
      grade_level: 'X',
      birth_place_date: '',
      address: '',
      parent_name: '',
      parent_phone: '',
      family_condition: '',
      is_kip: 0,
      risk_flag: 0,
      status: 'Aktif' as const,
    },
    {
      id: 2,
      nisn: '1002',
      full_name: 'Bima Sakti',
      gender: 'L' as const,
      class_name: 'X-A',
      grade_level: 'X',
      birth_place_date: '',
      address: '',
      parent_name: '',
      parent_phone: '',
      family_condition: '',
      is_kip: 0,
      risk_flag: 0,
      status: 'Aktif' as const,
    },
    {
      id: 3,
      nisn: '1003',
      full_name: 'Citra Dewi',
      gender: 'P' as const,
      class_name: 'X-B',
      grade_level: 'X',
      birth_place_date: '',
      address: '',
      parent_name: '',
      parent_phone: '',
      family_condition: '',
      is_kip: 0,
      risk_flag: 0,
      status: 'Aktif' as const,
    },
  ];

  const questions = AKPD_BANK_SOAL.slice(0, 8).map((q, idx) => ({
    id: q.id,
    package_key: 'SMA_10',
    level: 'SMA' as const,
    grade_level: 'X',
    domain: (['Pribadi', 'Sosial', 'Belajar', 'Karier'] as const)[idx % 4],
    item_number: q.itemNumber,
    statement: q.statement,
    skkpd_aspect: q.skkpdAspect,
    default_rpl_topic: q.defaultRplTopic,
    recommended_component: q.recommendedComponent,
    is_critical: idx === 0 ? 1 : 0,
  }));

  const responses = [
    {
      id: 1,
      academic_year: '2026/2027',
      student_id: 1,
      package_key: 'SMA_X',
      answers_json: JSON.stringify([questions[0].id, questions[1].id, questions[2].id, questions[4].id]),
      score_pribadi: 2,
      score_sosial: 1,
      score_belajar: 1,
      score_karier: 0,
      submitted_at: '2026-10-01 08:00:00',
    },
    {
      id: 2,
      academic_year: '2026/2027',
      student_id: 2,
      package_key: 'SMA_X',
      answers_json: JSON.stringify([questions[2].id, questions[3].id]),
      score_pribadi: 0,
      score_sosial: 0,
      score_belajar: 1,
      score_karier: 1,
      submitted_at: '2026-10-01 08:05:00',
    },
    {
      id: 3,
      academic_year: '2026/2027',
      student_id: 3,
      package_key: 'SMA_X',
      answers_json: JSON.stringify([questions[1].id]),
      score_pribadi: 0,
      score_sosial: 1,
      score_belajar: 0,
      score_karier: 0,
      submitted_at: '2026-10-01 08:10:00',
    },
  ];

  const dashboard = analyzeAkpdDashboard({
    questions,
    responses,
    students: sampleStudents,
    targetRplCount: 24,
  });

  assert.equal(dashboard.respondentCount, 3);
  assert.equal(dashboard.totalYesCount, 7);

  const allocSum = dashboard.domainBreakdown.reduce((s, d) => s + d.suggestedRpl, 0);
  assert.equal(allocSum, 24);

  const customAlloc = computePopBkRplAllocations(
    [
      { domain: 'Pribadi', totalChecked: 90 },
      { domain: 'Sosial', totalChecked: 60 },
      { domain: 'Belajar', totalChecked: 55 },
      { domain: 'Karier', totalChecked: 35 },
    ],
    18,
  );
  assert.equal(
    customAlloc.Pribadi + customAlloc.Sosial + customAlloc.Belajar + customAlloc.Karier,
    18,
  );

  assert.equal(formatAkpdAffectedLabel(27, 30, 90), '27 / 30 siswa (90%)');
  const popLabel = formatAkpdPopWeightLabel(90, 240, {
    relativeWeight: 37.5,
    suggestedRpl: 7,
    targetRplCount: 18,
  });
  assert.equal(popLabel, '90 / 240 pilihan (37,5%) • Saran alokasi: 7 dari 18 RPL');

  assert.equal(dashboard.classProfiles.length, 2);
  assert.equal(dashboard.classProfiles[0].className, 'X-A');
  assert.equal(dashboard.classProfiles[0].respondentCount, 2);
  assert.equal(dashboard.studentRankings[0].student.full_name, 'Aldi Pratama');
  assert.equal(dashboard.studentRankings[0].priorityLevel, 'Tinggi');

  // Pastikan error string dari Tauri invoke tetap tampil utuh pada layar kunci & boot
  assert.equal(
    formatInvokeError('Gagal membuat indeks skema database: no such column: status', 'fallback'),
    'Gagal membuat indeks skema database: no such column: status',
  );
  assert.equal(formatInvokeError(new Error('PIN salah'), 'fallback'), 'PIN salah');
  assert.equal(formatInvokeError('', 'PIN tidak sesuai'), 'PIN tidak sesuai');
});

test('dukungan jenjang MA memetakan paket AKPD SMA dan tersimpan di pengaturan', async () => {
  assert.equal(normalizeAkpdJenjang('MA'), 'SMA');
  assert.equal(normalizeAkpdJenjang('MTs'), 'SMP');
  assert.equal(inferAkpdPackageKey('MA', 'X-A'), 'SMA-X');
  assert.equal(inferAkpdPackageKey('MA', 'XI IPA 1'), 'SMA-XI');
  assert.equal(inferAkpdPackageKey('MA', 'XII-2'), 'SMA-XII');

  const db = createBrowserLocalDb();
  await seedDatabase(db);

  const current = await getSchoolSettings(db);
  await saveSchoolLetterhead(db, {
    departmentName: current.department_name,
    schoolName: current.school_name,
    npsn: current.npsn,
    educationLevel: 'MA',
    address: current.address,
    phoneEmail: current.phone_email,
    logoBase64: current.logo_base64,
    institutionHeaderLine1: current.institution_header_line1 ?? '',
    institutionHeaderLine2: current.institution_header_line2 ?? '',
    schoolPhone: current.school_phone ?? '',
    schoolEmail: current.school_email ?? '',
    schoolWebsite: current.school_website ?? '',
    logoLeftDataUrl: current.logo_left_data_url ?? '',
    logoRightDataUrl: current.logo_right_data_url ?? '',
    principalName: current.principal_name,
    principalNip: current.principal_nip,
    coordinatorName: current.coordinator_name,
    counselorName: current.counselor_name,
    counselorNip: current.counselor_nip,
    autoLockMinutes: current.auto_lock_minutes,
    confirmStudentDelete: current.confirm_student_delete,
    hideSidebarDonation: current.hide_sidebar_donation,
    activeAcademicYear: current.active_academic_year,
  });

  const updated = await getSchoolSettings(db);
  assert.equal(updated.education_level, 'MA');

  const maQuestions = await listAkpdQuestions(db, 'MA');
  assert.equal(maQuestions.length, 150);
  assert.ok(maQuestions.every((q) => q.level === 'SMA'));
});

test('RPL Deep Learning, auto-sync Jurnal BK anti-duplikat, Laporan Kegiatan Pelayanan, Evaluasi BK & ekspor', async () => {
  const { db } = createSqliteTestExecutor();
  await seedDatabase(db);

  await saveStudent(db, {
    nisn: '0081111001',
    full_name: 'Raka Putra',
    gender: 'L',
    class_name: 'XII-A',
    grade_level: 'XII',
    birth_place_date: 'Majalengka, 1 Mei 2009',
    address: 'Talaga',
    parent_name: 'Pak Raka',
    parent_phone: '081234',
    family_condition: 'Lengkap',
    is_kip: 0,
    risk_flag: 0,
    status: 'Aktif',
  });
  const siswa2Id = await saveStudent(db, {
    nisn: '0081111002',
    full_name: 'Sinta Dewi',
    gender: 'P',
    class_name: 'XII-A',
    grade_level: 'XII',
    birth_place_date: 'Majalengka, 2 Mei 2009',
    address: 'Talaga',
    parent_name: 'Ibu Sinta',
    parent_phone: '081235',
    family_condition: 'Lengkap',
    is_kip: 0,
    risk_flag: 0,
    status: 'Aktif',
  });

  const draft = generateRplDraft({
    topic: 'Self Leadership',
    domain: 'Pribadi',
    component: 'Layanan Dasar',
    skkpdGoal: '3. Kematangan Emosi',
    targetClass: 'XII-A',
    academicYear: '2026/2027',
    semester: 'Ganjil',
  });
  assert.ok(draft.dimensiProfilLulusan.includes('Kemandirian'));

  const rplId = await saveRplDocument(db, {
    academic_year: '2026/2027',
    semester: 'Ganjil',
    target_class: 'XII-A',
    service_component: 'Layanan Dasar',
    service_domain: 'Pribadi',
    topic: 'Self Leadership',
    skkpd_goal: '3. Kematangan Emosi',
    purpose: draft.purpose,
    method: draft.method,
    media: draft.media,
    steps: draft.steps,
    lkpd_text: draft.lkpdText,
    evaluation: draft.evaluation,
    satuan_pendidikan: 'SMK Negeri 1 Talaga',
    jenis_layanan: 'Bimbingan Klasikal',
    alokasi_waktu: '2 JP x @ 45 Menit',
    identifikasi_layanan: draft.identifikasiLayanan,
    dimensi_profil_lulusan: ['Penalaran Kritis', 'Kolaborasi', 'Kemandirian', 'Komunikasi'],
    tujuan_khusus: draft.tujuanKhusus,
    praktik_pedagogis: draft.praktikPedagogis,
    mitra_layanan: draft.mitraLayanan,
    lingkungan_ruang_fisik: draft.lingkunganRuangFisik,
    lingkungan_ruang_virtual: draft.lingkunganRuangVirtual,
    lingkungan_budaya_belajar: draft.lingkunganBudayaBelajar,
    pemanfaatan_digital: draft.pemanfaatanDigital,
    kegiatan_awal: draft.kegiatanAwal,
    inti_memahami: draft.intiMemahami,
    inti_mengaplikasi: draft.intiMengaplikasi,
    inti_merefleksi: draft.intiMerefleksi,
    kegiatan_penutup: draft.kegiatanPenutup,
  });

  const rpls = await listRplDocuments(db);
  assert.equal(rpls.length, 1);
  assert.equal(rpls[0].satuan_pendidikan, 'SMK Negeri 1 Talaga');

  const j1 = await markRplRealizedAndSyncJournal(db, {
    rplId,
    tanggalRealisasi: '2026-12-07',
  });
  const j2 = await markRplRealizedAndSyncJournal(db, {
    rplId,
    tanggalRealisasi: '2026-12-08',
    hasilTindakLanjut: 'Revisi catatan jurnal',
  });
  assert.equal(j1.id, j2.id);
  assert.equal(j2.jumlah_laki, 1);
  assert.equal(j2.jumlah_perempuan, 1);
  assert.equal(j2.jumlah_peserta, 2);

  const cId = await saveCounselingRecord(db, {
    student_id: siswa2Id,
    session_date: '2026-12-08',
    session_number: 1,
    service_type: 'Individu',
    referral_source: 'Datang Sendiri',
    symptoms: 'Kesulitan fokus belajar',
    diagnosis: 'Manajemen waktu belajar',
    counseling_approach: 'CBT',
    summary: 'Menyusun jadwal belajar harian',
    follow_up_plan: 'Pantau pekan depan',
    next_session_date: '',
  });
  await syncCounselingToJournal(db, cId);

  const journals = await listBkJournals(db);
  assert.equal(journals.length, 2);

  const report = await getServiceActivityReport(db, {
    mode: 'Bulanan',
    monthKey: '2026-12',
    academicYear: '2026/2027',
  });
  assert.equal(report.totalRealisasi, 2);
  assert.equal(report.totalSiswaLaki, 1);
  assert.equal(report.totalSiswaPerempuan, 2);
  assert.equal(report.totalSiswa, 3);

  const ev = await saveBkEvaluation(db, {
    rpl_id: rplId,
    judul_program: 'Evaluasi Self Leadership',
    periode: '2026-12',
    tanggal_evaluasi: '2026-12-08',
    bidang_layanan: 'Pribadi',
    komponen_layanan: 'Layanan Dasar',
    sasaran: 'XII-A',
    proses_sintaks_json: JSON.stringify({
      kegiatan_awal: true,
      inti_memahami: true,
      inti_mengaplikasi: true,
      inti_merefleksi: true,
      kegiatan_penutup: true,
    }),
    proses_kesesuaian_waktu: 4,
    proses_kesesuaian_media: 4,
    proses_antusiasme_siswa: 4,
    proses_catatan: 'Sintaks Deep Learning terlaksana penuh',
    hasil_understanding_pct: 90,
    hasil_comfortable_pct: 88,
    hasil_action_pct: 85,
    hasil_catatan: 'Siswa siap mempraktikkan self leadership',
    analisis_hasil: 'Ketuntasan melampaui target',
    rekomendasi_tindak_lanjut: 'Lanjutkan ke topik perencanaan karier',
  });
  assert.equal(ev.hasil_kategori, 'Sangat Baik');
  assert.equal((await listBkEvaluations(db)).length, 1);

  const settings = await getSchoolSettings(db);
  const rplPdf = buildRplPdfBytes(rpls[0], settings);
  const rplDocx = await buildRplDocxBytes(rpls[0], settings);
  const journalPdf = buildJournalPdfBytes(journals, 'Desember 2026', settings);
  const journalDocx = await buildJournalDocxBytes(journals, 'Desember 2026', settings);
  const svcPdf = buildServiceReportPdfBytes(report, { kendala: '-', solusi: '-' }, settings);
  const svcDocx = await buildServiceReportDocxBytes(report, { kendala: '-', solusi: '-' }, settings);
  const evalPdf = buildEvaluationPdfBytes([ev], 'Desember 2026', settings);
  const evalDocx = await buildEvaluationDocxBytes([ev], 'Desember 2026', settings);

  for (const bytes of [rplPdf, rplDocx, journalPdf, journalDocx, svcPdf, svcDocx, evalPdf, evalDocx]) {
    assert.ok(bytes.length > 100);
  }
});

test('smart dapodik import, academic year, promotion wizard, and alumni isolation work end-to-end', async () => {
  const { db } = createSqliteTestExecutor();
  await seedDatabase(db);
  await updateActiveAcademicYear(db, '2025/2026');
  const settings = await getSchoolSettings(db);
  assert.equal(settings.active_academic_year, '2025/2026');

  // Test suggestNextGradeAndClass
  assert.deepEqual(suggestNextGradeAndClass('X-A', 'X'), {
    nextClass: 'XI-A',
    nextGrade: 'XI',
    isTerminalGrade: false,
  });
  assert.deepEqual(suggestNextGradeAndClass('7A', '7'), {
    nextClass: '8A',
    nextGrade: '8',
    isTerminalGrade: false,
  });
  assert.equal(suggestNextGradeAndClass('XII-A', 'XII').isTerminalGrade, true);

  // Seed one existing student matched later by NISN
  const nadiaId = await saveStudent(db, {
    nisn: '0089001122',
    nis: '2401',
    full_name: 'Nadia Lama',
    gender: 'P',
    class_name: 'X-A',
    grade_level: 'X',
    cohort_year: '2026',
    birth_place_date: '',
    address: '',
    parent_name: '',
    parent_phone: '0811111111',
    family_condition: '',
    is_kip: 0,
    risk_flag: 1,
    status: 'active',
    graduation_year: null,
  });

  // Excel with 4 kop rows before real Dapodik headers on row 5
  const dapodikBytes = await buildTestXlsx([
    ['DAFTAR PESERTA DIDIK'],
    ['SMA NEGERI 1 NUSANTARA'],
    ['TAHUN PELAJARAN 2025/2026'],
    [''],
    ['No', 'Nama Lengkap', 'NISN', 'NIPD', 'JK', 'Tempat Lahir', 'Tanggal Lahir', 'Rombel Saat Ini', 'Nama Ayah', 'Telepon'],
    [1, 'Nadia Dapodik', '0089001122', '2401', 'P', 'Sleman', '2009-04-12', 'XI-A', 'Pak Budi', ''],
    [2, 'Raka Siswa Baru', '0089009999', '2402', 'L', 'Yogyakarta', '2009-08-19', 'XII-A', 'Ibu Siti', '0812999888'],
    [3, 'Siswa Tanpa Kelas', '0089007777', '2403', 'L', 'Bantul', '2009-01-01', '', 'Pak Agus', ''],
  ]);

  const parsed = await parseDapodikStudentsWithPreview(dapodikBytes);
  assert.equal(parsed.headerRowNumber, 5);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.skippedRows.length, 1);
  assert.equal(parsed.skippedRows[0].rowNumber, 8);

  const preview = buildDapodikImportPreview(await listStudents(db), parsed.rows);
  assert.equal(preview.newRows.length, 1);
  assert.equal(preview.updateMatches.length, 1);

  const upsertRes = await upsertStudentsDapodik(db, parsed.rows);
  assert.equal(upsertRes.insertedCount, 1);
  assert.equal(upsertRes.updatedCount, 1);

  const afterImport = await listStudents(db);
  assert.equal(afterImport.length, 2);
  const nadiaUpdated = afterImport.find((s) => s.id === nadiaId)!;
  assert.equal(nadiaUpdated.class_name, 'XI-A');
  assert.equal(nadiaUpdated.parent_phone, '0811111111');
  const raka = afterImport.find((s) => s.nisn === '0089009999')!;

  // Add counseling record to Raka before graduation
  await saveCounselingRecord(db, {
    student_id: raka.id,
    session_date: '2026-04-02',
    session_number: 1,
    service_type: 'Individu',
    referral_source: 'Mandiri',
    symptoms: '',
    diagnosis: '',
    counseling_approach: 'SFBC',
    summary: 'Perencanaan studi lanjut',
    follow_up_plan: 'Pantau pendaftaran kuliah',
    next_session_date: '',
  });

  // Promote Nadia XI-A -> XII-A, graduate Raka XII-A -> Alumni 2026
  const promo = await promoteAndGraduateStudents(db, {
    newAcademicYear: '2026/2027',
    plans: [
      {
        sourceClass: 'XI-A',
        action: 'promote',
        targetClass: 'XII-A',
        targetGradeLevel: 'XII',
        excludedStudentIds: [],
      },
      {
        sourceClass: 'XII-A',
        action: 'graduate',
        graduationYear: '2026',
        excludedStudentIds: [],
      },
    ],
  });
  assert.equal(promo.promotedCount, 1);
  assert.equal(promo.graduatedCount, 1);
  assert.equal((await getSchoolSettings(db)).active_academic_year, '2026/2027');

  const finalStudents = await listStudents(db);
  const activeOnly = finalStudents.filter((s) => isStudentActive(s));
  assert.equal(activeOnly.length, 1);
  assert.equal(activeOnly[0].id, nadiaId);

  const rakaAlumni = finalStudents.find((s) => s.id === raka.id)!;
  assert.equal(rakaAlumni.status, 'alumni');
  assert.equal(rakaAlumni.graduation_year, '2026');

  // Alumni excluded from Early Warning even if risk_flag or counseling exists
  const ews = computeEarlyWarnings({
    students: finalStudents,
    akpdResponses: [],
    akpdQuestions: [],
    sociometrySessions: [],
  });
  assert.equal(ews.every((w) => w.student.id !== raka.id), true);

  // Alumni counseling history remains completely accessible on 360 profile
  const raka360 = await getStudent360Detail(db, raka.id);
  assert.equal(raka360.counselingRecords.length, 1);
  assert.equal(raka360.counselingRecords[0].summary, 'Perencanaan studi lanjut');
});

test('Tahap 2 POP BK: 4 dokumen kasus, penomoran otomatis, sinkronisasi jurnal anti-duplikat & ekspor PDF/DOCX', async () => {
  const db = createBrowserLocalDb(`pop_bk_docs_${Date.now()}`);
  await seedDatabase(db);
  const settings = await getSchoolSettings(db);

  const studentId = await saveStudent(db, {
    nisn: '0098877665',
    nis: '25001',
    full_name: 'Citra Kirana',
    gender: 'P',
    class_name: 'XI-IPA-1',
    grade_level: 'XI',
    cohort_year: '2025',
    birth_place_date: 'Bandung, 2009-03-15',
    address: 'Jl. Kenanga No. 8',
    parent_name: 'Ibu Dewi',
    parent_phone: '08123456789',
    family_condition: 'Baik',
    is_kip: 0,
    risk_flag: 0,
    status: 'active',
  });

  // 1. Home Visit + auto-sync jurnal
  const hv = await saveBkCaseDocument(db, {
    doc_type: 'home_visit',
    student_id: studentId,
    event_date: '2026-12-07',
    event_time: '09.00 WIB',
    location: 'Jl. Kenanga No. 8',
    payload_json: JSON.stringify({
      studentName: 'Citra Kirana',
      studentNisn: '0098877665',
      studentClass: 'XI-IPA-1',
      studentAddress: 'Jl. Kenanga No. 8',
      parentName: 'Ibu Dewi',
      counselorName: 'Ibu Ratna',
      coCounselorName: 'Wali Kelas XI-IPA-1',
      familyMet: 'Ibu Dewi',
      familyRelation: 'Ibu Kandung',
      purpose: 'Koordinasi kedisiplinan masuk pagi',
      familyEnvironmentFindings: 'Lingkungan rumah kondusif',
      agreementPlan: 'Orang tua mendampingi jadwal bangun pagi',
    }),
    sync_to_journal: true,
  });
  assert.equal(hv.document.document_number, '001/BK-HV/XII/2026');
  assert.equal(hv.journalEntry?.source_type, 'home_visit');
  assert.equal(hv.journalEntry?.jumlah_perempuan, 1);

  // Update dokumen yang sama tidak menduplikasi entri Jurnal BK
  await saveBkCaseDocument(db, {
    id: hv.document.id,
    doc_type: 'home_visit',
    document_number: hv.document.document_number,
    student_id: studentId,
    event_date: '2026-12-08',
    event_time: '09.30 WIB',
    location: 'Jl. Kenanga No. 8',
    payload_json: hv.document.payload_json,
    sync_to_journal: true,
  });
  const journals = (await listBkJournals(db)).filter(
    (j) => j.source_type === 'home_visit' && j.source_id === hv.document.id,
  );
  assert.equal(journals.length, 1);
  assert.equal(journals[0].tanggal, '2026-12-08');

  // Penomoran otomatis berikutnya tidak bentrok
  const nextHvNum = await nextBkCaseDocumentNumber(db, 'home_visit', '2026-12-09');
  assert.equal(nextHvNum, '002/BK-HV/XII/2026');

  // 2. Konferensi Kasus, 3. Informed Consent, 4. Referral
  const cc = await saveBkCaseDocument(db, {
    doc_type: 'case_conference',
    student_id: studentId,
    event_date: '2026-12-07',
    event_time: '13.00 WIB',
    location: 'Ruang BK',
    payload_json: JSON.stringify({
      studentName: 'Citra Kirana',
      studentClass: 'XI-IPA-1',
      chairperson: 'Ibu Ratna',
      notetaker: 'Pak Budi',
      participants: [{ name: 'Wali Kelas', role: 'Wali Kelas XI-IPA-1' }],
      problemDescription: 'Penurunan fokus belajar',
      participantInputs: 'Perlu pendampingan belajar',
      jointDecision: 'Jadwal mentoring mingguan',
    }),
    sync_to_journal: true,
  });
  assert.equal(cc.document.document_number, '001/BK-KK/XII/2026');

  const ic = await saveBkCaseDocument(db, {
    doc_type: 'informed_consent',
    student_id: studentId,
    event_date: '2026-12-07',
    event_time: '08.00 WIB',
    location: 'Ruang BK',
    payload_json: JSON.stringify({
      studentName: 'Citra Kirana',
      parentName: 'Ibu Dewi',
      consentStatus: 'Setuju',
    }),
    sync_to_journal: false,
  });
  assert.equal(ic.document.document_number, '001/BK-IC/XII/2026');

  const rf = await saveBkCaseDocument(db, {
    doc_type: 'referral',
    student_id: studentId,
    event_date: '2026-12-07',
    event_time: '11.00 WIB',
    location: 'RSUD',
    payload_json: JSON.stringify({
      studentName: 'Citra Kirana',
      targetAgency: 'Psikolog Klinis',
      referralNeedDescription: 'Asesmen lanjutan',
      parentConsentConfirmed: true,
    }),
    sync_to_journal: false,
  });
  assert.equal(rf.document.document_number, '001/BK-ATK/XII/2026');

  // Ekspor PDF & DOCX untuk semua dokumen berhasil menghasilkan byte valid
  for (const docItem of [hv.document, cc.document, ic.document, rf.document]) {
    const pdfBytes = buildCaseDocumentPdfBytes(docItem, settings);
    assert.ok(pdfBytes.length > 500);
    const docxBytes = await buildCaseDocumentDocxBytes(docItem, settings);
    assert.ok(docxBytes.length > 1000);
  }

  await deleteBkCaseDocument(db, rf.document.id);
  const remaining = await listBkCaseDocuments(db, undefined, studentId);
  assert.equal(remaining.length, 3);
});

test('Multi-counselor, rombel asuh & dasbor kepala sekolah menjaga konsistensi dan kerahasiaan', async () => {
  const db = createBrowserLocalDb('test-multi-counselor');
  await seedDatabase(db);

  const counselors = await listBkCounselors(db, true);
  assert.equal(counselors.length, 1);
  assert.equal(counselors[0].role, 'koordinator');

  const guru2 = await saveBkCounselor(db, {
    name: 'Pak Dimas, S.Pd',
    nip: '199103032018011001',
    role: 'guru_bk',
    phone: '0812999888',
  });
  await saveStudent(db, {
    nisn: '0098887771',
    full_name: 'Siswa Rahasia Uji',
    gender: 'L',
    class_name: 'X-A',
    grade_level: 'X',
    birth_place_date: '',
    address: '',
    parent_name: '',
    parent_phone: '',
    family_condition: '',
    is_kip: 0,
    risk_flag: 1,
    status: 'active',
  });

  await assignClassCounselor(db, {
    academicYear: '2025/2026',
    className: 'X-A',
    counselorId: counselors[0].id,
  });
  await assignClassCounselor(db, {
    academicYear: '2025/2026',
    className: 'X-A',
    counselorId: guru2.id,
  });

  const assignments = await listBkClassAssignments(db, '2025/2026');
  assert.equal(assignments.length, 1);
  assert.equal(assignments[0].counselorId, guru2.id);

  const matrix = await getClassAssignmentMatrix(db, '2025/2026');
  assert.equal(matrix.find((m) => m.className === 'X-A')?.counselorId, guru2.id);

  const students = await listStudents(db);
  await saveCounselingRecord(db, {
    student_id: students[0].id,
    session_date: '2025-09-10',
    session_number: 1,
    service_type: 'Individu',
    referral_source: 'Datang Sendiri',
    symptoms: 'KELUHAN_RAHASIA_999',
    diagnosis: 'DIAGNOSIS_RAHASIA_999',
    counseling_approach: 'SFBC',
    summary: 'RINGKASAN_RAHASIA_999',
    follow_up_plan: 'TINDAK_LANJUT_RAHASIA_999',
    next_session_date: '',
    counselor_id: guru2.id,
  });

  const summary = await getPrincipalDashboardSummary(db, {
    academicYear: '2025/2026',
    semester: 'ALL',
  });
  assert.equal(summary.keyMetrics.activeCounselorsCount, 2);
  assert.equal(summary.keyMetrics.totalActiveStudents, 1);
  assert.equal(summary.keyMetrics.earlyWarningStudentsCount, 1);
  const raw = JSON.stringify(summary);
  assert.ok(!raw.includes('KELUHAN_RAHASIA_999'));
  assert.ok(!raw.includes('RINGKASAN_RAHASIA_999'));
  assert.ok(!raw.includes('Siswa Rahasia Uji'));

  await setBkCounselorActive(db, guru2.id, false);
  const activeOnly = await listBkCounselors(db, false);
  assert.equal(activeOnly.length, 1);
});

test('Tahap 4 Komersialisasi: Terbilang, Kop Surat, Sosiometri v2, Tracer Study, & SPJ BOS', async () => {
  assert.equal(toTerbilangRupiah(0), 'Nol Rupiah');
  assert.equal(toTerbilangRupiah(1500000), 'Satu Juta Lima Ratus Ribu Rupiah');
  assert.equal(toTerbilangRupiah(1_000_000_000_000), 'Satu Triliun Rupiah');
  assert.equal(
    toTerbilangRupiah(2_345_000_000_000),
    'Dua Triliun Tiga Ratus Empat Puluh Lima Miliar Rupiah',
  );
  assert.equal(
    toTerbilangRupiah(1_500_000_000_000_000),
    toTerbilangRupiah(999_999_999_999_999),
  );

  const db = createBrowserLocalDb('test_tahap4_stage4_v1');
  await seedDatabase(db);

  const validPng =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  await assert.rejects(
    () =>
      saveSchoolLetterhead(db, {
        departmentName: 'DISDIK',
        schoolName: 'SMA Uji',
        npsn: '123',
        educationLevel: 'SMA',
        address: 'Jl Uji',
        phoneEmail: '',
        logoBase64: '',
        institutionHeaderLine1: 'PEMPROV',
        institutionHeaderLine2: 'DISDIK',
        schoolPhone: '',
        schoolEmail: '',
        schoolWebsite: '',
        logoLeftDataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
        logoRightDataUrl: '',
        principalName: '',
        principalNip: '',
        coordinatorName: '',
        counselorName: '',
        counselorNip: '',
      }),
    /PNG, JPEG, atau WebP/,
  );

  await saveSchoolLetterhead(db, {
    departmentName: 'DISDIK',
    schoolName: 'SMA Negeri 1 Nusantara',
    npsn: '20532100',
    educationLevel: 'SMA',
    address: 'Jl. Pendidikan No. 45',
    phoneEmail: '',
    logoBase64: '',
    institutionHeaderLine1: 'PEMPROV JATIM',
    institutionHeaderLine2: 'DINAS PENDIDIKAN',
    schoolPhone: '031-555',
    schoolEmail: 'bk@sman1.sch.id',
    schoolWebsite: 'https://sman1.sch.id',
    logoLeftDataUrl: validPng,
    logoRightDataUrl: validPng,
    principalName: 'Drs. Kepala',
    principalNip: '1968',
    coordinatorName: 'Dra. Koord',
    counselorName: 'Ani S.Pd',
    counselorNip: '1990',
  });
  const cfg = await getSchoolSettings(db);
  assert.equal(cfg.institution_header_line1, 'PEMPROV JATIM');

  const s1 = await saveStudent(db, {
    nisn: '4001',
    full_name: 'Siswa Star',
    gender: 'P',
    class_name: 'X-A',
    grade_level: '10',
    birth_place_date: '',
    address: '',
    parent_name: '',
    parent_phone: '',
    family_condition: '',
    is_kip: 0,
    risk_flag: 0,
    status: 'active',
  });
  const s2 = await saveStudent(db, {
    nisn: '4002',
    full_name: 'Siswa Partner',
    gender: 'L',
    class_name: 'X-A',
    grade_level: '10',
    birth_place_date: '',
    address: '',
    parent_name: '',
    parent_phone: '',
    family_condition: '',
    is_kip: 0,
    risk_flag: 0,
    status: 'active',
  });
  const s3 = await saveStudent(db, {
    nisn: '4003',
    full_name: 'Siswa Isolate',
    gender: 'L',
    class_name: 'X-A',
    grade_level: '10',
    birth_place_date: '',
    address: '',
    parent_name: '',
    parent_phone: '',
    family_condition: '',
    is_kip: 0,
    risk_flag: 0,
    status: 'active',
  });

  const socId = await createSociometrySessionV2(db, {
    academicYear: '2026/2027',
    className: 'X-A',
    title: 'Sosiometri Belajar',
    criterion: 'Teman Belajar',
    maxChoices: 2,
  });
  await saveSociometryChoicesV2(db, {
    sessionId: socId,
    entries: [
      { chooserStudentId: s1, positiveChosenIds: [s2] },
      { chooserStudentId: s2, positiveChosenIds: [s1] },
    ],
  });
  const analysis = await getSociometryAnalysis(db, socId);
  assert.equal(analysis.mutualPairs.length, 1);
  assert.equal(analysis.isolates.length, 1);
  assert.equal(analysis.isolates[0].studentId, s3);

  const al1 = await saveStudent(db, {
    nisn: '5001',
    full_name: 'Alumni Kuliah',
    gender: 'P',
    class_name: 'XII-A',
    grade_level: '12',
    cohort_year: '2023',
    graduation_year: '2026',
    birth_place_date: '',
    address: '',
    parent_name: '',
    parent_phone: '',
    family_condition: '',
    is_kip: 0,
    risk_flag: 0,
    status: 'alumni',
  });
  await saveAlumniTracer(db, {
    studentId: String(al1),
    status: 'kuliah',
    institutionName: 'UGM',
    majorOrRole: 'Psikologi',
    city: 'Yogyakarta',
    relevance: 'sesuai',
    notes: '',
  });
  const tracerRows = await listAlumniTracer(db, '2026');
  assert.equal(tracerRows.length, 1);
  assert.equal(tracerRows[0].status, 'kuliah');
  const tracerSum = await getAlumniTracerSummary(db, '2026');
  assert.equal(tracerSum.kuliahCount, 1);
  assert.equal(tracerSum.kuliahPct, 100);

  const spj = await saveSpjDocument(db, {
    docType: 'kuitansi',
    docNumber: '',
    docDate: '2026-10-12',
    schoolName: 'SMA Negeri 1 Nusantara',
    treasurerName: 'Bendahara',
    treasurerNip: '1980',
    principalName: 'Kepala',
    principalNip: '1970',
    packageDescription: 'Lisensi Tahunan SI Guru BK',
    amountIdr: 1500000,
    vendorName: 'CV Mitra',
    notes: 'RKAS',
  });
  assert.equal(spj.amountWords, 'Satu Juta Lima Ratus Ribu Rupiah');
  assert.equal((await listSpjDocuments(db)).length, 1);
  await deleteSpjDocument(db, spj.id);
  assert.equal((await listSpjDocuments(db)).length, 0);
});

test('Tahap C.2 Absensi Harian, Normalisasi Poin Prestasi/Pelanggaran, Early Warning & Payload Kartu QR', async () => {
  // 1. Validasi normalisasi poin dan format payload Kartu QR
  assert.deepEqual(normalizeBehaviorPointValue('prestasi', -20), {
    category: 'prestasi',
    points: 20,
  });
  assert.deepEqual(normalizeBehaviorPointValue('pelanggaran', 15), {
    category: 'pelanggaran',
    points: -15,
  });
  assert.throws(() => normalizeBehaviorPointValue('prestasi', 0), /nol/);
  assert.equal(
    formatStudentQrPayload('11111111-2222-4333-8444-555555555555'),
    'SBKQR:v1:11111111-2222-4333-8444-555555555555',
  );
  assert.throws(() => formatStudentQrPayload('   '), /UUID/);

  const { db, raw } = createSqliteTestExecutor();
  try {
    await db.execute(
      "INSERT OR IGNORE INTO school_settings (id, school_name, active_academic_year) VALUES (1, 'SMA Demo', '2026/2027');",
    );
    const activeId = await saveStudent(db, {
      nisn: '7001',
      full_name: 'Nadia Aktif',
      gender: 'P',
      class_name: 'XI-A',
      grade_level: '11',
      birth_place_date: '',
      address: '',
      parent_name: '',
      parent_phone: '',
      family_condition: '',
      is_kip: 0,
      risk_flag: 0,
      status: 'active',
    });
    const alumniId = await saveStudent(db, {
      nisn: '7002',
      full_name: 'Rama Alumni',
      gender: 'L',
      class_name: 'XII-A',
      grade_level: '12',
      birth_place_date: '',
      address: '',
      parent_name: '',
      parent_phone: '',
      family_condition: '',
      is_kip: 0,
      risk_flag: 0,
      status: 'alumni',
    });

    // 2. Tolak absensi untuk alumni
    await assert.rejects(
      () =>
        recordAttendance(db, [
          {
            studentId: alumniId,
            academicYear: '2026/2027',
            logDate: '2026-11-05',
            status: 'hadir',
          },
        ]),
      /alumni/,
    );

    // 3. Upsert atomik pada tanggal yang sama & deteksi Early Warning (>= 3x terlambat/alpa dalam 30 hari)
    const saved1 = await recordAttendance(db, [
      {
        studentId: activeId,
        academicYear: '2026/2027',
        logDate: '2026-11-01',
        checkInTime: '07:20:00',
        status: 'terlambat',
      },
    ]);
    const saved1Update = await recordAttendance(db, [
      {
        studentId: activeId,
        academicYear: '2026/2027',
        logDate: '2026-11-01',
        checkInTime: '07:22:00',
        status: 'terlambat',
        notes: 'Koreksi jam',
      },
    ]);
    assert.equal(saved1Update[0].id, saved1[0].id);

    await recordAttendance(db, [
      { studentId: activeId, academicYear: '2026/2027', logDate: '2026-11-02', status: 'alpa' },
      { studentId: activeId, academicYear: '2026/2027', logDate: '2026-11-03', status: 'terlambat' },
    ]);
    const attRows = await listAttendance(db, { academicYear: '2026/2027', className: 'XI-A' });
    assert.equal(attRows.length, 3);

    // 4. Tambah poin prestasi & pelanggaran, cek normalisasi & soft-delete
    const ach = await addBehaviorPoint(db, {
      studentId: activeId,
      academicYear: '2026/2027',
      category: 'prestasi',
      title: 'Juara Lomba',
      points: -25,
      shareWithParent: true,
    });
    assert.equal(ach.points, 25);

    const vio = await addBehaviorPoint(db, {
      studentId: activeId,
      academicYear: '2026/2027',
      category: 'pelanggaran',
      title: 'Terlambat > 15 menit',
      points: 30,
      shareWithParent: true,
    });
    assert.equal(vio.points, -30);

    const summary = await getAttendancePointsSummary(db, {
      academicYear: '2026/2027',
      referenceDate: '2026-11-10',
    });
    assert.equal(summary.earlyWarningCount, 1);
    assert.equal(summary.earlyWarningStudents[0].recent30dLateOrAlpa, 3);
    assert.equal(summary.earlyWarningStudents[0].violationPoints, -30);

    // 5. Kartu QR hanya untuk siswa aktif dengan format SBKQR:v1:<studentUuid>
    const cards = await listStudentQrCards(db, { academicYear: '2026/2027' });
    assert.equal(cards.length, 1);
    assert.equal(cards[0].studentId, activeId);
    assert.equal(cards[0].qrPayload, `SBKQR:v1:${cards[0].studentUuid}`);

    // 6. Soft-delete absensi dan poin
    await deleteAttendance(db, saved1[0].id);
    await deleteBehaviorPoint(db, vio.id);
    assert.equal((await listAttendance(db, { academicYear: '2026/2027' })).length, 2);
    assert.equal((await listBehaviorPoints(db, { academicYear: '2026/2027' })).length, 1);
  } finally {
    raw.close();
  }
});

test('Pro Sync Fase 2.2: pemformatan status lisensi/grace period & fallback non-Tauri', async () => {
  const freeSummary = formatProSyncLicenseSummary(EMPTY_PRO_SYNC_STATUS);
  assert.equal(freeSummary.tone, 'neutral');
  assert.match(freeSummary.badgeLabel, /Mode Gratis/);

  const activeSummary = formatProSyncLicenseSummary({
    ...EMPTY_PRO_SYNC_STATUS,
    connected: true,
    licenseStatus: 'active',
    daysRemaining: 120,
    expiresAt: '2027-04-10T00:00:00Z',
  });
  assert.equal(activeSummary.tone, 'success');
  assert.match(activeSummary.headline, /120 hari lagi/);
  assert.match(activeSummary.detail, /2027-04-10/);

  const graceSummary = formatProSyncLicenseSummary({
    ...EMPTY_PRO_SYNC_STATUS,
    connected: true,
    licenseStatus: 'grace',
    gracePeriod: true,
    graceDaysRemaining: 9,
  });
  assert.equal(graceSummary.tone, 'warning');
  assert.match(graceSummary.badgeLabel, /Masa Tenggang 14 Hari/);
  assert.match(graceSummary.headline, /9 hari tersisa/);

  const expiredSummary = formatProSyncLicenseSummary({
    ...EMPTY_PRO_SYNC_STATUS,
    licenseStatus: 'expired',
  });
  assert.equal(expiredSummary.tone, 'danger');
  assert.match(expiredSummary.detail, /100% utuh/);

  const suspendedSummary = formatProSyncLicenseSummary({
    ...EMPTY_PRO_SYNC_STATUS,
    licenseStatus: 'suspended',
  });
  assert.equal(suspendedSummary.tone, 'danger');
  assert.match(suspendedSummary.badgeLabel, /Ditangguhkan/);

  // Fallback non-Tauri (browser / Node test environment)
  const localStatus = await proSyncGetStatus(true);
  assert.equal(localStatus.licenseStatus, 'free');
  assert.equal(localStatus.connected, false);
  assert.equal(localStatus.apiBaseUrl, 'https://sigurubk-api.bimantara-isf.workers.dev');

  const disconnected = await proSyncDisconnect();
  assert.equal(disconnected.licenseStatus, 'free');

  const devices = await proSyncListCloudDevices();
  assert.deepEqual(devices, []);

  await assert.rejects(
    () =>
      proSyncActivateLicense({
        npsn: '20101234',
        licenseKey: 'SBK-2026-ABCD-EFGH',
        deviceName: 'Laptop Koordinator BK',
      }),
    /Tauri/,
  );
  await assert.rejects(
    () => proSyncCreatePairingTicket({ role: 'piket' }),
    /Tauri/,
  );
  await assert.rejects(() => proSyncRevokeCloudDevice('dev-1'), /Tauri/);
  await assert.rejects(() => proSyncSyncNow(), /Tauri/);

  // Auto-sync eligibility, exponential backoff, mutex guard, and parent portal non-Tauri fallback
  assert.equal(isProAutoSyncEligible(EMPTY_PRO_SYNC_STATUS), false);
  assert.equal(
    isProAutoSyncEligible({
      ...EMPTY_PRO_SYNC_STATUS,
      connected: true,
      hasE2eeKey: true,
      licenseStatus: 'active',
    }),
    true,
  );
  assert.equal(
    isProAutoSyncEligible({
      ...EMPTY_PRO_SYNC_STATUS,
      connected: true,
      hasE2eeKey: true,
      licenseStatus: 'expired',
    }),
    false,
  );
  assert.equal(calcProSyncBackoffMs(0), 0);
  assert.equal(calcProSyncBackoffMs(1), 30_000);
  assert.equal(calcProSyncBackoffMs(2), 60_000);
  assert.equal(calcProSyncBackoffMs(10), 15 * 60_000);

  let releaseSync!: () => void;
  let calls = 0;
  const firstRun = runProSyncGuarded({
    syncFn: () => {
      calls += 1;
      return new Promise((resolve) => {
        releaseSync = () =>
          resolve({
            pushedSchoolProfile: 0,
            pushedCounselors: 0,
            pushedStudents: 1,
            pushedAttendance: 0,
            pushedBehaviorPoints: 0,
            pushedE2eeBkDeltas: 0,
            pushedParentPortalViews: 0,
            pulledAttendanceApplied: 0,
            pulledAttendanceSkipped: 0,
            pulledBehaviorApplied: 0,
            pulledBehaviorSkipped: 0,
            pulledE2eeApplied: 0,
            pulledE2eeSkipped: 0,
            gracePeriod: false,
            syncedAt: '2026-12-12T00:00:00.000Z',
          });
      });
    },
  });
  const secondRun = await runProSyncGuarded({ joinIfRunning: false });
  assert.equal(secondRun.skipped, true);
  assert.equal(calls, 1);
  releaseSync();
  const firstOutcome = await firstRun;
  assert.equal(firstOutcome.skipped, false);

  assert.deepEqual(await listParentPortalCards(), []);
  await assert.rejects(() => generateParentPortalAccessBatch(), /Tauri/);
  await assert.rejects(() => resetParentPortalAccess(1), /Tauri/);
  await assert.rejects(() => setParentPortalActive(1, true), /Tauri/);
});

test('Template Excel 13 field, Parser Dapodik fleksibel, & Rollback Kenaikan Kelas / Pemulihan Alumni', async () => {
  const tplBytes = await buildStudentTemplateXlsxBytes();
  const wb = await readTestWorkbook(tplBytes);
  const sheet = wb.worksheets[0];
  const headerVals: string[] = [];
  sheet.getRow(1).eachCell((cell) => headerVals.push(String(cell.value ?? '').trim()));
  assert.deepEqual(headerVals, [
    'Nama',
    'NISN',
    'Jenis Kelamin',
    'Kelas',
    'Tempat Lahir',
    'Tanggal Lahir',
    'Alamat Tinggal',
    'Nama Ayah/Wali',
    'Nama Ibu',
    'No WA Ayah/Wali',
    'No WA Ibu',
    'Status Orang Tua (Lengkap/Pisah/Meninggal)',
    'Mendapatkan KIP (Ya/Tidak)',
    'Tinggal Bersama (Orang Tua/Wali/Kost)',
  ]);

  const parsedTpl = await parseStudentsSpreadsheet(tplBytes);
  assert.equal(parsedTpl.length, 1);
  assert.equal(parsedTpl[0].birth_place, 'Sleman');
  assert.equal(parsedTpl[0].birth_date, '2010-05-14');
  assert.equal(parsedTpl[0].father_or_guardian_name, 'Budi Santoso');
  assert.equal(parsedTpl[0].mother_name, 'Siti Aminah');
  assert.equal(parsedTpl[0].father_or_guardian_wa, '081234567890');
  assert.equal(parsedTpl[0].mother_wa, '081345678901');
  assert.equal(parsedTpl[0].parent_status, 'Lengkap');
  assert.equal(parsedTpl[0].is_kip, 0);
  assert.equal(parsedTpl[0].living_with, 'Orang Tua');

  // Format gabungan "Tempat, Tanggal Lahir = Surabaya, 12-05-2010" + normalisasi KIP/Status/Tinggal Bersama
  const mixedBytes = await buildTestXlsx([
    [
      'Nama', 'NISN', 'Jenis Kelamin', 'Kelas', 'Tempat, Tanggal Lahir',
      'Alamat Tinggal', 'Nama Ayah/Wali', 'Nama Ibu', 'No WA Ayah/Wali', 'No WA Ibu',
      'Status Orang Tua', 'Mendapatkan KIP', 'Tinggal Bersama',
    ],
    [
      'Dewi Lestari', '0088123456', 'Perempuan', 'XI-B', 'Surabaya, 12-05-2010',
      'Jl. Diponegoro 9', 'Pak Hendro', 'Bu Rini', '0812-3456-789', '0813 4567 890',
      'pisah', 'ya', 'kost',
    ],
  ]);
  const parsedMixed = await parseStudentsSpreadsheet(mixedBytes);
  assert.equal(parsedMixed.length, 1);
  assert.equal(parsedMixed[0].birth_place, 'Surabaya');
  assert.equal(parsedMixed[0].birth_date, '2010-05-12');
  assert.equal(parsedMixed[0].birth_place_date, 'Surabaya, 2010-05-12');
  assert.equal(parsedMixed[0].father_or_guardian_wa, '08123456789');
  assert.equal(parsedMixed[0].mother_wa, '08134567890');
  assert.equal(parsedMixed[0].parent_status, 'Pisah');
  assert.equal(parsedMixed[0].is_kip, 1);
  assert.equal(parsedMixed[0].living_with, 'Kost');

  const { db, raw } = createSqliteTestExecutor();
  try {
    await seedDatabase(db);
    await updateActiveAcademicYear(db, '2025/2026');
    const id1 = await saveStudent(db, parsedMixed[0]);
    const id2 = await saveStudent(db, {
      ...parsedTpl[0],
      nisn: '0088999111',
      full_name: 'Bagas Lulus',
      class_name: 'XII-A',
      grade_level: 'XII',
      cohort_year: '2023',
    });

    const promo = await promoteAndGraduateStudents(db, {
      newAcademicYear: '2026/2027',
      plans: [
        { sourceClass: 'XI-B', action: 'promote', targetClass: 'XII-B', targetGradeLevel: 'XII' },
        { sourceClass: 'XII-A', action: 'graduate', graduationYear: '2026' },
      ],
    });
    assert.ok(promo.batchId);
    const batches = await listPromotionBatches(db);
    assert.equal(batches.length, 1);

    const rb = await rollbackPromotionBatch(db, promo.batchId!);
    assert.equal(rb.restoredCount, 2);
    const allAfterRb = await listStudents(db);
    assert.equal(allAfterRb.find((s) => s.id === id1)?.class_name, 'XI-B');
    assert.equal(allAfterRb.find((s) => s.id === id2)?.status, 'active');
    assert.equal((await getSchoolSettings(db)).active_academic_year, '2025/2026');

    // Luluskan Angkatan -> Pulihkan dari Alumni menggunakan snapshot previous_class
    const coh = await graduateCohortStudents(db, { cohortYear: '2023', graduationYear: '2026' });
    assert.equal(coh.graduatedCount, 1);
    const preview = await getAlumniRestorePreview(db, [id2]);
    assert.equal(preview[0].hasSnapshot, true);
    assert.equal(preview[0].previousClass, 'XII-A');
    const rest = await restoreAlumniStudents(db, [{ studentId: id2 }]);
    assert.equal(rest.restoredCount, 1);
    const afterRestore = await listStudents(db);
    assert.equal(afterRestore.find((s) => s.id === id2)?.class_name, 'XII-A');
    assert.equal(afterRestore.find((s) => s.id === id2)?.status, 'active');
  } finally {
    raw.close();
  }
});

test('Filter cepat kondisi siswa: AND antar kategori, OR dalam kategori sama, hitung dinamis, badge, & reset', () => {
  const sampleStudents = [
    {
      id: 1,
      full_name: 'Alya Kost KIP',
      class_name: 'XI-A',
      status: 'active' as const,
      is_kip: 1,
      living_with: 'Kost',
      parent_status: 'Lengkap',
      intervention_status: 'none' as const,
      graduation_year: null,
    },
    {
      id: 2,
      full_name: 'Budi Wali Pisah',
      class_name: 'XI-A',
      status: 'active' as const,
      is_kip: 0,
      living_with: 'Wali',
      parent_status: 'Pisah',
      intervention_status: 'none' as const,
      graduation_year: null,
    },
    {
      id: 3,
      full_name: 'Citra Kost Meninggal KIP',
      class_name: 'XI-A',
      status: 'active' as const,
      is_kip: 1,
      living_with: 'Kost',
      parent_status: 'Meninggal',
      intervention_status: 'none' as const,
      graduation_year: null,
    },
    {
      id: 4,
      full_name: 'Dodi Ortu Lengkap',
      class_name: 'XI-B',
      status: 'active' as const,
      is_kip: 0,
      living_with: 'Orang Tua',
      parent_status: 'Lengkap',
      intervention_status: 'none' as const,
      graduation_year: null,
    },
  ];

  // Hitungan dinamis pada cakupan dasar (misal Kelas XI-A) tidak terpotong chip kategori sama
  const xiAStudents = sampleStudents.filter((s) => s.class_name === 'XI-A');
  const counts = countStudentConditionFilters(xiAStudents);
  assert.deepEqual(counts, {
    kip: 2,
    living_kost: 2,
    living_wali: 1,
    parent_pisah: 1,
    parent_meninggal: 1,
  });

  // 1. AND antar kategori: KIP + Tinggal di Kost
  const kipAndKost = xiAStudents.filter((s) =>
    matchesStudentConditionFilters(s, ['kip', 'living_kost']),
  );
  assert.deepEqual(
    kipAndKost.map((s) => s.id),
    [1, 3],
  );

  // 2. OR dalam kategori yang sama: Tinggal di Kost OR Tinggal dgn Wali
  const kostOrWali = xiAStudents.filter((s) =>
    matchesStudentConditionFilters(s, ['living_kost', 'living_wali']),
  );
  assert.deepEqual(
    kostOrWali.map((s) => s.id),
    [1, 2, 3],
  );

  // 3. OR dalam Status Ortu (Pisah OR Meninggal) AND kategori KIP
  const kipAndOrtuKhusus = xiAStudents.filter((s) =>
    matchesStudentConditionFilters(s, ['kip', 'parent_pisah', 'parent_meninggal']),
  );
  assert.deepEqual(
    kipAndOrtuKhusus.map((s) => s.id),
    [3],
  );

  // 4. Reset filter (array kosong) mengembalikan seluruh siswa pada cakupan
  const resetResult = sampleStudents.filter((s) => matchesStudentConditionFilters(s, []));
  assert.equal(resetResult.length, 4);

  // 5. Badge ringkas pada kolom Status & EWS saat chip kondisi aktif
  const badgesWhenActive = getVisibleStudentBadges(sampleStudents[2], undefined, [
    'living_kost',
    'parent_meninggal',
  ]);
  assert.ok(badgesWhenActive.some((b) => b.label === 'KIP'));
  assert.ok(badgesWhenActive.some((b) => b.label === 'Kost' && b.tone === 'neutral'));
  assert.ok(badgesWhenActive.some((b) => b.label === 'Ortu Meninggal' && b.tone === 'neutral'));

  // Tanpa chip aktif, tag kondisi tambahan tidak membebani baris tabel
  const badgesNormal = getVisibleStudentBadges(sampleStudents[2], undefined, []);
  assert.equal(
    badgesNormal.some((b) => b.kind === 'condition'),
    false,
  );
});
