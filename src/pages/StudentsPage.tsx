import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Briefcase,
  Copy,
  Download,
  Eye,
  GraduationCap,
  KeyRound,
  MessageCircle,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  Users,
  Wifi,
} from 'lucide-react';
import { PrintLetterhead } from '../components/PrintLetterhead';
import type { LanSessionStatus } from '../components/LanQrModal';
import {
  AlumniRestoreModal,
  CohortGraduateConfirmModal,
  DapodikImportPreviewModal,
  PromotionWizardModal,
} from '../components/StudentPromotionAndImportModals';
import { StudentProfile360Modal, type Profile360Tab } from '../components/StudentProfile360Modal';
import { ParentPortalCardsPanel } from '../components/ParentPortalCardsPanel';
import { WifiSyncModal } from '../components/WifiSyncModal';
import { WHATSAPP_TEMPLATES } from '../data/bkInstruments';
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
  buildDapodikImportPreview,
  deleteStudent,
  getAlumniRestorePreview,
  getAlumniTracerSummary,
  getStudent360Detail,
  graduateCohortStudents,
  listAlumniTracer,
  listPromotionBatches,
  promoteAndGraduateStudents,
  restoreAlumniStudents,
  rollbackPromotionBatch,
  saveAlumniTracer,
  saveStudent,
  updateConfirmStudentDeletePref,
  updateStudentInterventionStatus,
  upsertStudentsDapodik,
} from '../db/queries';
import {
  INTERVENTION_STATUS_OPTIONS,
  STUDENT_CONDITION_FILTERS,
  buildDuplicateNameClassSet,
  buildWhatsAppUrl,
  composeBirthPlaceDate,
  countStudentConditionFilters,
  fillWhatsAppTemplate,
  formatStudentReportWhatsApp,
  getVisibleStudentBadges,
  inferCohortYear,
  isStudentActive,
  matchesStudentConditionFilters,
  normalizeClassToken,
  normalizeStudentNameToken,
  resolvePrimaryParentContact,
  splitBirthPlaceDate,
  type StudentConditionFilterKey,
} from '../lib/bkLogic';
import type { DapodikParsePreviewResult } from '../lib/excel';
import { openExternalUrl, pickAndReadBinaryFile, saveBinaryFile } from '../lib/files';
import type {
  AkpdQuestionRow,
  AlumniRestorePreviewItem,
  AlumniTracerRow,
  AlumniTracerStatus,
  AlumniTracerSummary,
  EarlyWarningItem,
  NavKey,
  RestoreAlumniItemInput,
  SchoolSettings,
  Student,
  Student360Detail,
  StudentInterventionStatus,
  StudentPromotionBatch,
} from '../types/models';

const EMPTY_FORM: Omit<Student, 'id' | 'created_at' | 'updated_at'> = {
  nisn: '',
  nis: '',
  full_name: '',
  gender: 'L',
  class_name: '',
  grade_level: '',
  cohort_year: '',
  birth_place_date: '',
  birth_place: '',
  birth_date: '',
  address: '',
  parent_name: '',
  parent_phone: '',
  father_or_guardian_name: '',
  mother_name: '',
  father_or_guardian_wa: '',
  mother_wa: '',
  parent_status: '',
  living_with: '',
  family_condition: '',
  is_kip: 0,
  risk_flag: 0,
  status: 'active',
  graduation_year: null,
};

function resolveStudentCohort(student: Pick<Student, 'cohort_year' | 'grade_level' | 'class_name'>): string {
  const raw = (student.cohort_year ?? '').trim();
  return raw || inferCohortYear(student.grade_level, student.class_name);
}

function resolveStudentGradYear(student: Pick<Student, 'graduation_year' | 'cohort_year' | 'grade_level' | 'class_name'>): string {
  const gy = (student.graduation_year ?? '').trim();
  return gy || resolveStudentCohort(student);
}

