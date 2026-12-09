import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpenCheck,
  ClipboardCheck,
  Compass,
  Download,
  FilePlus2,
  ListChecks,
  Monitor,
  Network,
  Plus,
  Printer,
  QrCode,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  AKPD_PACKAGES,
  SOCIOMETRY_CRITERIA_PRESETS,
  inferAkpdPackageKey,
  normalizeAkpdJenjang,
  type AkpdPackageKey,
} from '../data/bkInstruments';
import { AkpdDiagramsPanel } from '../components/AkpdDiagramsPanel';
import { AkpdKioskView } from '../components/AkpdKioskView';
import { ByoiInstrumentPanel } from '../components/ByoiInstrumentPanel';
import { LanQrModal, type LanAssessmentType, type LanSessionStatus } from '../components/LanQrModal';
import { PrintLetterhead } from '../components/PrintLetterhead';
import { SociogramGraph } from '../components/SociogramGraph';
import {
  Card,
  EmptyState,
  Modal,
  SectionHeader,
  StatusBadge,
  SyncedNewBadge,
  btnDanger,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from '../components/ui';
import type { SqlExecutor } from '../db/client';
import { formatInvokeError } from '../lib/db';
import {
  createSociometrySessionV2,
  deleteSociometrySession,
  getSociometryAnalysis,
  saveAkpdResponse,
  saveSociometryChoicesV2,
  saveStudent,
  updateSociometrySessionConfig,
  updateStudentInterventionStatus,
} from '../db/queries';
import {
  analyzeAkpdDashboard,
  analyzeSociometry,
  buildDuplicateNameClassSet,
  formatAkpdAffectedLabel,
  formatAkpdPopWeightLabel,
  formatStudentOptionLabel,
  isStudentActive,
  normalizeClassToken,
  normalizeInterventionStatus,
  normalizeStudentNameToken,
  validateSociometryChoice,
  type AkpdTopicRank,
} from '../lib/bkLogic';
import { pickAndReadBinaryFile, saveBinaryFile } from '../lib/files';
import type {
  AkpdQuestionRow,
  AkpdResponse,
  CounselingServiceType,
  CustomInstrumentItemRow,
  CustomInstrumentRow,
  OtherAssessment,
  SchoolSettings,
  SociometryAnalysisResult,
  SociometryChoice,
  SociometrySession,
  Student,
} from '../types/models';

type AssessmentTab = 'akpd' | 'sosiometri' | 'vak' | 'riasec' | 'dcm' | 'aum_ptsdl';

export function AssessmentsPage({
  db,
  settings,
  students,
  questions,
  responses,
  sociometrySessions,
  otherAssessments,
  customInstruments,
  customInstrumentItems,
  academicYear,
  activeCounselorId,
  isDemoMode = false,
  onChangeAcademicYear,
  lanStatus,
  onLanStatusChange,
  onReload,
  onCreateRplFromTopic,
  onOpenStudent,
  onScheduleCounseling,
  notify,
}: {
  db: SqlExecutor;
  settings: SchoolSettings;
  students: Student[];
  questions: AkpdQuestionRow[];
  responses: AkpdResponse[];
  sociometrySessions: SociometrySession[];
  otherAssessments: OtherAssessment[];
  customInstruments: CustomInstrumentRow[];
  customInstrumentItems: CustomInstrumentItemRow[];
  academicYear: string;
  activeCounselorId?: string | null;
  isDemoMode?: boolean;
  onChangeAcademicYear: (year: string) => void;
  lanStatus: LanSessionStatus;
  onLanStatusChange: (next: LanSessionStatus) => void;
  onReload: () => Promise<void>;
  onCreateRplFromTopic: (topic: AkpdTopicRank, targetClass: string) => void;
  onOpenStudent?: (studentId: number) => void;
  onScheduleCounseling?: (req: {
    studentId: number;
    serviceType?: CounselingServiceType;
    referral?: string;
    symptoms?: string;
  }) => void;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [tab, setTab] = useState<AssessmentTab>('akpd');
  const [kioskMode, setKioskMode] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrDefaultInstrument, setQrDefaultInstrument] = useState<LanAssessmentType>('AKPD');

  // AKPD filters, dashboard config & manual entry
  const [akpdPackageMode, setAkpdPackageMode] = useState<'AUTO' | AkpdPackageKey>('AUTO');
  const [gradeFilter, setGradeFilter] = useState('ALL');
  const [classFilter, setClassFilter] = useState('ALL');
  const [targetRplCount, setTargetRplCount] = useState(24);
  const [busyStudentId, setBusyStudentId] = useState<number | null>(null);
  const [manualStudentId, setManualStudentId] = useState<number>(0);
  const [manualChecked, setManualChecked] = useState<string[]>([]);
  const [savingAkpd, setSavingAkpd] = useState(false);

  // Sociometry state (Negative choices OFF by default)
  const [socClass, setSocClass] = useState('');
  const [socTitle, setSocTitle] = useState('Pemetaan Jejaring Sosial Kelas');
  const [socSessionDate, setSocSessionDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [socCriteria, setSocCriteria] = useState<string>(SOCIOMETRY_CRITERIA_PRESETS[0]);
  const [socMaxChoices, setSocMaxChoices] = useState(3);
  const [socWeightMode, setSocWeightMode] = useState<'equal' | 'rank'>('equal');
  const [socNegEnabled, setSocNegEnabled] = useState(false);
  const [socNegCriteria, setSocNegCriteria] = useState(
    'Teman sekelas yang kurang nyaman diajak bekerja sama dalam kelompok.',
  );
  const [socMaxNegative, setSocMaxNegative] = useState(1);
  const [activeSessionId, setActiveSessionId] = useState<number>(sociometrySessions[0]?.id ?? 0);
  const [socV2Analysis, setSocV2Analysis] = useState<SociometryAnalysisResult | null>(null);
  const [socPrintOpen, setSocPrintOpen] = useState(false);
  const [editingChoices, setEditingChoices] = useState<
    Record<number, { chosen: number[]; rejected: number[]; positiveReason?: string; negativeReason?: string }>
  >({});
  const [akpdImportNotice, setAkpdImportNotice] = useState<{
    matchedCount: number;
    ambiguousNames: string[];
    duplicateNameClassNames: string[];
  } | null>(null);

  const activeStudents = useMemo(() => students.filter((s) => isStudentActive(s)), [students]);
  const duplicateNameClassSet = useMemo(
    () => buildDuplicateNameClassSet(activeStudents),
    [activeStudents],
  );
  const gradeLevels = useMemo(() => {
    const set = new Set(
      activeStudents
        .map((s) => (s.grade_level || s.class_name.split('-')[0] || '').trim())
        .filter(Boolean),
    );
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id', { numeric: true }));
  }, [activeStudents]);
  const scopedByGradeStudents = useMemo(() => {
    if (gradeFilter === 'ALL') return activeStudents;
    return activeStudents.filter(
      (s) => (s.grade_level || s.class_name.split('-')[0] || '').trim() === gradeFilter,
    );
  }, [activeStudents, gradeFilter]);
  const classes = useMemo(
    () =>
      Array.from(new Set(scopedByGradeStudents.map((s) => s.class_name))).sort((a, b) =>
        a.localeCompare(b, 'id', { numeric: true }),
      ),
    [scopedByGradeStudents],
  );

  const autoPackageKey = useMemo(() => {
    const classSample =
      classFilter !== 'ALL'
        ? classFilter
        : gradeFilter !== 'ALL'
          ? gradeFilter
          : activeStudents.find((s) => s.grade_level || s.class_name)?.grade_level ||
            classes[0] ||
            '';
    return inferAkpdPackageKey(settings.education_level, classSample);
  }, [settings.education_level, classFilter, gradeFilter, activeStudents, classes]);

  const activePackageKey: AkpdPackageKey =
    akpdPackageMode === 'AUTO' ? autoPackageKey : akpdPackageMode;
  const activePackageMeta = useMemo(
    () => AKPD_PACKAGES.find((p) => p.key === activePackageKey) ?? AKPD_PACKAGES[3],
    [activePackageKey],
  );

  const visibleQuestions = useMemo(() => {
    const byPkg = questions.filter((q) => q.package_key === activePackageKey);
    if (byPkg.length > 0) return byPkg.slice().sort((a, b) => a.item_number - b.item_number);
    const fallbackLevel = normalizeAkpdJenjang(settings.education_level);
    return questions
      .filter((q) => q.level === 'ALL' || q.level === fallbackLevel)
      .slice()
      .sort((a, b) => a.item_number - b.item_number);
  }, [questions, activePackageKey, settings.education_level]);

  const targetAkpdStudents = useMemo(
    () =>
      classFilter === 'ALL'
        ? scopedByGradeStudents
        : scopedByGradeStudents.filter((s) => s.class_name === classFilter),
    [classFilter, scopedByGradeStudents],
  );

  const filteredResponses = useMemo(() => {
    const targetIds = new Set(targetAkpdStudents.map((s) => s.id));
    return responses.filter((r) => r.academic_year === academicYear && targetIds.has(r.student_id));
  }, [responses, academicYear, targetAkpdStudents]);

  const akpdDashboard = useMemo(
    () =>
      analyzeAkpdDashboard({
        questions: visibleQuestions,
        responses: filteredResponses,
        students: targetAkpdStudents,
        targetRplCount,
      }),
    [visibleQuestions, filteredResponses, targetAkpdStudents, targetRplCount],
  );
  const akpdAnalysis = akpdDashboard.base;

  const akpdScopeLabel =
    classFilter !== 'ALL'
      ? `Kelas ${classFilter}`
      : gradeFilter !== 'ALL'
        ? `Tingkat ${gradeFilter}`
        : 'Semua Kelas';

  const latestSyncedAkpdAt = useMemo(
    () =>
      filteredResponses
        .map((r) => r.synced_at ?? '')
        .filter(Boolean)
        .sort()
        .pop() ?? '',
    [filteredResponses],
  );

  // Sesi sosiometri aktif (terkunci satu kelas)
  const activeSession = useMemo(
    () => sociometrySessions.find((s) => s.id === activeSessionId) ?? sociometrySessions[0] ?? null,
    [sociometrySessions, activeSessionId],
  );

  const activeSocStudents = useMemo(() => {
    if (!activeSession) return [];
    return activeStudents.filter(
      (s) => normalizeClassToken(s.class_name) === normalizeClassToken(activeSession.class_name),
    );
  }, [activeStudents, activeSession]);

  const activeSocAnalysis = useMemo(() => {
    if (!activeSession) return null;
    let parsed: SociometryChoice[] = [];
    try {
      parsed = JSON.parse(activeSession.choices_json) as SociometryChoice[];
    } catch {
      parsed = [];
    }
    const merged: SociometryChoice[] = [];
    for (const st of activeSocStudents) {
      const edit = editingChoices[st.id];
      if (edit) {
        if (edit.chosen.length > 0 || edit.rejected.length > 0) {
          merged.push({
            studentId: st.id,
            chosenIds: edit.chosen,
            rejectedIds: edit.rejected,
            positiveReason: edit.positiveReason,
            negativeReason: edit.negativeReason,
          });
        }
        continue;
      }
      const existing = parsed.find((c) => c.studentId === st.id);
      if (existing) merged.push(existing);
    }
    return analyzeSociometry(activeSocStudents, merged, {
      weightingMode: activeSession.weighting_mode ?? 'equal',
      negativeEnabled: activeSession.negative_enabled === 1,
    });
  }, [activeSession, activeSocStudents, editingChoices]);

  function openQrFor(type: LanAssessmentType) {
    if (isDemoMode) {
      notify('info', 'Mode Demo aktif: portal QR & sinkronisasi LAN Wi-Fi dinonaktifkan.');
      return;
    }
    setQrDefaultInstrument(type);
    setQrModalOpen(true);
  }

  useEffect(() => {
    if (!activeSession?.id) {
      setSocV2Analysis(null);
      return;
    }
    let cancelled = false;
    getSociometryAnalysis(db, activeSession.id)
      .then((res) => {
        if (!cancelled) setSocV2Analysis(res);
      })
      .catch(() => {
        if (!cancelled) setSocV2Analysis(null);
      });
    return () => {
      cancelled = true;
    };
  }, [db, activeSession?.id, activeSession?.choices_json]);

  async function handleToggleStudentPriority(student: Student) {
    setBusyStudentId(student.id);
    try {
      const nextFlag = student.risk_flag === 1 ? 0 : 1;
      await saveStudent(db, { ...student, risk_flag: nextFlag });
      if (nextFlag === 1 && normalizeInterventionStatus(student.intervention_status) === 'none') {
        await updateStudentInterventionStatus(db, student.id, 'in_progress');
      }
      await onReload();
      notify(
        'success',
        nextFlag === 1
          ? `${student.full_name} ditandai prioritas EWS & status Sedang Intervensi.`
          : `Tanda prioritas EWS untuk ${student.full_name} telah dicabut.`,
      );
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal memperbarui status prioritas siswa.'));
    } finally {
      setBusyStudentId(null);
    }
  }

  function loadStudentManualAkpd(stId: number) {
    setManualStudentId(stId);
    const existing = responses.find(
      (r) => r.academic_year === academicYear && r.student_id === stId,
    );
    if (existing) {
      try {
        setManualChecked(JSON.parse(existing.answers_json) as string[]);
      } catch {
        setManualChecked([]);
      }
    } else {
      setManualChecked([]);
    }
  }

  async function handleSaveManualAkpd(e: React.FormEvent) {
    e.preventDefault();
    if (!manualStudentId) {
      notify('error', 'Pilih siswa terlebih dahulu.');
      return;
    }
    setSavingAkpd(true);
    try {
      await saveAkpdResponse(db, {
        academic_year: academicYear,
        student_id: manualStudentId,
        package_key: activePackageKey,
        answerIds: manualChecked,
        questions: visibleQuestions.length > 0 ? visibleQuestions : questions,
      });
      await onReload();
      notify('success', `Respons AKPD (${activePackageMeta.key}) berhasil disimpan.`);
    } finally {
      setSavingAkpd(false);
    }
  }

  async function handleDownloadAkpdTemplate() {
    const { buildAkpdTemplateXlsxBytes } = await import('../lib/excel');
    const bytes = await buildAkpdTemplateXlsxBytes(visibleQuestions, activeStudents);
    const saved = await saveBinaryFile(`Template_AKPD_${activePackageKey}_SI_Guru_BK.xlsx`, bytes, {
      name: 'Excel Workbook',
      extensions: ['xlsx'],
    });
    if (saved) notify('success', `Template Excel AKPD ${activePackageKey} berhasil diunduh.`);
  }

  async function handleImportAkpdExcel() {
    try {
      const picked = await pickAndReadBinaryFile({
        name: 'Excel/CSV Hasil AKPD',
        extensions: ['xlsx', 'xls', 'csv'],
      });
      if (!picked) return;
      const { parseAkpdSpreadsheet } = await import('../lib/excel');
      const {
        matched,
        unmatchedNames,
        ambiguousNames,
        duplicateNameClassNames,
        warning,
      } = await parseAkpdSpreadsheet(picked.data, activeStudents, visibleQuestions);
      if (matched.length === 0) {
        notify(
          'error',
          ambiguousNames.length > 0
            ? `Semua baris ambigu atau tidak cocok (${ambiguousNames.length} baris memiliki nama+kelas kembar tanpa NISN/NIS).`
            : 'Tidak ada baris siswa yang cocok dengan data siswa tersimpan.',
        );
        return;
      }
      if (warning) {
        notify('error', warning);
        return;
      }
      for (const row of matched) {
        await saveAkpdResponse(db, {
          academic_year: academicYear,
          student_id: row.studentId,
          package_key: activePackageKey,
          answerIds: row.answerIds,
          questions: visibleQuestions,
        });
      }
      await onReload();
      if (ambiguousNames.length > 0 || duplicateNameClassNames.length > 0) {
        setAkpdImportNotice({
          matchedCount: matched.length,
          ambiguousNames,
          duplicateNameClassNames,
        });
        notify(
          'info',
          `Impor AKPD (${activePackageKey}) selesai: ${matched.length} siswa tersimpan${
            ambiguousNames.length ? `, ${ambiguousNames.length} baris ambigu dilewati` : ''
          }. Periksa peringatan identitas siswa.`,
        );
      } else {
        setAkpdImportNotice(null);
        notify(
          'success',
          `Impor AKPD (${activePackageKey}) selesai: ${matched.length} siswa tersimpan${
            unmatchedNames.length ? `, ${unmatchedNames.length} baris tidak cocok nama/NISN` : ''
          }.`,
        );
      }
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal mengimpor file AKPD.'));
    }
  }

  async function handleCreateSociometry(e: React.FormEvent) {
    e.preventDefault();
    const targetCls = socClass || classes[0] || '';
    if (!targetCls) {
      notify('error', 'Tambahkan data siswa beserta kelasnya terlebih dahulu di Modul Data Siswa.');
      return;
    }
    const newId = await createSociometrySessionV2(db, {
      academicYear,
      className: targetCls,
      title: socTitle.trim() || socCriteria.trim() || SOCIOMETRY_CRITERIA_PRESETS[0],
      criterion: socCriteria.trim() || SOCIOMETRY_CRITERIA_PRESETS[0],
      maxChoices: Math.max(1, Math.min(3, socMaxChoices)),
      sessionDate: socSessionDate,
      counselorId: activeCounselorId ?? null,
      weightingMode: socWeightMode,
      negativeEnabled: socNegEnabled,
      negativeCriteria: socNegEnabled ? socNegCriteria.trim() : '',
      maxNegative: Math.max(1, Math.min(2, socMaxNegative)),
    });
    await onReload();
    setActiveSessionId(newId);
    setEditingChoices({});
    notify('success', `Sesi sosiometri kelas ${targetCls} dibuat.`);
  }

  function getChoiceForStudent(stId: number): {
    chosen: number[];
    rejected: number[];
    positiveReason: string;
    negativeReason: string;
  } {
    const edit = editingChoices[stId];
    if (edit) {
      return {
        chosen: edit.chosen,
        rejected: edit.rejected,
        positiveReason: edit.positiveReason ?? '',
        negativeReason: edit.negativeReason ?? '',
      };
    }
    if (!activeSession) return { chosen: [], rejected: [], positiveReason: '', negativeReason: '' };
    try {
      const list = JSON.parse(activeSession.choices_json) as SociometryChoice[];
      const hit = list.find((c) => c.studentId === stId);
      return {
        chosen: hit?.chosenIds ?? [],
        rejected: hit?.rejectedIds ?? [],
        positiveReason: hit?.positiveReason ?? '',
        negativeReason: hit?.negativeReason ?? '',
      };
    } catch {
      return { chosen: [], rejected: [], positiveReason: '', negativeReason: '' };
    }
  }

  function toggleSocTarget(studentId: number, targetId: number, kind: 'chosen' | 'rejected') {
    if (!activeSession || studentId === targetId) return;
    const negAllowed = activeSession.negative_enabled === 1;
    if (kind === 'rejected' && !negAllowed) return;
    const current = getChoiceForStudent(studentId);
    const list = current[kind];
    let next: number[];
    if (list.includes(targetId)) {
      next = list.filter((id) => id !== targetId);
    } else {
      const maxAllowed = kind === 'chosen' ? activeSession.max_choices : (activeSession.max_negative ?? 1);
      if (list.length >= maxAllowed) {
        notify(
          'info',
          kind === 'chosen'
            ? `Maksimal ${activeSession.max_choices} pilihan positif per siswa.`
            : `Maksimal ${maxAllowed} pilihan negatif per siswa.`,
        );
        return;
      }
      next = [...list, targetId];
    }
    const updated = {
      chosen: kind === 'chosen' ? next : current.chosen.filter((id) => id !== targetId),
      rejected:
        !negAllowed
          ? []
          : kind === 'rejected'
            ? next
            : current.rejected.filter((id) => id !== targetId),
      positiveReason: current.positiveReason,
      negativeReason: current.negativeReason,
    };
    setEditingChoices((prev) => ({ ...prev, [studentId]: updated }));
  }

  async function handleSaveSociometryChoices() {
    if (!activeSession) return;
    const classIds = new Set(activeSocStudents.map((s) => s.id));
    const negEnabled = activeSession.negative_enabled === 1;
    const maxNeg = activeSession.max_negative ?? 1;
    const payload: SociometryChoice[] = [];

    for (const st of activeSocStudents) {
      const c = getChoiceForStudent(st.id);
      if (c.chosen.length === 0 && c.rejected.length === 0) continue;
      const check = validateSociometryChoice({
        studentId: st.id,
        chosenIds: c.chosen,
        rejectedIds: negEnabled ? c.rejected : [],
        classStudentIds: classIds,
        maxChoices: activeSession.max_choices,
        negativeEnabled: negEnabled,
        maxNegative: maxNeg,
      });
      if (check.error) {
        notify('error', `${st.full_name}: ${check.error}`);
        return;
      }
      payload.push({
        studentId: st.id,
        chosenIds: check.chosenIds,
        rejectedIds: check.rejectedIds,
        positiveReason: c.positiveReason || undefined,
        negativeReason: negEnabled && c.negativeReason ? c.negativeReason : undefined,
      });
    }

    await saveSociometryChoicesV2(db, {
      sessionId: activeSession.id,
      entries: payload.map((p) => ({
        chooserStudentId: p.studentId,
        positiveChosenIds: p.chosenIds,
        negativeChosenIds: p.rejectedIds,
        positiveReason: p.positiveReason ?? '',
        negativeReason: p.negativeReason ?? '',
      })),
    });
    const freshAnalysis = await getSociometryAnalysis(db, activeSession.id).catch(() => null);
    if (freshAnalysis) setSocV2Analysis(freshAnalysis);
    await onReload();
    setEditingChoices({});
    notify('success', 'Data pilihan sosiometri berhasil divalidasi dan disimpan.');
  }

  if (kioskMode) {
    return (
      <AkpdKioskView
        schoolName={settings.school_name}
        academicYear={academicYear}
        packageLabel={activePackageMeta.label}
        pinHash={settings.pin_hash}
        students={students}
        questions={visibleQuestions}
        onSubmitStudent={async (stId, answerIds) => {
          await saveAkpdResponse(db, {
            academic_year: academicYear,
            student_id: stId,
            package_key: activePackageKey,
            answerIds,
            questions: visibleQuestions,
          });
          await onReload();
        }}
        onExit={() => setKioskMode(false)}
      />
    );
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Pusat Asesmen & Diagnostik Non-Tes"
        subtitle="Modul 3 — Bank 450 Butir AKPD (9 Paket), Sosiometri & Target Sosiogram, serta instrumen VAK, RIASEC, DCM, dan AUM PTSDL yang terjaga kerahasiaannya."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                openQrFor(
                  tab === 'sosiometri'
                    ? 'SOSIOMETRI'
                    : tab === 'vak'
                      ? 'VAK'
                      : tab === 'riasec'
                        ? 'RIASEC'
                        : tab === 'dcm'
                          ? 'DCM'
                          : tab === 'aum_ptsdl'
                            ? 'AUM_PTSDL'
                            : 'AKPD',
                )
              }
              className={lanStatus.running ? btnPrimary : btnSecondary}
            >
              <QrCode className="h-4 w-4" aria-hidden="true" />
              <span>
                {lanStatus.running
                  ? `QR Wi-Fi Aktif (${lanStatus.submissionCount} masuk)`
                  : 'Bagikan QR Wi-Fi'}
              </span>
            </button>
            <label htmlFor="assess-year" className="text-xs font-semibold text-[#475569]">
              Tahun Ajaran:
            </label>
            <select
              id="assess-year"
              className={`${inputCls} w-auto`}
              value={academicYear}
              onChange={(e) => onChangeAcademicYear(e.target.value)}
            >
              <option value="2025/2026">2025/2026</option>
              <option value="2026/2027">2026/2027</option>
              <option value="2027/2028">2027/2028</option>
            </select>
          </div>
        }
      />

      <LanQrModal
        open={qrModalOpen}
        onClose={() => setQrModalOpen(false)}
        defaultInstrument={qrDefaultInstrument}
        schoolName={settings.school_name}
        academicYear={academicYear}
        classes={classes}
        akpdQuestions={visibleQuestions}
        akpdPackageKey={activePackageKey}
        akpdPackageLabel={activePackageMeta.label}
        activeSociometry={activeSession}
        customInstruments={customInstruments}
        customItems={customInstrumentItems}
        status={lanStatus}
        onStatusChange={onLanStatusChange}
        notify={notify}
      />

      {/* Tab Navigasi Instrumen */}
      <nav aria-label="Pilih Instrumen Asesmen" className="flex flex-wrap gap-2">
        {[
          { key: 'akpd' as AssessmentTab, label: '3.1 AKPD (9 Paket)', icon: ClipboardCheck },
          { key: 'sosiometri' as AssessmentTab, label: '3.2 Sosiometri & Sosiogram', icon: Network },
          { key: 'vak' as AssessmentTab, label: '3.3 Gaya Belajar (VAK)', icon: Sparkles },
          { key: 'riasec' as AssessmentTab, label: '3.4 RIASEC Holland', icon: Compass },
          { key: 'dcm' as AssessmentTab, label: '3.5 Daftar Cek Masalah (DCM)', icon: ListChecks },
          { key: 'aum_ptsdl' as AssessmentTab, label: '3.6 AUM PTSDL', icon: BookOpenCheck },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              aria-current={active ? 'page' : undefined}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                active
                  ? 'bg-[#0F766E] text-white shadow-xs'
                  : 'border border-[#E2E8F0] bg-white text-[#334155] hover:bg-slate-50'
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* ==================== TAB 3.1: AKPD ==================== */}
      {tab === 'akpd' && (
        <div className="space-y-6">
          {akpdImportNotice && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="font-semibold">
                    Peringatan Identitas Saat Impor AKPD ({akpdImportNotice.matchedCount} tersimpan)
                  </p>
                  {akpdImportNotice.duplicateNameClassNames.length > 0 && (
                    <p>
                      Nama + kelas kembar ditemukan di berkas ({akpdImportNotice.duplicateNameClassNames.slice(0, 5).join(', ')}
                      {akpdImportNotice.duplicateNameClassNames.length > 5 ? ', ...' : ''}) — dipisahkan via NISN/NIS.
                    </p>
                  )}
                  {akpdImportNotice.ambiguousNames.length > 0 && (
                    <p>
                      {akpdImportNotice.ambiguousNames.length} baris dilewati karena nama + kelas sama tanpa NISN/NIS:{' '}
                      {akpdImportNotice.ambiguousNames.slice(0, 5).join(', ')}
                      {akpdImportNotice.ambiguousNames.length > 5 ? ', ...' : ''}.
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setAkpdImportNotice(null)}
                  className="shrink-0 font-semibold text-amber-800 hover:underline"
                >
                  Tutup
                </button>
              </div>
            </div>
          )}
          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                {gradeLevels.length > 1 && (
                  <select
                    aria-label="Filter tingkat kelas analisis AKPD"
                    className={`${inputCls} w-auto`}
                    value={gradeFilter}
                    onChange={(e) => {
                      setGradeFilter(e.target.value);
                      setClassFilter('ALL');
                    }}
                  >
                    <option value="ALL">Semua Tingkat ({activeStudents.length} siswa)</option>
                    {gradeLevels.map((g) => (
                      <option key={g} value={g}>
                        Tingkat {g}
                      </option>
                    ))}
                  </select>
                )}
                <select
                  aria-label="Filter kelas analisis AKPD"
                  className={`${inputCls} w-auto`}
                  value={classFilter}
                  onChange={(e) => setClassFilter(e.target.value)}
                >
                  <option value="ALL">Semua Kelas ({scopedByGradeStudents.length} siswa)</option>
                  {classes.map((c) => (
                    <option key={c} value={c}>
                      Kelas {c}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Pilih paket soal AKPD"
                  className={`${inputCls} w-auto`}
                  value={akpdPackageMode}
                  onChange={(e) => setAkpdPackageMode(e.target.value as 'AUTO' | AkpdPackageKey)}
                >
                  <option value="AUTO">Otomatis ({autoPackageKey} — 50 butir)</option>
                  {AKPD_PACKAGES.map((pkg) => (
                    <option key={pkg.key} value={pkg.key}>
                      {pkg.label}
                    </option>
                  ))}
                </select>
                <StatusBadge tone="teal">
                  Responden:{' '}
                  <strong className="tabular-nums">
                    {akpdAnalysis.respondentCount} / {scopedByGradeStudents.length}
                  </strong>{' '}
                  siswa
                </StatusBadge>
                <SyncedNewBadge syncedAt={latestSyncedAkpdAt} />
                <StatusBadge tone="neutral">
                  Total &lsquo;Ya&rsquo;: <strong className="tabular-nums">{akpdAnalysis.totalYesCount}</strong> pilihan
                </StatusBadge>
              </div>

              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={handleDownloadAkpdTemplate} className={btnSecondary}>
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>Template Excel</span>
                </button>
                <button type="button" onClick={handleImportAkpdExcel} className={btnSecondary}>
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  <span>Impor Excel</span>
                </button>
                <button type="button" onClick={() => setKioskMode(true)} className={btnSecondary}>
                  <Monitor className="h-4 w-4" aria-hidden="true" />
                  <span>Mode Kios</span>
                </button>
                <button type="button" onClick={() => openQrFor('AKPD')} className={btnPrimary}>
                  <QrCode className="h-4 w-4" aria-hidden="true" />
                  <span>QR Wi-Fi ({activePackageKey})</span>
                </button>
              </div>
            </div>
          </Card>

          <AkpdDiagramsPanel
            dashboard={akpdDashboard}
            packageLabel={activePackageMeta.label}
            scopeLabel={akpdScopeLabel}
            targetRplCount={targetRplCount}
            onChangeTargetRplCount={setTargetRplCount}
            selectedClassForRpl={
              classFilter === 'ALL' ? (classes[0] ?? 'Semua Kelas') : classFilter
            }
            busyStudentId={busyStudentId}
            onCreateRplFromTopic={onCreateRplFromTopic}
            onOpenStudent={(stId) => onOpenStudent?.(stId)}
            onToggleStudentPriority={handleToggleStudentPriority}
            onScheduleCounseling={(student, note) => {
              if (onScheduleCounseling) {
                onScheduleCounseling({
                  studentId: student.id,
                  serviceType: 'Individu',
                  referral: 'Hasil Asesmen AKPD',
                  symptoms: note,
                });
              } else {
                onOpenStudent?.(student.id);
              }
            }}
          />

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-5">
            <Card className="p-5 xl:col-span-3">
              <h2 className="text-base font-semibold text-[#0F172A]">
                Urutan Prioritas 50 Butir AKPD ({activePackageKey})
              </h2>
              <p className="mt-0.5 text-xs text-[#475569]">
                Setiap baris menampilkan angka pasti beserta persentase untuk Bobot Relatif POP BK maupun Proporsi Siswa Terdampak.
              </p>
              <div className="mt-4 max-h-[30rem] overflow-y-auto rounded-lg border border-[#E2E8F0]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]">
                    <tr>
                      <th className="px-3 py-2.5">No & Pernyataan / Topik Layanan</th>
                      <th className="px-2 py-2.5">Bidang</th>
                      <th className="px-2 py-2.5 text-right" title="(Ya butir / Total Ya kelas) × 100%">
                        Bobot Relatif POP BK
                      </th>
                      <th className="px-2 py-2.5 text-right" title="(Ya butir / Jumlah responden) × 100%">
                        Siswa Terdampak
                      </th>
                      <th className="px-3 py-2.5 text-right">RPL</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {akpdAnalysis.rankedTopics.map((item) => (
                      <tr key={item.questionId} className="hover:bg-slate-50">
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#334155]">
                              #{item.itemNumber}
                            </span>
                            <span className="font-mono text-[10px] text-[#64748B]">{item.questionId}</span>
                            {item.isCritical && (
                              <StatusBadge tone="danger" icon={<AlertTriangle className="h-3 w-3" />}>
                                Krisis
                              </StatusBadge>
                            )}
                          </div>
                          <p className="mt-1 font-medium text-[#0F172A]">{item.statement}</p>
                          <p className="text-[11px] text-[#0F766E]">RPL: {item.topic} • {item.skkpdAspect}</p>
                        </td>
                        <td className="px-2 py-2.5 text-[#334155]">{item.domain}</td>
                        <td className="px-2 py-2.5 text-right font-semibold text-[#0F766E] tabular-nums">
                          {formatAkpdPopWeightLabel(item.count, akpdAnalysis.totalYesCount, {
                            relativeWeight: item.relativeWeight,
                          })}
                        </td>
                        <td className="px-2 py-2.5 text-right font-semibold text-[#334155] tabular-nums">
                          {formatAkpdAffectedLabel(
                            item.count,
                            akpdAnalysis.respondentCount,
                            item.percentage,
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              onCreateRplFromTopic(
                                item,
                                classFilter === 'ALL' ? (classes[0] ?? 'Semua Kelas') : classFilter,
                              )
                            }
                            className={`${btnSecondary} px-2.5 py-1 text-xs`}
                          >
                            <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Buat RPL</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            {/* Input Manual AKPD */}
            <Card className="p-5 xl:col-span-2">
              <h2 className="text-base font-semibold text-[#0F172A]">Input Manual AKPD ({activePackageKey})</h2>
              <p className="mt-0.5 text-xs text-[#475569]">
                Catat atau perbarui pilihan &ldquo;Ya&rdquo; AKPD siswa pada paket terpilih.
              </p>

              <form onSubmit={handleSaveManualAkpd} className="mt-4 space-y-4">
                <div>
                  <label htmlFor="manual-akpd-student" className={labelCls}>Pilih Siswa *</label>
                  <select
                    id="manual-akpd-student"
                    required
                    className={inputCls}
                    value={manualStudentId}
                    onChange={(e) => loadStudentManualAkpd(Number(e.target.value))}
                  >
                    <option value={0}>-- Pilih siswa --</option>
                    {activeStudents.map((s) => (
                      <option key={s.id} value={s.id}>
                        {formatStudentOptionLabel(s, duplicateNameClassSet)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="max-h-[430px] space-y-2 overflow-y-auto rounded-lg border border-[#E2E8F0] p-3">
                  {visibleQuestions.map((q) => {
                    const checked = manualChecked.includes(q.id);
                    return (
                      <label
                        key={q.id}
                        className={`flex cursor-pointer items-start gap-2.5 rounded-lg p-2 text-xs ${
                          checked ? 'bg-[#F0FDFA] text-[#0F172A]' : 'hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setManualChecked((prev) =>
                              prev.includes(q.id) ? prev.filter((x) => x !== q.id) : [...prev, q.id],
                            )
                          }
                          className="mt-0.5 h-4 w-4 accent-[#0F766E]"
                        />
                        <span>
                          <strong className="text-[#0F766E]">#{q.item_number} [{q.domain}]</strong> {q.statement}
                          {q.is_critical === 1 && (
                            <span className="ml-1.5 font-semibold text-[#DC2626]">(Krisis)</span>
                          )}
                        </span>
                      </label>
                    );
                  })}
                </div>

                <button type="submit" disabled={!manualStudentId || savingAkpd} className={`${btnPrimary} w-full`}>
                  <Save className="h-4 w-4" aria-hidden="true" />
                  <span>{savingAkpd ? 'Menyimpan...' : `Simpan AKPD (${manualChecked.length} butir)`}</span>
                </button>
              </form>
            </Card>
          </div>
        </div>
      )}

      {/* ==================== TAB 3.2: SOSIOMETRI & SOSIOGRAM ==================== */}
      {tab === 'sosiometri' && (
        <div className="space-y-6">
          <Card className="p-5">
            <h2 className="text-base font-semibold text-[#0F172A]">Buat Sesi Sosiometri Kelas Baru (Khusus 1 Kelas)</h2>
            <p className="mt-0.5 text-xs text-[#475569]">
              Sosiometri wajib dilakukan per satu kelas agar siswa saling mengenal teman pilihannya secara valid.
            </p>
            <form onSubmit={handleCreateSociometry} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                <div className="sm:col-span-3">
                  <label htmlFor="soc-class" className={labelCls}>Kelas Sasaran (Tunggal) *</label>
                  <select
                    id="soc-class"
                    className={inputCls}
                    value={socClass || classes[0] || ''}
                    onChange={(e) => setSocClass(e.target.value)}
                  >
                    {classes.length === 0 && <option value="">Belum ada kelas</option>}
                    {classes.map((c) => (
                      <option key={c} value={c}>
                        Kelas {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-3">
                  <label htmlFor="soc-preset" className={labelCls}>Preset Pertanyaan Positif</label>
                  <select
                    id="soc-preset"
                    className={inputCls}
                    value=""
                    onChange={(e) => {
                      if (e.target.value) setSocCriteria(e.target.value);
                    }}
                  >
                    <option value="">-- Pilih contoh preset --</option>
                    {SOCIOMETRY_CRITERIA_PRESETS.map((p, idx) => (
                      <option key={idx} value={p}>
                        Preset #{idx + 1}: {p.slice(0, 42)}...
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="soc-max" className={labelCls}>Batas Pilihan Positif</label>
                  <select
                    id="soc-max"
                    className={inputCls}
                    value={socMaxChoices}
                    onChange={(e) => setSocMaxChoices(Number(e.target.value))}
                  >
                    <option value={1}>1 teman</option>
                    <option value={2}>2 teman</option>
                    <option value={3}>3 teman</option>
                  </select>
                </div>
                  <div className="sm:col-span-3">
                  <label htmlFor="soc-weight" className={labelCls}>Metode Pembobotan</label>
                  <select
                    id="soc-weight"
                    className={inputCls}
                    value={socWeightMode}
                    onChange={(e) => setSocWeightMode(e.target.value as 'equal' | 'rank')}
                  >
                    <option value="equal">Bobot Sama (1 poin)</option>
                    <option value="rank">Ranking (#1=3, #2=2, #3=1)</option>
                  </select>
                </div>
                <div className="sm:col-span-6">
                  <label htmlFor="soc-title" className={labelCls}>Judul Sesi Sosiometri</label>
                  <input
                    id="soc-title"
                    className={inputCls}
                    value={socTitle}
                    onChange={(e) => setSocTitle(e.target.value)}
                    placeholder="Misal: Pemetaan Teman Belajar Kelompok"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label htmlFor="soc-date" className={labelCls}>Tanggal Sesi</label>
                  <input
                    id="soc-date"
                    type="date"
                    className={inputCls}
                    value={socSessionDate}
                    onChange={(e) => setSocSessionDate(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="soc-criteria" className={labelCls}>Rumusan Pertanyaan Positif *</label>
                <input
                  id="soc-criteria"
                  required
                  className={inputCls}
                  value={socCriteria}
                  onChange={(e) => setSocCriteria(e.target.value)}
                />
              </div>

              <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
                <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#0F172A]">
                  <input
                    type="checkbox"
                    checked={socNegEnabled}
                    onChange={(e) => setSocNegEnabled(e.target.checked)}
                    className="h-4 w-4 accent-[#DC2626]"
                  />
                  <span>Aktifkan Pertanyaan Pilihan Negatif / Penolakan (Default: Nonaktif demi keamanan psikologis)</span>
                </label>

                {socNegEnabled && (
                  <div className="mt-3 space-y-3 border-t border-[#E2E8F0] pt-3">
                    <div className="flex items-start gap-2 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] p-2.5 text-xs text-[#92400E]">
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>
                        Pastikan siswa memahami bahwa pertanyaan negatif hanya dibaca Guru BK dan tidak pernah dibagikan di kelas.
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                      <div className="sm:col-span-9">
                        <label className={labelCls}>Rumusan Pertanyaan Negatif</label>
                        <input
                          className={inputCls}
                          value={socNegCriteria}
                          onChange={(e) => setSocNegCriteria(e.target.value)}
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <label className={labelCls}>Batas Maks Negatif</label>
                        <select
                          className={inputCls}
                          value={socMaxNegative}
                          onChange={(e) => setSocMaxNegative(Number(e.target.value))}
                        >
                          <option value={1}>1 teman</option>
                          <option value={2}>2 teman</option>
                        </select>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex justify-end">
                <button type="submit" className={btnPrimary}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Buat Sesi Sosiometri</span>
                </button>
              </div>
            </form>
          </Card>

          {sociometrySessions.length === 0 ? (
            <EmptyState
              icon={<Network className="h-6 w-6" />}
              title="Belum Ada Sesi Sosiometri"
              description="Buat sesi sosiometri per satu kelas di atas, lalu bagikan via QR Wi-Fi atau catat secara manual."
            />
          ) : (
            <div className="space-y-6">
              <Card className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <label htmlFor="soc-pick-session" className="text-xs font-semibold text-[#334155]">
                      Sesi Aktif:
                    </label>
                    <select
                      id="soc-pick-session"
                      className={`${inputCls} w-auto max-w-md`}
                      value={activeSession?.id ?? 0}
                      onChange={(e) => {
                        setActiveSessionId(Number(e.target.value));
                        setEditingChoices({});
                      }}
                    >
                      {sociometrySessions.map((s) => (
                        <option key={s.id} value={s.id}>
                          Kelas {s.class_name} ({s.academic_year}) — {s.criteria_question}
                        </option>
                      ))}
                    </select>
                    <SyncedNewBadge syncedAt={activeSession?.synced_at} />
                  </div>

                  {activeSession && (
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label="Pembobotan sesi aktif"
                        className={`${inputCls} w-auto text-xs`}
                        value={activeSession.weighting_mode ?? 'equal'}
                        onChange={async (e) => {
                          await updateSociometrySessionConfig(db, activeSession.id, {
                            criteria_question: activeSession.criteria_question,
                            max_choices: activeSession.max_choices,
                            weighting_mode: e.target.value as 'equal' | 'rank',
                            negative_enabled: activeSession.negative_enabled === 1,
                            negative_criteria: activeSession.negative_criteria ?? '',
                            max_negative: activeSession.max_negative ?? 1,
                          });
                          await onReload();
                        }}
                      >
                        <option value="equal">Bobot Sama (1)</option>
                        <option value="rank">Ranking 3-2-1</option>
                      </select>
                      <button type="button" onClick={() => setSocPrintOpen(true)} className={btnSecondary}>
                        <Printer className="h-4 w-4" aria-hidden="true" />
                        <span>Cetak Sosiometri</span>
                      </button>
                      <button type="button" onClick={() => openQrFor('SOSIOMETRI')} className={btnSecondary}>
                        <QrCode className="h-4 w-4" aria-hidden="true" />
                        <span>QR Sosiometri</span>
                      </button>
                      <button type="button" onClick={handleSaveSociometryChoices} className={btnPrimary}>
                        <Save className="h-4 w-4" aria-hidden="true" />
                        <span>Simpan Pilihan</span>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!window.confirm('Hapus sesi sosiometri ini?')) return;
                          await deleteSociometrySession(db, activeSession.id);
                          await onReload();
                        }}
                        aria-label="Hapus sesi sosiometri"
                        className={btnDanger}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>
              </Card>

              {activeSession && activeSocAnalysis && (
                <>
                  {socV2Analysis && (
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                      <Card className="p-4">
                        <p className="text-xs font-semibold text-[#0F766E]">
                          Siswa Populer (Star) • {socV2Analysis.stars.length}
                        </p>
                        <ul className="mt-2 space-y-1 text-xs text-[#0F172A]">
                          {socV2Analysis.stars.length === 0 ? (
                            <li className="text-[#64748B]">Belum ada responden.</li>
                          ) : (
                            socV2Analysis.stars.map((s) => (
                              <li key={s.studentId} className="flex justify-between">
                                <span className="font-medium">{s.fullName}</span>
                                <span className="font-bold text-[#0F766E] tabular-nums">{s.positiveReceived} pemilih (CSI {s.choiceStatusIndex})</span>
                              </li>
                            ))
                          )}
                        </ul>
                      </Card>
                      <Card className="border-amber-200 bg-amber-50/40 p-4">
                        <p className="text-xs font-semibold text-[#B45309]">
                          Siswa Terisolir (Isolate — 0 Pilihan +) • {socV2Analysis.isolates.length}
                        </p>
                        <p className="mt-0.5 text-[11px] text-[#92400E]">
                          Prioritas pemantauan preventif potensi perundungan &amp; isolasi sosial.
                        </p>
                        <ul className="mt-2 space-y-1 text-xs text-[#0F172A]">
                          {socV2Analysis.isolates.length === 0 ? (
                            <li className="text-[#047857]">Semua siswa mendapat minimal 1 pilihan positif.</li>
                          ) : (
                            socV2Analysis.isolates.map((s) => (
                              <li key={s.studentId} className="flex justify-between">
                                <span className="font-medium">{s.fullName}</span>
                                <StatusBadge tone="warning">{s.category}</StatusBadge>
                              </li>
                            ))
                          )}
                        </ul>
                      </Card>
                      <Card className="p-4">
                        <p className="text-xs font-semibold text-[#0F172A]">
                          Pasangan Saling Pilih (Mutual Pair) • {socV2Analysis.mutualPairs.length}
                        </p>
                        <ul className="mt-2 space-y-1 text-xs text-[#334155]">
                          {socV2Analysis.mutualPairs.length === 0 ? (
                            <li className="text-[#64748B]">Belum terbentuk pasangan saling pilih.</li>
                          ) : (
                            socV2Analysis.mutualPairs.map((p) => (
                              <li key={`${p.studentAId}-${p.studentBId}`}>
                                {p.studentAName} &harr; {p.studentBName}
                              </li>
                            ))
                          )}
                        </ul>
                      </Card>
                    </div>
                  )}

                  <Card className="p-5">
                    <h2 className="mb-3 text-base font-semibold text-[#0F172A]">
                      Target Sociogram & Analisis Jejaring — Kelas {activeSession.class_name}
                    </h2>
                    <SociogramGraph analysis={activeSocAnalysis} />
                  </Card>

                  <Card className="p-5">
                    <h2 className="mb-1 text-base font-semibold text-[#0F172A]">
                      Input / Koreksi Pilihan Siswa — Kelas {activeSession.class_name} (Maks {activeSession.max_choices} positif
                      {activeSession.negative_enabled === 1 ? `, maks ${activeSession.max_negative ?? 1} negatif` : ''})
                    </h2>
                    <p className="mb-4 text-xs text-[#475569]">
                      Klik nama teman untuk memilih (+) secara berurutan (#1, #2, #3). Siswa yang belum mengisi tetap dapat menjadi sasaran pilihan teman lainnya.
                    </p>
                    <div className="space-y-3">
                      {activeSocStudents.map((st) => {
                        const ch = getChoiceForStudent(st.id);
                        const peers = activeSocStudents.filter((p) => p.id !== st.id);
                        const negAllowed = activeSession.negative_enabled === 1;
                        return (
                          <div key={st.id} className="rounded-xl border border-[#E2E8F0] p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="text-sm font-semibold text-[#0F172A]">
                                {formatStudentOptionLabel(st, duplicateNameClassSet, { includeClass: false })}
                              </p>
                              {ch.chosen.length === 0 && ch.rejected.length === 0 && (
                                <span className="text-[11px] font-medium text-[#D97706]">Belum mengisi</span>
                              )}
                            </div>
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {peers.map((peer) => {
                                const rankIdx = ch.chosen.indexOf(peer.id);
                                const isPos = rankIdx >= 0;
                                const isNeg = negAllowed && ch.rejected.includes(peer.id);
                                const isPeerDup = duplicateNameClassSet.has(
                                  `${normalizeStudentNameToken(peer.full_name)}|${normalizeClassToken(peer.class_name)}`,
                                );
                                const peerTag = isPeerDup
                                  ? peer.nisn?.trim()
                                    ? ` (${peer.nisn.trim().slice(-4)})`
                                    : peer.nis?.trim()
                                      ? ` (${peer.nis.trim().slice(-4)})`
                                      : ` (#${peer.id})`
                                  : '';
                                return (
                                  <div key={peer.id} className="inline-flex items-center overflow-hidden rounded-lg border border-[#CBD5E1] text-xs">
                                    <button
                                      type="button"
                                      onClick={() => toggleSocTarget(st.id, peer.id, 'chosen')}
                                      className={`px-2 py-1 font-medium transition ${
                                        isPos
                                          ? 'bg-[#0F766E] text-white'
                                          : 'bg-white text-[#334155] hover:bg-slate-50'
                                      }`}
                                      title={`Pilih ${formatStudentOptionLabel(peer, duplicateNameClassSet, { includeClass: false })} (+)`}
                                    >
                                      {isPos ? `#${rankIdx + 1} ` : '+ '}
                                      {peer.full_name.split(' ')[0]}
                                      {peerTag}
                                    </button>
                                    {negAllowed && (
                                      <button
                                        type="button"
                                        onClick={() => toggleSocTarget(st.id, peer.id, 'rejected')}
                                        aria-label={`Tandai penolakan ke ${peer.full_name}`}
                                        title="Pilihan negatif (-)"
                                        className={`border-l border-[#CBD5E1] px-1.5 py-1 font-bold transition ${
                                          isNeg
                                            ? 'bg-[#DC2626] text-white'
                                            : 'bg-slate-50 text-[#64748B] hover:bg-red-50 hover:text-[#DC2626]'
                                        }`}
                                      >
                                        −
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                              <input
                                className={`${inputCls} py-1 text-xs`}
                                value={ch.positiveReason}
                                placeholder="Alasan singkat pilihan positif (opsional)..."
                                onChange={(e) => {
                                  const cur = getChoiceForStudent(st.id);
                                  setEditingChoices((prev) => ({
                                    ...prev,
                                    [st.id]: { ...cur, positiveReason: e.target.value },
                                  }));
                                }}
                              />
                              {negAllowed && (
                                <input
                                  className={`${inputCls} py-1 text-xs`}
                                  value={ch.negativeReason}
                                  placeholder="Alasan singkat pilihan negatif (opsional)..."
                                  onChange={(e) => {
                                    const cur = getChoiceForStudent(st.id);
                                    setEditingChoices((prev) => ({
                                      ...prev,
                                      [st.id]: { ...cur, negativeReason: e.target.value },
                                    }));
                                  }}
                                />
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </Card>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 3.3 – 3.6: BYOI & LJD (VAK, RIASEC, DCM, AUM PTSDL) ==================== */}
      {(tab === 'vak' || tab === 'riasec' || tab === 'dcm' || tab === 'aum_ptsdl') && (
        <ByoiInstrumentPanel
          db={db}
          instrumentType={
            tab === 'vak'
              ? 'VAK'
              : tab === 'riasec'
                ? 'RIASEC'
                : tab === 'dcm'
                  ? 'DCM'
                  : 'AUM_PTSDL'
          }
          students={activeStudents}
          customInstruments={customInstruments}
          customItems={customInstrumentItems}
          otherAssessments={otherAssessments}
          onOpenQr={(type) => openQrFor(type)}
          onReload={onReload}
          notify={notify}
        />
      )}
      <Modal
        open={socPrintOpen && Boolean(socV2Analysis)}
        onClose={() => setSocPrintOpen(false)}
        title="Pratinjau Cetak — Laporan Analisis Sosiometri"
        maxWidthClass="max-w-4xl"
      >
        {socV2Analysis && (
          <div className="space-y-4">
            <div className="flex justify-end print:hidden">
              <button type="button" onClick={() => window.print()} className={btnPrimary}>
                <Printer className="h-4 w-4" aria-hidden="true" />
                <span>Cetak / Simpan PDF</span>
              </button>
            </div>
            <article className="rounded-xl border border-[#CBD5E1] bg-white p-6 text-xs text-[#0F172A] print:border-0 print:p-0">
              <PrintLetterhead settings={settings} compact />
              <div className="mb-3 text-center">
                <h1 className="text-sm font-bold uppercase underline">LAPORAN HASIL SOSIOMETRI KELAS {socV2Analysis.className}</h1>
                <p className="text-[11px] text-[#475569]">
                  {socV2Analysis.title} • Kriteria: {socV2Analysis.criterion} • TA {socV2Analysis.academicYear}
                </p>
              </div>
              {socV2Analysis.hasNegativeChoices && (
                <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-900">
                  <strong>PERINGATAN KERAHASIAAN BK:</strong> Dokumen ini memuat indeks pilihan negatif/penolakan yang bersifat rahasia jabatan Guru BK dan tidak untuk dipublikasikan kepada peserta didik.
                </div>
              )}
              <table className="mb-4 w-full border-collapse border border-[#334155] text-[11px]">
                <thead className="bg-[#F8FAFC]">
                  <tr>
                    <th className="border border-[#334155] p-1.5 text-left">Nama Siswa</th>
                    <th className="border border-[#334155] p-1.5 text-right">Pilihan (+)</th>
                    {socV2Analysis.hasNegativeChoices && (
                      <th className="border border-[#334155] p-1.5 text-right">Pilihan (−) Rahasia</th>
                    )}
                    <th className="border border-[#334155] p-1.5 text-right">Indeks Status (CSI)</th>
                    <th className="border border-[#334155] p-1.5 text-left">Kategori Sosiometri</th>
                  </tr>
                </thead>
                <tbody>
                  {socV2Analysis.studentScores.map((row) => (
                    <tr key={row.studentId}>
                      <td className="border border-[#334155] p-1.5 font-medium">{row.fullName}</td>
                      <td className="border border-[#334155] p-1.5 text-right tabular-nums">{row.positiveReceived}</td>
                      {socV2Analysis.hasNegativeChoices && (
                        <td className="border border-[#334155] p-1.5 text-right tabular-nums">{row.negativeReceived}</td>
                      )}
                      <td className="border border-[#334155] p-1.5 text-right tabular-nums">{row.choiceStatusIndex.toFixed(3)}</td>
                      <td className="border border-[#334155] p-1.5">{row.category}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-[11px]">
                <strong>Pasangan Saling Pilih (Mutual Pair):</strong>{' '}
                {socV2Analysis.mutualPairs.length === 0
                  ? 'Tidak ada.'
                  : socV2Analysis.mutualPairs.map((p) => `${p.studentAName} ↔ ${p.studentBName}`).join('; ')}
              </p>
            </article>
          </div>
        )}
      </Modal>
    </div>
  );
}
