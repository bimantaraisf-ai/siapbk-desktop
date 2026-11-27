import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { AKPD_BANK_SOAL, COUNSELING_APPROACHES, WHATSAPP_TEMPLATES } from '../src/data/bkInstruments.ts';
import { createBrowserLocalDb, type SqlExecutor } from '../src/lib/db.ts';
import {
  createGeneratedLetter,
  createStudentInboxItem,
  deleteStudent,
  exportAllTables,
  getSchoolSettings,
  getStudent360Detail,
  importStudentsBatch,
  listAkpdQuestions,
  listAkpdResponses,
  listBehaviorLogs,
  listCounselingRecords,
  listGeneratedLetters,
  listGuestBook,
  listHomeVisits,
  listRplDocuments,
  listStudentInbox,
  listStudents,
  restoreAllTables,
  saveAkpdResponse,
  saveBehaviorLog,
  saveCounselingRecord,
  saveGuestBookEntry,
  saveHomeVisit,
  saveOtherAssessment,
  saveRplDocument,
  saveStudent,
  updateSchoolSettings,
  updateStudentInboxStatus,
  type BackupSnapshot,
} from '../src/db/queries.ts';
import { seedDatabase } from '../src/db/seed.ts';
import {
  LETTER_TYPE_OPTIONS,
  aggregateLapelprog,
  analyzeAkpdClass,
  analyzeSociometry,
  buildWhatsAppUrl,
  calculateWorkload24Jp,
  computeEarlyWarnings,
  fillWhatsAppTemplate,
  formatOfficialLetterNumber,
  generateLetterDefaults,
  generateProtaPromes,
  generateRplDraft,
  scoreDcmAssessment,
  scoreRiasecAssessment,
  scoreVakAssessment,
} from '../src/lib/bkLogic.ts';
import {
  buildAkpdTemplateXlsxBytes,
  buildStudentTemplateXlsxBytes,
  parseAkpdSpreadsheet,
  parseStudentsSpreadsheet,
} from '../src/lib/excel.ts';
import {
  buildLapelprogDocxBytes,
  buildLapelprogPdfBytes,
  buildLetterDocxBytes,
  buildLetterPdfBytes,
  buildProtaDocxBytes,
  buildProtaPdfBytes,
  buildRplDocxBytes,
  buildRplPdfBytes,
} from '../src/lib/exporters.ts';
import {
  decryptBackupPayload,
  encryptBackupPayload,
  hashPin,
  verifyPin,
} from '../src/lib/security.ts';
import {
  encryptAssessmentSubmission,
  extractPublicKeyFromHash,
} from '../src/mobile/portalCrypto.ts';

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

  await updateSchoolSettings(db, {
    ...settings,
    department_name: 'Dinas Pendidikan Prov. DIY',
    school_name: 'SMA Negeri 1 Yogyakarta',
    npsn: '20403174',
    logo_base64: TINY_PNG_DATA_URL,
    counselor_name: 'Dra. Siti Aminah',
    counselor_nip: '197801012005012001',
  });
  const pinHash = await hashPin('246810');
  assert.equal(await verifyPin('246810', pinHash), true);
  assert.equal(await verifyPin('000000', pinHash), false);

  const tplBytes = buildStudentTemplateXlsxBytes();
  const parsedSample = parseStudentsSpreadsheet(tplBytes);
  assert.equal(parsedSample.length, 1);
  const importRes1 = await importStudentsBatch(db, parsedSample);
  assert.equal(importRes1.inserted, 1);
  const importRes2 = await importStudentsBatch(db, parsedSample);
  assert.equal(importRes2.updated, 1);

  const noNisnRes = await importStudentsBatch(db, [
    { ...parsedSample[0], nisn: '', full_name: 'Siswa Tanpa NISN 1', class_name: 'X-B' },
    { ...parsedSample[0], nisn: '', full_name: 'Siswa Tanpa NISN 2', class_name: 'X-B' },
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

  await saveAkpdResponse(db, {
    academic_year: '2026/2027',
    student_id: bimaId,
    answerIds: ['AKPD-P01'],
    questions,
  });
  await saveAkpdResponse(db, {
    academic_year: '2026/2027',
    student_id: bimaId,
    answerIds: ['AKPD-P06', 'AKPD-B01'],
    questions,
  });
  const akpdTpl = buildAkpdTemplateXlsxBytes(questions, students);
  const parsedAkpd = parseAkpdSpreadsheet(akpdTpl, students, questions);
  assert.ok(parsedAkpd.matched.length >= 1);

  const responses = await listAkpdResponses(db, '2026/2027');
  assert.equal(responses.length, 1);
  const analysis = analyzeAkpdClass(questions, responses);
  assert.equal(analysis.respondentCount, 1);
  assert.ok(analysis.rankedTopics.some((t) => t.questionId === 'AKPD-P06' && t.isCritical));

  const xaStudents = students.filter((s) => s.class_name === 'X-A');
  const socAnalysis = analyzeSociometry(xaStudents, [
    { studentId: xaStudents[0].id, chosenIds: [xaStudents[1].id], rejectedIds: [cindyId] },
    { studentId: xaStudents[1].id, chosenIds: [xaStudents[0].id], rejectedIds: [cindyId] },
  ]);
  const cindyNode = socAnalysis.nodes.find((n) => n.student.id === cindyId);
  assert.equal(cindyNode?.category, 'Rejected');

  const vak = scoreVakAssessment({ 'VAK-1': 2, 'VAK-4': 2, 'VAK-7': 1 });
  assert.equal(vak.dominants[0], 'Visual');
  const riasec = scoreRiasecAssessment({ I1: 2, I2: 2, R1: 1, A1: 1 });
  assert.equal(riasec.hollandCode[0], 'I');
  const dcm = scoreDcmAssessment(['DCM-BLJ-1', 'DCM-BLJ-2']);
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
    assert.equal(tables.length, 13);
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
  const hash = '#pk=E75P6uryBMf9M1j8nAByGIHRdCeBKCJ-xnTzf3_pe20';
  const serverPk = extractPublicKeyFromHash(hash);
  assert.equal(serverPk, 'E75P6uryBMf9M1j8nAByGIHRdCeBKCJ-xnTzf3_pe20');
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