export function StudentsPage({
  db,
  settings,
  students,
  questions,
  academicYear,
  activeCounselorId = null,
  isDemoMode = false,
  onChangeAcademicYear,
  warnings,
  lanStatus,
  onLanStatusChange,
  selectedStudentId,
  onClearSelectedStudent,
  onNavigate,
  onReload,
  notify,
}: {
  db: SqlExecutor;
  settings: SchoolSettings;
  students: Student[];
  questions: AkpdQuestionRow[];
  academicYear: string;
  activeCounselorId?: string | null;
  isDemoMode?: boolean;
  onChangeAcademicYear?: (year: string) => Promise<void>;
  warnings: EarlyWarningItem[];
  lanStatus: LanSessionStatus;
  onLanStatusChange: (status: LanSessionStatus) => void;
  selectedStudentId: number | null;
  onClearSelectedStudent: () => void;
  onNavigate: (tab: NavKey) => void;
  onReload: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [cohortView, setCohortView] = useState<'active' | 'history' | 'portal_wali'>('active');
  const [portalStudentId, setPortalStudentId] = useState<number | null>(null);
  const [cohortFilter, setCohortFilter] = useState('ALL');
  const [classFilter, setClassFilter] = useState('ALL');
  const [onlyEws, setOnlyEws] = useState(false);
  const [conditionFilters, setConditionFilters] = useState<StudentConditionFilterKey[]>([]);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | undefined>(undefined);
  const [form, setForm] = useState<Omit<Student, 'id' | 'created_at' | 'updated_at'>>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const [detail360, setDetail360] = useState<Student360Detail | null>(null);
  const [detailTab, setDetailTab] = useState<Profile360Tab>('ringkasan');
  const [savingIntervention, setSavingIntervention] = useState(false);

  const [waStudent, setWaStudent] = useState<Student | null>(null);
  const [waTargetPhone, setWaTargetPhone] = useState('');
  const [waTargetName, setWaTargetName] = useState('');
  const [waTemplateId, setWaTemplateId] = useState(WHATSAPP_TEMPLATES[0].id);
  const [waDate, setWaDate] = useState('Senin, 1 Desember 2026');
  const [waTime, setWaTime] = useState('09.00');
  const [waText, setWaText] = useState('');
  const [waCustomReportMode, setWaCustomReportMode] = useState(false);

  const [deleteCandidate, setDeleteCandidate] = useState<Student | null>(null);
  const [dontAskDeleteAgain, setDontAskDeleteAgain] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [wifiSyncOpen, setWifiSyncOpen] = useState(false);
  const [promotionWizardOpen, setPromotionWizardOpen] = useState(false);
  const [promotionBatches, setPromotionBatches] = useState<StudentPromotionBatch[]>([]);
  const [cohortGraduateOpen, setCohortGraduateOpen] = useState(false);
  const [selectedAlumniIds, setSelectedAlumniIds] = useState<number[]>([]);
  const [alumniRestoreItems, setAlumniRestoreItems] = useState<AlumniRestorePreviewItem[] | null>(null);
  const [academicYearDraft, setAcademicYearDraft] = useState(academicYear);
  const [savingYear, setSavingYear] = useState(false);
  const [dapodikPreview, setDapodikPreview] = useState<{
    fileName: string;
    parseResult: DapodikParsePreviewResult;
  } | null>(null);
  const [importNotice, setImportNotice] = useState<{
    ambiguousCount: number;
    ambiguousRows: string[];
    duplicateNamesInFile: string[];
  } | null>(null);

  async function refreshPromotionBatches() {
    try {
      const list = await listPromotionBatches(db);
      setPromotionBatches(list);
    } catch {
      // Keep UI resilient on older browser mock DBs
    }
  }

  useEffect(() => {
    void refreshPromotionBatches();
  }, [db, students.length]);

  useEffect(() => {
    setAcademicYearDraft(academicYear);
  }, [academicYear]);

  const duplicateNameClassSet = useMemo(
    () => buildDuplicateNameClassSet(students),
    [students],
  );

  const warningByStudent = useMemo(
    () => new Map(warnings.map((w) => [w.student.id, w])),
    [warnings],
  );

  const isAlumniRecord = (s: Student) => {
    const st = (s.status ?? '').trim().toLowerCase();
    return st === 'alumni' || st === 'lulus' || st === 'pindah';
  };

  const viewStudents = useMemo(() => {
    return students.filter((s) =>
      cohortView === 'active' ? isStudentActive(s) : isAlumniRecord(s),
    );
  }, [students, cohortView]);

  const activeCount = useMemo(
    () => students.filter((s) => isStudentActive(s)).length,
    [students],
  );
  const historyCount = useMemo(
    () => students.filter((s) => isAlumniRecord(s)).length,
    [students],
  );

  const cohortStats = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of viewStudents) {
      const yr = cohortView === 'history' ? resolveStudentGradYear(s) : resolveStudentCohort(s);
      map.set(yr, (map.get(yr) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [viewStudents, cohortView]);

  const [tracerRows, setTracerRows] = useState<AlumniTracerRow[]>([]);
  const [tracerSummary, setTracerSummary] = useState<AlumniTracerSummary | null>(null);
  const [editingTracer, setEditingTracer] = useState<AlumniTracerRow | null>(null);
  const [tracerPrintOpen, setTracerPrintOpen] = useState(false);
  const [savingTracer, setSavingTracer] = useState(false);

  const alumniYearFilter = cohortView === 'history' && cohortFilter !== 'ALL' ? cohortFilter : null;

  useEffect(() => {
    if (cohortView !== 'history') return;
    let cancelled = false;
    Promise.all([
      listAlumniTracer(db, alumniYearFilter),
      getAlumniTracerSummary(db, alumniYearFilter),
    ])
      .then(([rows, sum]) => {
        if (!cancelled) {
          setTracerRows(rows);
          setTracerSummary(sum);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [db, cohortView, alumniYearFilter, students]);

  const tracerMap = useMemo(
    () => new Map(tracerRows.map((t) => [t.studentId, t])),
    [tracerRows],
  );

  async function handleSaveTracerSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingTracer) return;
    setSavingTracer(true);
    try {
      await saveAlumniTracer(db, {
        studentId: editingTracer.studentId,
        status: editingTracer.status,
        institutionName: editingTracer.institutionName,
        majorOrRole: editingTracer.majorOrRole,
        city: editingTracer.city,
        relevance: editingTracer.relevance,
        notes: editingTracer.notes,
      });
      const [rows, sum] = await Promise.all([
        listAlumniTracer(db, alumniYearFilter),
        getAlumniTracerSummary(db, alumniYearFilter),
      ]);
      setTracerRows(rows);
      setTracerSummary(sum);
      setEditingTracer(null);
      notify('success', `Tracer Study ${editingTracer.fullName} berhasil disimpan.`);
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menyimpan data Tracer Study.'));
    } finally {
      setSavingTracer(false);
    }
  }

  const activeClasses = useMemo(
    () =>
      Array.from(new Set(students.filter((s) => isStudentActive(s)).map((s) => s.class_name))).sort(
        (a, b) => a.localeCompare(b, 'id', { numeric: true }),
      ),
    [students],
  );

  const classes = useMemo(
    () =>
      Array.from(new Set(viewStudents.map((s) => s.class_name))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [viewStudents],
  );

  const baseScopedStudents = useMemo(() => {
    return viewStudents.filter((s) => {
      const groupYr = cohortView === 'history' ? resolveStudentGradYear(s) : resolveStudentCohort(s);
      if (cohortFilter !== 'ALL' && groupYr !== cohortFilter) return false;
      if (classFilter !== 'ALL' && s.class_name !== classFilter) return false;
      return true;
    });
  }, [viewStudents, cohortView, cohortFilter, classFilter]);

  const conditionCounts = useMemo(
    () => countStudentConditionFilters(baseScopedStudents),
    [baseScopedStudents],
  );

  const ewsScopedCount = useMemo(
    () => baseScopedStudents.filter((s) => warningByStudent.has(s.id)).length,
    [baseScopedStudents, warningByStudent],
  );

  const hasActiveFilters = Boolean(
    search.trim() ||
      cohortFilter !== 'ALL' ||
      classFilter !== 'ALL' ||
      onlyEws ||
      conditionFilters.length > 0,
  );

  function toggleConditionFilter(key: StudentConditionFilterKey) {
    setConditionFilters((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
    );
  }

  function resetAllFilters() {
    setSearch('');
    setCohortFilter('ALL');
    setClassFilter('ALL');
    setOnlyEws(false);
    setConditionFilters([]);
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return baseScopedStudents.filter((s) => {
      if (onlyEws && !warningByStudent.has(s.id)) return false;
      if (!matchesStudentConditionFilters(s, conditionFilters)) return false;
      if (!q) return true;
      const contact = resolvePrimaryParentContact(s);
      return (
        s.full_name.toLowerCase().includes(q) ||
        s.nisn.toLowerCase().includes(q) ||
        (s.nis ?? '').toLowerCase().includes(q) ||
        s.class_name.toLowerCase().includes(q) ||
        resolveStudentCohort(s).includes(q) ||
        (s.graduation_year ?? '').toLowerCase().includes(q) ||
        contact.fatherName.toLowerCase().includes(q) ||
        contact.motherName.toLowerCase().includes(q) ||
        s.parent_name.toLowerCase().includes(q)
      );
    });
  }, [baseScopedStudents, onlyEws, conditionFilters, search, warningByStudent]);

  const dapodikUpsertPreview = useMemo(() => {
    if (!dapodikPreview) return null;
    return buildDapodikImportPreview(students, dapodikPreview.parseResult.rows);
  }, [dapodikPreview, students]);

  useEffect(() => {
    setCohortFilter('ALL');
    setClassFilter('ALL');
    setSelectedAlumniIds([]);
  }, [cohortView]);

  useEffect(() => {
    if (selectedStudentId) {
      void openProfile360(selectedStudentId);
      onClearSelectedStudent();
    }
  }, [selectedStudentId]);

  useEffect(() => {
    if (!waStudent || waCustomReportMode) return;
    const tpl = WHATSAPP_TEMPLATES.find((t) => t.id === waTemplateId) ?? WHATSAPP_TEMPLATES[0];
    const contact = resolvePrimaryParentContact(waStudent);
    setWaText(
      fillWhatsAppTemplate(tpl.template, {
        nama_ortu: waTargetName || contact.primaryName || 'Orang Tua/Wali',
        nama_siswa: waStudent.full_name,
        kelas: waStudent.class_name,
        nama_sekolah: settings.school_name,
        hari_tanggal: waDate,
        jam: waTime,
      }),
    );
  }, [waStudent, waTargetName, waTemplateId, waDate, waTime, settings.school_name, waCustomReportMode]);

  const profileReqIdRef = useRef(0);

  async function openProfile360(studentId: number, initialTab: Profile360Tab = 'ringkasan') {
    const reqId = ++profileReqIdRef.current;
    try {
      const data = await getStudent360Detail(db, studentId);
      if (reqId !== profileReqIdRef.current) return;
      setDetailTab(initialTab);
      setDetail360(data);
    } catch (err) {
      if (reqId !== profileReqIdRef.current) return;
      notify('error', formatInvokeError(err, 'Gagal memuat Profil Siswa 360°.'));
    }
  }

  async function handleDownloadTemplate() {
    const { buildStudentTemplateXlsxBytes } = await import('../lib/excel');
    const bytes = await buildStudentTemplateXlsxBytes();
    const path = await saveBinaryFile('Template_Impor_Siswa_SI_Guru_BK.xlsx', bytes, {
      name: 'Excel Workbook',
      extensions: ['xlsx'],
    });
    if (path) notify('success', 'Template Excel berhasil diunduh.');
  }

  async function handleImportExcel() {
    try {
      const picked = await pickAndReadBinaryFile({
        name: 'Spreadsheet Dapodik / Excel',
        extensions: ['xlsx', 'xls', 'csv'],
      });
      if (!picked) return;
      const { parseDapodikStudentsWithPreview } = await import('../lib/excel');
      const parseResult = await parseDapodikStudentsWithPreview(picked.data);
      if (parseResult.rows.length === 0 && parseResult.skippedRows.length === 0) {
        notify('error', 'Tidak ditemukan kolom Nama & Rombel/Kelas yang valid di berkas tersebut.');
        return;
      }
      setDapodikPreview({
        fileName: picked.name || 'Data_Dapodik.xlsx',
        parseResult,
      });
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal membaca berkas Excel/CSV Dapodik.'));
    }
  }

  async function handleConfirmDapodikImport() {
    if (!dapodikPreview) return;
    try {
      const res = await upsertStudentsDapodik(db, dapodikPreview.parseResult.rows);
      setDapodikPreview(null);
      setImportNotice(null);
      await onReload();
      notify(
        'success',
        `Smart Impor Dapodik selesai: ${res.insertedCount} siswa baru ditambahkan, ${res.updatedCount} diperbarui via NISN.`,
      );
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menyimpan hasil impor Dapodik ke database.'));
    }
  }

  async function handleSaveAcademicYearInline(e: React.FormEvent) {
    e.preventDefault();
    const clean = academicYearDraft.trim();
    if (!clean || !onChangeAcademicYear) return;
    setSavingYear(true);
    try {
      await onChangeAcademicYear(clean);
      notify('success', `Tahun Pelajaran Aktif diperbarui ke ${clean}.`);
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal memperbarui Tahun Pelajaran Aktif.'));
    } finally {
      setSavingYear(false);
    }
  }

  async function handleChangeInterventionStatus(nextStatus: StudentInterventionStatus) {
    if (!detail360?.student) return;
    setSavingIntervention(true);
    try {
      const updatedAt = await updateStudentInterventionStatus(db, detail360.student.id, nextStatus);
      setDetail360((prev) =>
        prev?.student
          ? {
              ...prev,
              student: {
                ...prev.student,
                intervention_status: nextStatus,
                intervention_updated_at: updatedAt,
              },
            }
          : prev,
      );
      await onReload();
      const label =
        INTERVENTION_STATUS_OPTIONS.find((opt) => opt.value === nextStatus)?.label ??
        'Tidak Ada Intervensi';
      notify('success', `Status intervensi siswa diperbarui: ${label}.`);
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menyimpan status intervensi siswa.'));
    } finally {
      setSavingIntervention(false);
    }
  }

  async function handleSaveForm(e: React.FormEvent) {
    e.preventDefault();
    if (!form.full_name.trim() || !form.class_name.trim()) {
      notify('error', 'Nama Lengkap dan Kelas wajib diisi.');
      return;
    }
    setSaving(true);
    try {
      const fatherName = (form.father_or_guardian_name ?? '').trim();
      const motherName = (form.mother_name ?? '').trim();
      const fatherWa = (form.father_or_guardian_wa ?? '').trim();
      const motherWa = (form.mother_wa ?? '').trim();
      const payload: Omit<Student, 'id' | 'created_at' | 'updated_at'> & { id?: number } = {
        ...form,
        id: editingId,
        birth_place_date: composeBirthPlaceDate(form.birth_place, form.birth_date, form.birth_place_date),
        parent_name: fatherName || motherName || form.parent_name.trim(),
        parent_phone: fatherWa || motherWa || form.parent_phone.trim(),
      };
      await saveStudent(db, payload);
      await onReload();
      setFormOpen(false);
      notify('success', editingId ? 'Data siswa berhasil diperbarui.' : 'Siswa baru berhasil ditambahkan.');
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menyimpan data siswa (cek duplikat NISN).'));
    } finally {
      setSaving(false);
    }
  }

  async function executeDelete(student: Student, disableConfirmFuture = false) {
    setDeleting(true);
    try {
      if (disableConfirmFuture) {
        await updateConfirmStudentDeletePref(db, false);
      }
      await deleteStudent(db, student.id);
      setDeleteCandidate(null);
      setDontAskDeleteAgain(false);
      if (detail360?.student?.id === student.id) {
        setDetail360(null);
      }
      await onReload();
      notify('info', `Data siswa "${student.full_name}" telah dihapus.`);
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menghapus data siswa.'));
    } finally {
      setDeleting(false);
    }
  }

  function handleRequestDelete(student: Student) {
    if ((settings.confirm_student_delete ?? 1) === 0) {
      void executeDelete(student, false);
      return;
    }
    setDontAskDeleteAgain(false);
    setDeleteCandidate(student);
  }

  const cohortActiveStudents = useMemo(() => {
    if (cohortFilter === 'ALL') return [];
    return students.filter((s) => isStudentActive(s) && resolveStudentCohort(s) === cohortFilter);
  }, [students, cohortFilter]);

  async function handleConfirmCohortGraduate(graduationYear: string) {
    try {
      const res = await graduateCohortStudents(db, {
        cohortYear: cohortFilter,
        graduationYear,
        studentIds: cohortActiveStudents.map((s) => s.id),
      });
      setCohortGraduateOpen(false);
      await Promise.all([onReload(), refreshPromotionBatches()]);
      if (res.graduatedCount === 0) {
        notify('info', `Tidak ada siswa Angkatan ${cohortFilter} yang perlu diluluskan.`);
      } else {
        notify(
          'success',
          `${res.graduatedCount} siswa Angkatan ${cohortFilter} dipindahkan ke Alumni (snapshot rollback tersimpan).`,
        );
      }
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal meluluskan angkatan siswa.'));
    }
  }

  async function handleOpenAlumniRestore(studentIds: number[]) {
    if (studentIds.length === 0) return;
    try {
      const preview = await getAlumniRestorePreview(db, studentIds);
      setAlumniRestoreItems(preview);
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal memuat pratinjau pemulihan alumni.'));
    }
  }

  async function handleConfirmAlumniRestore(items: RestoreAlumniItemInput[]) {
    try {
      const res = await restoreAlumniStudents(db, items);
      setAlumniRestoreItems(null);
      setSelectedAlumniIds([]);
      await Promise.all([onReload(), refreshPromotionBatches()]);
      notify(
        'success',
        `${res.restoredCount} siswa berhasil dipulihkan ke kelas aktif dan ditandai untuk Pro Sync.`,
      );
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal memulihkan siswa dari alumni.'));
    }
  }

  async function handleRollbackBatch(batchId: string) {
    try {
      const res = await rollbackPromotionBatch(db, batchId);
      await Promise.all([onReload(), refreshPromotionBatches()]);
      notify(
        'success',
        `Rollback selesai: ${res.restoredCount} siswa dikembalikan ke kelas & status semula (TP ${res.restoredAcademicYear || academicYear}).`,
      );
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal melakukan rollback batch kenaikan kelas.'));
    }
  }

  function openWhatsAppComposer(student: Student, targetPhone?: string, targetName?: string) {
    const contact = resolvePrimaryParentContact(student);
    setWaCustomReportMode(false);
    setWaTargetPhone(targetPhone ?? contact.primaryPhone);
    setWaTargetName(targetName ?? contact.primaryName);
    setWaStudent(student);
  }

  async function handleDownloadStudentReportPdf(detail: Student360Detail) {
    if (!detail.student) return;
    const safeName = detail.student.full_name.replace(/[^a-zA-Z0-9_-]+/g, '_');
    const { buildStudentReportPdfBytes } = await import('../lib/exporters');
    const bytes = buildStudentReportPdfBytes(detail, settings, questions);
    const saved = await saveBinaryFile(`Laporan_BK_${safeName}.pdf`, bytes, {
      name: 'PDF Document',
      extensions: ['pdf'],
    });
    if (saved) notify('success', `Laporan PDF ${detail.student.full_name} berhasil diunduh.`);
  }

  function handleOpenWaReportFrom360(detail: Student360Detail) {
    if (!detail.student) return;
    const contact = resolvePrimaryParentContact(detail.student);
    const reportText = formatStudentReportWhatsApp(detail, settings, questions);
    setWaCustomReportMode(true);
    setWaTargetPhone(contact.primaryPhone);
    setWaTargetName(contact.primaryName);
    setWaStudent(detail.student);
    setWaText(reportText);
  }

  return (
    <div className="space-y-5">
      <div className="print:hidden">
        <SectionHeader
          title="Data Siswa Binaan & Profil 360°"
          subtitle="Modul 2 — Manajemen per Angkatan, Riwayat Alumni, Impor Dapodik/Excel, Laporan Siswa, & Sinkronisasi Wi-Fi."
          actions={
          <>
            <button
              type="button"
              onClick={() => {
                if (isDemoMode) {
                  notify('info', 'Mode Demo aktif: sinkronisasi Wi-Fi dinonaktifkan sementara.');
                  return;
                }
                setWifiSyncOpen(true);
              }}
              className={btnSecondary}
            >
              <Wifi className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              <span>Sinkronisasi Wi-Fi</span>
              {lanStatus.running && lanStatus.assessmentType === 'SYNC' && (
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setPromotionWizardOpen(true)}
              className={btnSecondary}
            >
              <GraduationCap className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              <span>Naik Kelas & Kelulusan</span>
            </button>
            <button type="button" onClick={handleDownloadTemplate} className={btnSecondary}>
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>Template Excel</span>
            </button>
            <button type="button" onClick={handleImportExcel} className={btnSecondary}>
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span>Impor Dapodik / Excel</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingId(undefined);
                setForm({ ...EMPTY_FORM, cohort_year: String(new Date().getFullYear()) });
                setFormOpen(true);
              }}
              className={btnPrimary}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Tambah Siswa</span>
            </button>
          </>
        }
      />
      </div>

      {/* Navigasi Siswa Aktif vs Alumni vs Kartu Akses Wali Murid + Pengaturan Tahun Pelajaran Aktif */}
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex flex-wrap rounded-xl border border-[#E2E8F0] bg-white p-1">
            <button
              type="button"
              onClick={() => {
                setPortalStudentId(null);
                setCohortView('active');
              }}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                cohortView === 'active'
                  ? 'bg-[#0F766E] text-white'
                  : 'text-[#475569] hover:bg-slate-100'
              }`}
            >
              <Users className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Siswa Aktif ({activeCount})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPortalStudentId(null);
                setCohortView('history');
              }}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                cohortView === 'history'
                  ? 'bg-[#0F766E] text-white'
                  : 'text-[#475569] hover:bg-slate-100'
              }`}
            >
              <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Alumni ({historyCount})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPortalStudentId(null);
                setCohortView('portal_wali');
              }}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                cohortView === 'portal_wali'
                  ? 'bg-[#0F766E] text-white'
                  : 'text-[#475569] hover:bg-slate-100'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Kartu Akses Wali Murid</span>
            </button>
          </div>

          {onChangeAcademicYear && (
            <form
              onSubmit={(e) => void handleSaveAcademicYearInline(e)}
              className="flex items-center gap-1.5 rounded-xl border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs"
            >
              <label htmlFor="students-academic-year" className="font-medium text-[#64748B]">
                Tahun Pelajaran:
              </label>
              <input
                id="students-academic-year"
                value={academicYearDraft}
                onChange={(e) => setAcademicYearDraft(e.target.value)}
                className="w-24 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 font-semibold text-[#0F172A] tabular-nums focus:border-[#0F766E] focus:outline-none"
                placeholder="2025/2026"
              />
              {academicYearDraft.trim() && academicYearDraft.trim() !== academicYear && (
                <button
                  type="submit"
                  disabled={savingYear}
                  className="rounded-md bg-[#0F766E] px-2 py-0.5 font-semibold text-white hover:bg-[#0D655E]"
                >
                  {savingYear ? '...' : 'Simpan'}
                </button>
              )}
            </form>
          )}
        </div>

        {cohortFilter !== 'ALL' && cohortView === 'active' && (
          <button
            type="button"
            disabled={cohortActiveStudents.length === 0}
            onClick={() => setCohortGraduateOpen(true)}
            className={btnSecondary}
          >
            <Archive className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
            <span>Luluskan Angkatan {cohortFilter}</span>
          </button>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {cohortView === 'history' && selectedAlumniIds.length > 0 && (
            <button
              type="button"
              onClick={() => void handleOpenAlumniRestore(selectedAlumniIds)}
              className={btnPrimary}
            >
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              <span>Pulihkan dari Alumni ({selectedAlumniIds.length})</span>
            </button>
          )}
          {cohortFilter !== 'ALL' && cohortView === 'history' && (
            <button
              type="button"
              disabled={filtered.length === 0}
              onClick={() => void handleOpenAlumniRestore(filtered.map((s) => s.id))}
              className={btnSecondary}
            >
              <RotateCcw className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              <span>Pulihkan Angkatan ({cohortFilter})</span>
            </button>
          )}
        </div>
      </div>

      {/* Ringkasan Tahun Lulus & Tracer Study Lulusan di Tab Alumni */}
      {cohortView === 'history' && (
        <div className="space-y-4">
          {tracerSummary && (
            <Card className="p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#0F172A]">
                    Rekapitulasi Tracer Study Lulusan {alumniYearFilter ? `Tahun Lulus ${alumniYearFilter}` : '(Semua Angkatan Alumni)'}
                  </h2>
                  <p className="text-xs text-[#64748B]">
                    Terdata {tracerSummary.trackedCount} dari {tracerSummary.totalAlumni} alumni.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setTracerPrintOpen(true)}
                  className={btnPrimary}
                >
                  <Printer className="h-4 w-4" aria-hidden="true" />
                  <span>Cetak Laporan Tracer Study</span>
                </button>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
                <div className="rounded-lg border border-teal-200 bg-teal-50/70 p-2.5">
                  <p className="text-[11px] font-medium text-[#0F766E]">Kuliah</p>
                  <p className="text-base font-bold text-[#0F172A] tabular-nums">{tracerSummary.kuliahPct}%</p>
                  <p className="text-[11px] text-[#475569] tabular-nums">{tracerSummary.kuliahCount} alumni</p>
                </div>
                <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-2.5">
                  <p className="text-[11px] font-medium text-blue-800">Bekerja</p>
                  <p className="text-base font-bold text-[#0F172A] tabular-nums">{tracerSummary.bekerjaPct}%</p>
                  <p className="text-[11px] text-[#475569] tabular-nums">{tracerSummary.bekerjaCount} alumni</p>
                </div>
                <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5">
                  <p className="text-[11px] font-medium text-amber-800">Wirausaha</p>
                  <p className="text-base font-bold text-[#0F172A] tabular-nums">{tracerSummary.wirausahaPct}%</p>
                  <p className="text-[11px] text-[#475569] tabular-nums">{tracerSummary.wirausahaCount} alumni</p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-2.5">
                  <p className="text-[11px] font-medium text-[#334155]">Kursus / Lainnya</p>
                  <p className="text-base font-bold text-[#0F172A] tabular-nums">{tracerSummary.kursusPct}%</p>
                  <p className="text-[11px] text-[#475569] tabular-nums">{tracerSummary.kursusCount} alumni</p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                  <p className="text-[11px] font-medium text-[#64748B]">Belum Terdata</p>
                  <p className="text-base font-bold text-[#0F172A] tabular-nums">{tracerSummary.belumTerdataPct}%</p>
                  <p className="text-[11px] text-[#475569] tabular-nums">{tracerSummary.belumTerdataCount} alumni</p>
                </div>
              </div>
            </Card>
          )}
          {cohortStats.length > 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {cohortStats.map(([yr, cnt]) => (
                <Card key={yr} className="flex items-center justify-between gap-3 p-3.5">
                  <div>
                    <p className="text-xs font-medium text-[#64748B]">Arsip Alumni</p>
                    <p className="text-base font-bold text-[#0F172A]">Tahun Lulus {yr}</p>
                    <p className="text-xs text-[#475569]">{cnt} alumni (riwayat layanan utuh)</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCohortFilter((prev) => (prev === yr ? 'ALL' : yr))}
                    className={cohortFilter === yr ? btnPrimary : btnSecondary}
                  >
                    {cohortFilter === yr ? 'Semua' : 'Lihat'}
                  </button>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {cohortView === 'portal_wali' ? (
        <ParentPortalCardsPanel
          settings={settings}
          academicYear={academicYear}
          activeCounselorId={activeCounselorId}
          classOptions={activeClasses}
          isDemoMode={isDemoMode}
          initialStudentId={portalStudentId}
          onClearInitialStudentId={() => setPortalStudentId(null)}
          onReload={onReload}
          notify={notify}
        />
      ) : (
        <>
          <Card className="p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#64748B]"
              aria-hidden="true"
            />
            <input
              aria-label="Cari siswa"
              className={`${inputCls} pl-9`}
              placeholder="Cari nama, NISN, kelas, angkatan, atau nama orang tua..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <select
            aria-label={cohortView === 'history' ? 'Filter tahun lulus' : 'Filter angkatan'}
            className={`${inputCls} w-auto min-w-[165px]`}
            value={cohortFilter}
            onChange={(e) => setCohortFilter(e.target.value)}
          >
            <option value="ALL">
              {cohortView === 'history'
                ? `Semua Tahun Lulus (${viewStudents.length})`
                : `Semua Angkatan (${viewStudents.length})`}
            </option>
            {cohortStats.map(([yr, cnt]) => (
              <option key={yr} value={yr}>
                {cohortView === 'history' ? `Lulus ${yr} (${cnt})` : `Angkatan ${yr} (${cnt})`}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter kelas"
            className={`${inputCls} w-auto min-w-[150px]`}
            value={classFilter}
            onChange={(e) => setClassFilter(e.target.value)}
          >
            <option value="ALL">Semua Kelas ({viewStudents.length})</option>
            {classes.map((cls) => (
              <option key={cls} value={cls}>
                Kelas {cls}
              </option>
            ))}
          </select>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter cepat kondisi siswa">
            <button
              type="button"
              aria-pressed={onlyEws}
              onClick={() => setOnlyEws((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none ${
                onlyEws
                  ? 'border-[#FECACA] bg-[#FEF2F2] font-semibold text-[#B91C1C] ring-1 ring-[#DC2626]'
                  : 'border-[#CBD5E1] bg-white text-[#334155] hover:bg-slate-50'
              }`}
            >
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="tabular-nums">Early Warning ({ewsScopedCount})</span>
            </button>

            {STUDENT_CONDITION_FILTERS.map((chip) => {
              const active = conditionFilters.includes(chip.key);
              const count = conditionCounts[chip.key];
              return (
                <button
                  key={chip.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleConditionFilter(chip.key)}
                  className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs transition focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none ${
                    active
                      ? 'border-[#0F766E] bg-[#F0FDFA] font-semibold text-[#0F766E] ring-1 ring-[#0F766E]'
                      : 'border-[#CBD5E1] bg-white font-medium text-[#334155] hover:bg-slate-50'
                  }`}
                >
                  <span className="tabular-nums">
                    {chip.label} ({count})
                  </span>
                </button>
              );
            })}
          </div>

          {hasActiveFilters && (
            <div className="flex items-center gap-2.5">
              <span className="text-xs text-[#475569] tabular-nums">
                Menampilkan {filtered.length} dari {viewStudents.length} siswa
              </span>
              <button
                type="button"
                onClick={resetAllFilters}
                className="inline-flex items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-medium text-[#334155] transition hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                <span>Reset Filter</span>
              </button>
            </div>
          )}
        </div>
      </Card>

      {importNotice && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="font-semibold">Peringatan Identitas Siswa Saat Impor</p>
              {importNotice.duplicateNamesInFile.length > 0 && (
                <p>
                  Ditemukan nama + kelas sama dalam berkas ({importNotice.duplicateNamesInFile.slice(0, 5).join(', ')}
                  {importNotice.duplicateNamesInFile.length > 5 ? ', ...' : ''}) — sistem memisahkan lewat NISN/NIS.
                </p>
              )}
              {importNotice.ambiguousCount > 0 && (
                <p>
                  {importNotice.ambiguousCount} baris dilewati agar tidak menimpa siswa lain karena nama+kelas sama tanpa NISN/NIS:{' '}
                  {importNotice.ambiguousRows.slice(0, 5).join(', ')}
                  {importNotice.ambiguousRows.length > 5 ? ', ...' : ''}.
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setImportNotice(null)}
              className="shrink-0 font-semibold text-amber-800 hover:underline"
            >
              Tutup
            </button>
          </div>
        </div>
      )}

      {filtered.length === 0 ? (
        <EmptyState
          icon={<Users className="h-6 w-6" />}
          title={
            hasActiveFilters
              ? 'Tidak Ada Siswa yang Cocok dengan Filter'
              : cohortView === 'history'
                ? 'Belum Ada Siswa di Riwayat Angkatan'
                : 'Belum Ada Data Siswa yang Ditampilkan'
          }
          description={
            hasActiveFilters
              ? 'Coba ubah atau reset filter kondisi, kelas, angkatan, atau kata kunci pencarian.'
              : cohortView === 'history'
                ? 'Arsip siswa yang telah lulus atau pindah akan muncul di sini, terpisah dari angkatan aktif.'
                : 'Tambahkan siswa secara manual atau impor daftar siswa sekaligus dari file Excel/CSV Dapodik.'
          }
          action={
            hasActiveFilters ? (
              <button type="button" onClick={resetAllFilters} className={btnSecondary}>
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                <span>Reset Filter</span>
              </button>
            ) : cohortView === 'active' ? (
              <button type="button" onClick={handleImportExcel} className={btnPrimary}>
                Impor Excel / Dapodik
              </button>
            ) : undefined
          }
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-semibold text-[#475569]">
                <tr>
                  {cohortView === 'history' && (
                    <th className="w-10 px-3 py-3">
                      <input
                        type="checkbox"
                        aria-label="Pilih semua alumni yang ditampilkan"
                        checked={
                          filtered.length > 0 &&
                          filtered.every((s) => selectedAlumniIds.includes(s.id))
                        }
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedAlumniIds(filtered.map((s) => s.id));
                          } else {
                            setSelectedAlumniIds([]);
                          }
                        }}
                        className="h-4 w-4 accent-[#0F766E]"
                      />
                    </th>
                  )}
                  <th className="px-4 py-3">Siswa & NISN</th>
                  <th className="px-4 py-3">Kelas & Angkatan</th>
                  <th className="px-4 py-3">Orang Tua & WA</th>
                  <th className="px-4 py-3">Status & EWS</th>
                  <th className="px-4 py-3 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {filtered.map((s) => {
                  const warn = warningByStudent.get(s.id);
                  const cohort = resolveStudentCohort(s);
                  const contact = resolvePrimaryParentContact(s);
                  const isDupTwin = duplicateNameClassSet.has(
                    `${normalizeStudentNameToken(s.full_name)}|${normalizeClassToken(s.class_name)}`,
                  );
                  const isAlumniChecked = selectedAlumniIds.includes(s.id);
                  return (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      {cohortView === 'history' && (
                        <td className="px-3 py-3">
                          <input
                            type="checkbox"
                            aria-label={`Pilih ${s.full_name}`}
                            checked={isAlumniChecked}
                            onChange={(e) => {
                              setSelectedAlumniIds((prev) =>
                                e.target.checked
                                  ? [...prev, s.id]
                                  : prev.filter((id) => id !== s.id),
                              );
                            }}
                            className="h-4 w-4 accent-[#0F766E]"
                          />
                        </td>
                      )}
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="font-semibold text-[#0F172A]">{s.full_name}</p>
                          <SyncedNewBadge syncedAt={s.synced_at} />
                          {isDupTwin && (
                            <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                              Nama kembar
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[#64748B] tabular-nums">
                          {s.nisn ? `NISN ${s.nisn}` : 'Tanpa NISN'}
                          {s.nis ? ` • NIS ${s.nis}` : ''}
                          {isDupTwin && !s.nisn && !s.nis ? ` • ID #${s.id}` : ''}
                          {' '}• {s.gender === 'P' ? 'Perempuan' : 'Laki-laki'}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-[#0F172A]">
                            {s.class_name}
                          </span>
                          <span className="rounded-md border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-[#0F766E]">
                            Angkatan {cohort}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <p className="text-xs font-medium text-[#0F172A]">{contact.primaryName || '-'}</p>
                        <p className="text-xs text-[#475569] tabular-nums">{contact.primaryPhone || 'Belum ada nomor'}</p>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1.5">
                          {getVisibleStudentBadges(s, warn, conditionFilters).map((badge) => (
                            <StatusBadge
                              key={`${badge.kind}-${badge.label}`}
                              tone={badge.tone}
                              icon={badge.kind === 'ews' ? <AlertTriangle className="h-3 w-3" /> : undefined}
                            >
                              {badge.label}
                            </StatusBadge>
                          ))}
                        </div>
                        {cohortView === 'history' && (
                          <p className="mt-1 text-[11px] font-medium text-[#0F766E]">
                            Tracer: {tracerMap.get(String(s.id))?.status ?? 'belum_terdata'}
                            {tracerMap.get(String(s.id))?.institutionName
                              ? ` — ${tracerMap.get(String(s.id))?.institutionName}`
                              : ''}
                          </p>
                        )}
                        {warn && (
                          <p className="mt-1 max-w-xs text-[11px] text-[#B91C1C]">
                            {warn.reasons[0]}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex justify-end gap-1.5">
                          {cohortView === 'history' && (
                            <button
                              type="button"
                              onClick={() => void handleOpenAlumniRestore([s.id])}
                              className={`${btnSecondary} px-2.5 py-1.5 text-xs text-[#0F766E]`}
                              title="Pulihkan siswa dari Alumni ke kelas aktif"
                            >
                              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Pulihkan</span>
                            </button>
                          )}
                          {cohortView === 'history' && (
                            <button
                              type="button"
                              onClick={() => {
                                const cur = tracerMap.get(String(s.id));
                                setEditingTracer(
                                  cur ?? {
                                    studentId: String(s.id),
                                    fullName: s.full_name,
                                    nisn: s.nisn,
                                    className: s.class_name,
                                    graduationYear: resolveStudentGradYear(s),
                                    status: 'kuliah',
                                    institutionName: '',
                                    majorOrRole: '',
                                    city: '',
                                    relevance: 'sesuai',
                                    notes: '',
                                    updatedAt: '',
                                  },
                                );
                              }}
                              className={`${btnSecondary} px-2.5 py-1.5 text-xs text-[#0F766E]`}
                              title="Isi / Edit Data Tracer Study"
                            >
                              <Briefcase className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Tracer</span>
                            </button>
                          )}
                          {cohortView === 'active' && (
                            <button
                              type="button"
                              onClick={() => {
                                setPortalStudentId(s.id);
                                setCohortView('portal_wali');
                              }}
                              className={`${btnSecondary} px-2.5 py-1.5 text-xs text-[#0F766E]`}
                              aria-label={`Kartu Akses Wali Murid ${s.full_name}`}
                              title="Kartu Akses Portal Wali Murid"
                            >
                              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void openProfile360(s.id)}
                            className={`${btnSecondary} px-2.5 py-1.5 text-xs`}
                            title="Buka Profil Siswa 360°"
                          >
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>360°</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openWhatsAppComposer(s)}
                            className={`${btnSecondary} px-2.5 py-1.5 text-xs text-[#047857]`}
                            aria-label={`Kirim WhatsApp ke orang tua ${s.full_name}`}
                            title="WhatsApp Orang Tua"
                          >
                            <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const split =
                                !(s.birth_place ?? '').trim() && !(s.birth_date ?? '').trim()
                                  ? splitBirthPlaceDate(s.birth_place_date)
                                  : null;
                              const contactInfo = resolvePrimaryParentContact(s);
                              setEditingId(s.id);
                              setForm({
                                nisn: s.nisn,
                                nis: s.nis ?? '',
                                full_name: s.full_name,
                                gender: s.gender,
                                class_name: s.class_name,
                                grade_level: s.grade_level,
                                cohort_year: resolveStudentCohort(s),
                                birth_place_date: s.birth_place_date,
                                birth_place: (s.birth_place ?? '').trim() || split?.birthPlace || '',
                                birth_date: (s.birth_date ?? '').trim() || split?.birthDate || '',
                                address: s.address,
                                parent_name: s.parent_name,
                                parent_phone: s.parent_phone,
                                father_or_guardian_name: contactInfo.fatherName,
                                mother_name: contactInfo.motherName,
                                father_or_guardian_wa: contactInfo.fatherWa,
                                mother_wa: contactInfo.motherWa,
                                parent_status: s.parent_status ?? '',
                                living_with: s.living_with ?? '',
                                family_condition: s.family_condition,
                                is_kip: s.is_kip,
                                risk_flag: s.risk_flag,
                                status: isStudentActive(s) ? 'active' : 'alumni',
                                graduation_year: s.graduation_year ?? null,
                              });
                              setFormOpen(true);
                            }}
                            aria-label={`Edit ${s.full_name}`}
                            className={`${btnSecondary} px-2.5 py-1.5 text-xs`}
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRequestDelete(s)}
                            aria-label={`Hapus ${s.full_name}`}
                            className={`${btnDanger} px-2.5 py-1.5 text-xs`}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
        </>
      )}

      {/* Modal Konfirmasi Hapus Siswa + Opsi Jangan Tampilkan Lagi */}
      <Modal
        open={Boolean(deleteCandidate)}
        onClose={() => !deleting && setDeleteCandidate(null)}
        title="Konfirmasi Hapus Data Siswa"
        maxWidthClass="max-w-md"
      >
        {deleteCandidate && (
          <div className="space-y-4">
            <p className="text-sm text-[#334155]">
              Apakah Anda yakin ingin menghapus data siswa{' '}
              <strong className="text-[#0F172A]">{deleteCandidate.full_name}</strong> ({deleteCandidate.class_name}) beserta rekam AKPD, konseling, perilaku, dan home visit miliknya?
            </p>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs text-[#475569]">
              <input
                type="checkbox"
                checked={dontAskDeleteAgain}
                onChange={(e) => setDontAskDeleteAgain(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#0F766E]"
              />
              <span>
                Jangan tampilkan lagi dialog konfirmasi hapus (dapat diaktifkan kembali melalui menu Pengaturan).
              </span>
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteCandidate(null)}
                className={btnSecondary}
              >
                Batal
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void executeDelete(deleteCandidate, dontAskDeleteAgain)}
                className={btnDanger}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                <span>{deleting ? 'Menghapus...' : 'Ya, Hapus Siswa'}</span>
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Modal Tambah / Edit Siswa */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editingId ? 'Edit Data Siswa Binaan' : 'Tambah Siswa Binaan Baru'}
        maxWidthClass="max-w-3xl"
      >
        <form onSubmit={handleSaveForm} className="space-y-4">
          {/* Kelompok 1: Identitas & Tempat Tanggal Lahir */}
          <fieldset className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC]/70 p-3.5">
            <legend className="px-1.5 text-xs font-bold tracking-wide text-[#0F766E] uppercase">
              Identitas & Tempat Tanggal Lahir
            </legend>
            <div className="mt-1 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="st-name" className={labelCls}>Nama Lengkap *</label>
                <input
                  id="st-name"
                  required
                  className={inputCls}
                  value={form.full_name}
                  onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="st-nisn" className={labelCls}>NISN</label>
                  <input
                    id="st-nisn"
                    className={`${inputCls} tabular-nums`}
                    value={form.nisn}
                    onChange={(e) => setForm({ ...form, nisn: e.target.value })}
                  />
                </div>
                <div>
                  <label htmlFor="st-nis" className={labelCls}>NIS / NIPD</label>
                  <input
                    id="st-nis"
                    className={`${inputCls} tabular-nums`}
                    value={form.nis ?? ''}
                    onChange={(e) => setForm({ ...form, nis: e.target.value })}
                  />
                </div>
              </div>
              <div>
                <label htmlFor="st-class" className={labelCls}>Kelas / Rombel *</label>
                <input
                  id="st-class"
                  required
                  className={inputCls}
                  placeholder="Misal: X-A / VIII-B"
                  value={form.class_name}
                  onChange={(e) => setForm({ ...form, class_name: e.target.value })}
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label htmlFor="st-cohort" className={labelCls}>Angkatan</label>
                  <input
                    id="st-cohort"
                    className={`${inputCls} tabular-nums`}
                    placeholder="2026"
                    value={form.cohort_year ?? ''}
                    onChange={(e) => setForm({ ...form, cohort_year: e.target.value })}
                  />
                </div>
                <div>
                  <label htmlFor="st-gender" className={labelCls}>Jenis Kelamin</label>
                  <select
                    id="st-gender"
                    className={inputCls}
                    value={form.gender}
                    onChange={(e) => setForm({ ...form, gender: e.target.value as 'L' | 'P' })}
                  >
                    <option value="L">Laki-laki</option>
                    <option value="P">Perempuan</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="st-status" className={labelCls}>Status</label>
                  <select
                    id="st-status"
                    className={inputCls}
                    value={isStudentActive(form) ? 'active' : 'alumni'}
                    onChange={(e) => {
                      const nextStatus = e.target.value as 'active' | 'alumni';
                      setForm({
                        ...form,
                        status: nextStatus,
                        graduation_year:
                          nextStatus === 'alumni'
                            ? form.graduation_year || String(new Date().getFullYear())
                            : null,
                      });
                    }}
                  >
                    <option value="active">Siswa Aktif</option>
                    <option value="alumni">Alumni</option>
                  </select>
                </div>
              </div>
              {!isStudentActive(form) && (
                <div className="sm:col-span-2">
                  <label htmlFor="st-grad-year" className={labelCls}>Tahun Lulus</label>
                  <input
                    id="st-grad-year"
                    className={`${inputCls} tabular-nums`}
                    placeholder="2026"
                    value={form.graduation_year ?? ''}
                    onChange={(e) => setForm({ ...form, graduation_year: e.target.value })}
                  />
                </div>
              )}
              <div>
                <label htmlFor="st-birth-place" className={labelCls}>Tempat Lahir</label>
                <input
                  id="st-birth-place"
                  className={inputCls}
                  placeholder="Misal: Surabaya"
                  value={form.birth_place ?? ''}
                  onChange={(e) => setForm({ ...form, birth_place: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor="st-birth-date" className={labelCls}>Tanggal Lahir</label>
                <input
                  id="st-birth-date"
                  type="date"
                  className={`${inputCls} tabular-nums`}
                  value={form.birth_date ?? ''}
                  onChange={(e) => setForm({ ...form, birth_date: e.target.value })}
                />
              </div>
            </div>
          </fieldset>

          {/* Kelompok 2: Alamat & Tempat Tinggal */}
          <fieldset className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC]/70 p-3.5">
            <legend className="px-1.5 text-xs font-bold tracking-wide text-[#0F766E] uppercase">
              Alamat & Tempat Tinggal
            </legend>
            <div className="mt-1 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label htmlFor="st-addr" className={labelCls}>Alamat Tinggal</label>
                <input
                  id="st-addr"
                  className={inputCls}
                  placeholder="Jalan, RT/RW, Desa/Kelurahan, Kecamatan"
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor="st-living-with" className={labelCls}>Tinggal Bersama</label>
                <select
                  id="st-living-with"
                  className={inputCls}
                  value={form.living_with ?? ''}
                  onChange={(e) => setForm({ ...form, living_with: e.target.value })}
                >
                  <option value="">- Pilih -</option>
                  <option value="Orang Tua">Orang Tua</option>
                  <option value="Wali">Wali</option>
                  <option value="Kost">Kost</option>
                </select>
              </div>
            </div>
          </fieldset>

          {/* Kelompok 3: Data Orang Tua / Wali */}
          <fieldset className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC]/70 p-3.5">
            <legend className="px-1.5 text-xs font-bold tracking-wide text-[#0F766E] uppercase">
              Data Orang Tua / Wali
            </legend>
            <div className="mt-1 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="st-father-name" className={labelCls}>Nama Ayah / Wali</label>
                <input
                  id="st-father-name"
                  className={inputCls}
                  value={form.father_or_guardian_name ?? ''}
                  onChange={(e) => setForm({ ...form, father_or_guardian_name: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor="st-father-wa" className={labelCls}>No. WA Ayah / Wali</label>
                <input
                  id="st-father-wa"
                  className={`${inputCls} tabular-nums`}
                  placeholder="0812xxxxxxxx"
                  value={form.father_or_guardian_wa ?? ''}
                  onChange={(e) => setForm({ ...form, father_or_guardian_wa: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor="st-mother-name" className={labelCls}>Nama Ibu</label>
                <input
                  id="st-mother-name"
                  className={inputCls}
                  value={form.mother_name ?? ''}
                  onChange={(e) => setForm({ ...form, mother_name: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor="st-mother-wa" className={labelCls}>No. WA Ibu</label>
                <input
                  id="st-mother-wa"
                  className={`${inputCls} tabular-nums`}
                  placeholder="0813xxxxxxxx"
                  value={form.mother_wa ?? ''}
                  onChange={(e) => setForm({ ...form, mother_wa: e.target.value })}
                />
              </div>
            </div>
          </fieldset>

          {/* Kelompok 4: Kondisi Sosial-Ekonomi & KIP */}
          <fieldset className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC]/70 p-3.5">
            <legend className="px-1.5 text-xs font-bold tracking-wide text-[#0F766E] uppercase">
              Kondisi Sosial-Ekonomi & Bantuan
            </legend>
            <div className="mt-1 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="st-parent-status" className={labelCls}>Status Orang Tua</label>
                <select
                  id="st-parent-status"
                  className={inputCls}
                  value={form.parent_status ?? ''}
                  onChange={(e) => setForm({ ...form, parent_status: e.target.value })}
                >
                  <option value="">- Pilih Status Orang Tua -</option>
                  <option value="Lengkap">Lengkap</option>
                  <option value="Pisah">Pisah</option>
                  <option value="Meninggal">Meninggal</option>
                </select>
              </div>
              <div>
                <span className={labelCls}>Mendapatkan KIP</span>
                <div role="radiogroup" aria-label="Mendapatkan KIP" className="grid grid-cols-2 gap-2">
                  {[
                    { label: 'Ya', val: 1 },
                    { label: 'Tidak', val: 0 },
                  ].map((opt) => {
                    const active = form.is_kip === opt.val;
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => setForm({ ...form, is_kip: opt.val })}
                        className={`rounded-lg border px-3 py-2 text-sm font-medium transition ${
                          active
                            ? 'border-[#0F766E] bg-[#F0FDFA] text-[#0F766E] ring-1 ring-[#0F766E]'
                            : 'border-[#CBD5E1] bg-white text-[#475569] hover:bg-slate-50'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="st-fam" className={labelCls}>Catatan Kondisi Sosial-Ekonomi / Keluarga (Opsional)</label>
                <input
                  id="st-fam"
                  className={inputCls}
                  placeholder="Misal: Tinggal dengan nenek / Orang tua buruh harian"
                  value={form.family_condition}
                  onChange={(e) => setForm({ ...form, family_condition: e.target.value })}
                />
              </div>
            </div>
            <label className="mt-3 inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#B91C1C]">
              <input
                type="checkbox"
                checked={form.risk_flag === 1}
                onChange={(e) => setForm({ ...form, risk_flag: e.target.checked ? 1 : 0 })}
                className="h-4 w-4 accent-[#DC2626]"
              />
              <span>Tandai Prioritas Early Warning (Manual)</span>
            </label>
          </fieldset>

          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={() => setFormOpen(false)} className={btnSecondary}>
              Batal
            </button>
            <button type="submit" disabled={saving} className={btnPrimary}>
              {saving ? 'Menyimpan...' : 'Simpan Data Siswa'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal Profil Siswa 360° Lengkap & Terbuka Langsung Detailnya */}
      <StudentProfile360Modal
        detail360={detail360}
        initialTab={detailTab}
        students={students}
        questions={questions}
        settings={settings}
        warningByStudent={warningByStudent}
        duplicateNameClassSet={duplicateNameClassSet}
        savingIntervention={savingIntervention}
        onClose={() => setDetail360(null)}
        onDownloadPdf={handleDownloadStudentReportPdf}
        onOpenWaReport={handleOpenWaReportFrom360}
        onOpenWaParent={(st, phone, label) => openWhatsAppComposer(st, phone, label)}
        onChangeInterventionStatus={handleChangeInterventionStatus}
        onNavigate={onNavigate}
        notify={notify}
      />

      {/* Modal WhatsApp Orang Tua / Kirim Laporan */}
      <Modal
        open={Boolean(waStudent)}
        onClose={() => setWaStudent(null)}
        title={`Kirim Pesan / Laporan WhatsApp — ${waStudent?.full_name ?? ''}`}
      >
        {waStudent && (() => {
          const contact = resolvePrimaryParentContact(waStudent);
          const activePhone = waTargetPhone || contact.primaryPhone;
          return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setWaCustomReportMode(false)}
                  className={!waCustomReportMode ? btnPrimary : btnSecondary}
                >
                  Templat Panggilan / Konsultasi
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const detail = await getStudent360Detail(db, waStudent.id);
                    setWaCustomReportMode(true);
                    setWaText(formatStudentReportWhatsApp(detail, settings, questions));
                  }}
                  className={waCustomReportMode ? btnPrimary : btnSecondary}
                >
                  Ringkasan Laporan Siswa 360°
                </button>
              </div>
            </div>

            {(contact.fatherWa || contact.motherWa) && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 text-xs">
                <span className="font-semibold text-[#475569]">Tujuan WA:</span>
                {contact.fatherWa && (
                  <button
                    type="button"
                    onClick={() => {
                      setWaTargetPhone(contact.fatherWa);
                      setWaTargetName(contact.fatherName || 'Ayah/Wali');
                    }}
                    className={`rounded-md border px-2.5 py-1 font-medium transition ${
                      activePhone === contact.fatherWa
                        ? 'border-[#0F766E] bg-[#0F766E] text-white'
                        : 'border-[#CBD5E1] bg-white text-[#334155]'
                    }`}
                  >
                    Ayah/Wali ({contact.fatherWa})
                  </button>
                )}
                {contact.motherWa && (
                  <button
                    type="button"
                    onClick={() => {
                      setWaTargetPhone(contact.motherWa);
                      setWaTargetName(contact.motherName || 'Ibu');
                    }}
                    className={`rounded-md border px-2.5 py-1 font-medium transition ${
                      activePhone === contact.motherWa
                        ? 'border-[#0F766E] bg-[#0F766E] text-white'
                        : 'border-[#CBD5E1] bg-white text-[#334155]'
                    }`}
                  >
                    Ibu ({contact.motherWa})
                  </button>
                )}
              </div>
            )}

            {!waCustomReportMode && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-3">
                  <label htmlFor="wa-tpl" className={labelCls}>Pilih Templat Pesan</label>
                  <select
                    id="wa-tpl"
                    className={inputCls}
                    value={waTemplateId}
                    onChange={(e) => setWaTemplateId(e.target.value)}
                  >
                    {WHATSAPP_TEMPLATES.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="wa-date" className={labelCls}>Hari / Tanggal Pertemuan</label>
                  <input id="wa-date" className={inputCls} value={waDate} onChange={(e) => setWaDate(e.target.value)} />
                </div>
                <div>
                  <label htmlFor="wa-time" className={labelCls}>Jam (WIB)</label>
                  <input id="wa-time" className={inputCls} value={waTime} onChange={(e) => setWaTime(e.target.value)} />
                </div>
              </div>
            )}

            <div>
              <label htmlFor="wa-body" className={labelCls}>
                Pratinjau Pesan ke {activePhone || '(nomor belum diisi)'}
              </label>
              <textarea
                id="wa-body"
                rows={7}
                className={inputCls}
                value={waText}
                onChange={(e) => setWaText(e.target.value)}
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(waText);
                  notify('info', 'Teks pesan disalin ke papan klip.');
                }}
                className={btnSecondary}
              >
                <Copy className="h-4 w-4" aria-hidden="true" />
                <span>Salin Teks</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const url = buildWhatsAppUrl(activePhone, waText);
                  if (!url) {
                    notify('error', 'Nomor WhatsApp orang tua/wali siswa ini belum diisi.');
                    return;
                  }
                  void openExternalUrl(url);
                }}
                className={btnPrimary}
              >
                <MessageCircle className="h-4 w-4" aria-hidden="true" />
                <span>Buka WhatsApp Web / Aplikasi</span>
              </button>
            </div>
          </div>
          );
        })()}
      </Modal>

      {/* Modal Wizard Kenaikan Kelas & Kelulusan Massal + Riwayat Rollback */}
      <PromotionWizardModal
        open={promotionWizardOpen}
        onClose={() => setPromotionWizardOpen(false)}
        students={students}
        academicYear={academicYear}
        batches={promotionBatches}
        onConfirm={async (payload) => {
          const res = await promoteAndGraduateStudents(db, payload);
          setPromotionWizardOpen(false);
          await Promise.all([onReload(), refreshPromotionBatches()]);
          notify(
            'success',
            `Kenaikan & kelulusan selesai: ${res.promotedCount} naik kelas, ${res.graduatedCount} lulus (Alumni), ${res.retainedCount} bertahan.`,
          );
        }}
        onRollbackBatch={handleRollbackBatch}
      />

      {/* Modal Konfirmasi Dua Tahap Luluskan Angkatan */}
      <CohortGraduateConfirmModal
        open={cohortGraduateOpen}
        onClose={() => setCohortGraduateOpen(false)}
        cohortYear={cohortFilter}
        students={cohortActiveStudents}
        academicYear={academicYear}
        batches={promotionBatches}
        onConfirm={handleConfirmCohortGraduate}
      />

      {/* Modal Pulihkan Siswa dari Alumni */}
      <AlumniRestoreModal
        open={Boolean(alumniRestoreItems)}
        onClose={() => setAlumniRestoreItems(null)}
        items={alumniRestoreItems ?? []}
        activeClasses={activeClasses}
        onConfirm={handleConfirmAlumniRestore}
      />

      {/* Modal Pratinjau Smart Impor Dapodik */}
      <DapodikImportPreviewModal
        open={Boolean(dapodikPreview)}
        onClose={() => setDapodikPreview(null)}
        fileName={dapodikPreview?.fileName ?? ''}
        parseResult={dapodikPreview?.parseResult ?? null}
        upsertPreview={dapodikUpsertPreview}
        onConfirmImport={handleConfirmDapodikImport}
      />

      {/* Modal Sinkronisasi Wi-Fi Antar-Perangkat */}
      <WifiSyncModal
        open={wifiSyncOpen && !isDemoMode}
        onClose={() => setWifiSyncOpen(false)}
        db={db}
        schoolName={settings.school_name}
        academicYear={academicYear}
        lanStatus={lanStatus}
        onLanStatusChange={onLanStatusChange}
        onReload={onReload}
        notify={notify}
      />

      {/* Modal Input / Edit Tracer Study Alumni */}
      <Modal
        open={Boolean(editingTracer)}
        onClose={() => setEditingTracer(null)}
        title={`Tracer Study Lulusan — ${editingTracer?.fullName ?? ''}`}
        maxWidthClass="max-w-lg"
      >
        {editingTracer && (
          <form onSubmit={handleSaveTracerSubmit} className="space-y-3">
            <div>
              <label htmlFor="tr-status" className={labelCls}>Status Lulusan *</label>
              <select
                id="tr-status"
                className={inputCls}
                value={editingTracer.status}
                onChange={(e) =>
                  setEditingTracer({
                    ...editingTracer,
                    status: e.target.value as AlumniTracerStatus,
                  })
                }
              >
                <option value="kuliah">Kuliah / Perguruan Tinggi</option>
                <option value="bekerja">Bekerja (Industri / Instansi)</option>
                <option value="wirausaha">Wirausaha / Mandiri</option>
                <option value="kursus">Kursus / Pelatihan Vokasi</option>
                <option value="belum_terdata">Belum Terdata</option>
              </select>
            </div>
            <div>
              <label htmlFor="tr-inst" className={labelCls}>Nama Kampus / Perusahaan / Usaha</label>
              <input
                id="tr-inst"
                className={inputCls}
                value={editingTracer.institutionName}
                onChange={(e) => setEditingTracer({ ...editingTracer, institutionName: e.target.value })}
                placeholder="Misal: Universitas Brawijaya / PT Nusantara"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="tr-role" className={labelCls}>Program Studi / Jabatan / Bidang</label>
                <input
                  id="tr-role"
                  className={inputCls}
                  value={editingTracer.majorOrRole}
                  onChange={(e) => setEditingTracer({ ...editingTracer, majorOrRole: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor="tr-city" className={labelCls}>Kota / Domisili</label>
                <input
                  id="tr-city"
                  className={inputCls}
                  value={editingTracer.city}
                  onChange={(e) => setEditingTracer({ ...editingTracer, city: e.target.value })}
                />
              </div>
            </div>
            <div>
              <label htmlFor="tr-rel" className={labelCls}>Kesesuaian dengan Minat / Peminatan BK</label>
              <select
                id="tr-rel"
                className={inputCls}
                value={editingTracer.relevance}
                onChange={(e) => setEditingTracer({ ...editingTracer, relevance: e.target.value })}
              >
                <option value="sesuai">Sesuai</option>
                <option value="cukup">Cukup Sesuai</option>
                <option value="tidak_sesuai">Tidak Sesuai</option>
              </select>
            </div>
            <div>
              <label htmlFor="tr-notes" className={labelCls}>Catatan Pendampingan / Prestasi</label>
              <textarea
                id="tr-notes"
                rows={2}
                className={inputCls}
                value={editingTracer.notes}
                onChange={(e) => setEditingTracer({ ...editingTracer, notes: e.target.value })}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditingTracer(null)} className={btnSecondary}>
                Batal
              </button>
              <button type="submit" disabled={savingTracer} className={btnPrimary}>
                <span>{savingTracer ? 'Menyimpan...' : 'Simpan Tracer Study'}</span>
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Modal Pratinjau Cetak Laporan Rekap Tracer Study */}
      <Modal
        open={tracerPrintOpen && Boolean(tracerSummary)}
        onClose={() => setTracerPrintOpen(false)}
        title="Pratinjau Cetak — Laporan Rekap Tracer Study Lulusan"
        maxWidthClass="max-w-4xl"
      >
        {tracerSummary && (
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
                <h1 className="text-sm font-bold uppercase underline">LAPORAN REKAPITULASI TRACER STUDY LULUSAN</h1>
                <p className="text-[11px] text-[#475569]">
                  {alumniYearFilter ? `Tahun Lulus: ${alumniYearFilter}` : 'Semua Angkatan Alumni'} • Total Alumni: {tracerSummary.totalAlumni}
                </p>
              </div>
              <div className="mb-4 grid grid-cols-5 gap-2 text-center text-[11px]">
                <div className="rounded border border-[#334155] p-1.5">
                  <p className="font-semibold">Kuliah</p>
                  <p className="font-bold tabular-nums">{tracerSummary.kuliahPct}% ({tracerSummary.kuliahCount})</p>
                </div>
                <div className="rounded border border-[#334155] p-1.5">
                  <p className="font-semibold">Bekerja</p>
                  <p className="font-bold tabular-nums">{tracerSummary.bekerjaPct}% ({tracerSummary.bekerjaCount})</p>
                </div>
                <div className="rounded border border-[#334155] p-1.5">
                  <p className="font-semibold">Wirausaha</p>
                  <p className="font-bold tabular-nums">{tracerSummary.wirausahaPct}% ({tracerSummary.wirausahaCount})</p>
                </div>
                <div className="rounded border border-[#334155] p-1.5">
                  <p className="font-semibold">Kursus</p>
                  <p className="font-bold tabular-nums">{tracerSummary.kursusPct}% ({tracerSummary.kursusCount})</p>
                </div>
                <div className="rounded border border-[#334155] p-1.5">
                  <p className="font-semibold">Belum Terdata</p>
                  <p className="font-bold tabular-nums">{tracerSummary.belumTerdataPct}% ({tracerSummary.belumTerdataCount})</p>
                </div>
              </div>
              <table className="w-full border-collapse border border-[#334155] text-[11px]">
                <thead className="bg-[#F8FAFC]">
                  <tr>
                    <th className="border border-[#334155] p-1.5 text-left">Nama Alumni</th>
                    <th className="border border-[#334155] p-1.5 text-left">Lulus</th>
                    <th className="border border-[#334155] p-1.5 text-left">Status</th>
                    <th className="border border-[#334155] p-1.5 text-left">Kampus / Perusahaan / Usaha</th>
                    <th className="border border-[#334155] p-1.5 text-left">Prodi / Jabatan</th>
                  </tr>
                </thead>
                <tbody>
                  {tracerRows.map((row) => (
                    <tr key={row.studentId}>
                      <td className="border border-[#334155] p-1.5 font-medium">{row.fullName}</td>
                      <td className="border border-[#334155] p-1.5 tabular-nums">{row.graduationYear || '-'}</td>
                      <td className="border border-[#334155] p-1.5">{row.status}</td>
                      <td className="border border-[#334155] p-1.5">{row.institutionName || '-'}</td>
                      <td className="border border-[#334155] p-1.5">{row.majorOrRole || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </article>
          </div>
        )}
      </Modal>
    </div>
  );
}
