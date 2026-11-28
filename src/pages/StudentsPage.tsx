import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  Copy,
  Download,
  Eye,
  FileText,
  GraduationCap,
  MessageCircle,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  Users,
  Wifi,
} from 'lucide-react';
import type { LanSessionStatus } from '../components/LanQrModal';
import { WifiSyncModal } from '../components/WifiSyncModal';
import { WHATSAPP_TEMPLATES } from '../data/bkInstruments';
import {
  Card,
  EmptyState,
  Modal,
  SectionHeader,
  StatusBadge,
  btnDanger,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from '../components/ui';
import type { SqlExecutor } from '../db/client';
import {
  archiveCohortStudents,
  deleteStudent,
  getStudent360Detail,
  importStudentsBatch,
  saveStudent,
  updateConfirmStudentDeletePref,
} from '../db/queries';
import {
  analyzeSociometry,
  buildWhatsAppUrl,
  fillWhatsAppTemplate,
  formatStudentReportWhatsApp,
  inferCohortYear,
} from '../lib/bkLogic';
import { buildStudentTemplateXlsxBytes, parseStudentsSpreadsheet } from '../lib/excel';
import { buildStudentReportPdfBytes } from '../lib/exporters';
import { openExternalUrl, pickAndReadBinaryFile, saveBinaryFile } from '../lib/files';
import type {
  AkpdQuestionRow,
  EarlyWarningItem,
  LetterContentPayload,
  NavKey,
  SchoolSettings,
  SociometryChoice,
  Student,
  Student360Detail,
} from '../types/models';

const EMPTY_FORM: Omit<Student, 'id' | 'created_at' | 'updated_at'> = {
  nisn: '',
  full_name: '',
  gender: 'L',
  class_name: '',
  grade_level: '',
  cohort_year: '',
  birth_place_date: '',
  address: '',
  parent_name: '',
  parent_phone: '',
  family_condition: '',
  is_kip: 0,
  risk_flag: 0,
  status: 'Aktif',
};

type Profile360Tab = 'ringkasan' | 'asesmen' | 'konseling' | 'panggilan' | 'perilaku';

function resolveStudentCohort(student: Pick<Student, 'cohort_year' | 'grade_level' | 'class_name'>): string {
  const raw = (student.cohort_year ?? '').trim();
  return raw || inferCohortYear(student.grade_level, student.class_name);
}

function parseJsonSafe<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function StudentsPage({
  db,
  settings,
  students,
  questions,
  academicYear,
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
  const [cohortView, setCohortView] = useState<'active' | 'history'>('active');
  const [cohortFilter, setCohortFilter] = useState('ALL');
  const [classFilter, setClassFilter] = useState('ALL');
  const [onlyEws, setOnlyEws] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | undefined>(undefined);
  const [form, setForm] = useState<Omit<Student, 'id' | 'created_at' | 'updated_at'>>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const [detail360, setDetail360] = useState<Student360Detail | null>(null);
  const [detailTab, setDetailTab] = useState<Profile360Tab>('ringkasan');
  const [copiedSummary, setCopiedSummary] = useState(false);

  const [waStudent, setWaStudent] = useState<Student | null>(null);
  const [waTemplateId, setWaTemplateId] = useState(WHATSAPP_TEMPLATES[0].id);
  const [waDate, setWaDate] = useState('Senin, 1 Desember 2026');
  const [waTime, setWaTime] = useState('09.00');
  const [waText, setWaText] = useState('');
  const [waCustomReportMode, setWaCustomReportMode] = useState(false);

  const [deleteCandidate, setDeleteCandidate] = useState<Student | null>(null);
  const [dontAskDeleteAgain, setDontAskDeleteAgain] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [wifiSyncOpen, setWifiSyncOpen] = useState(false);

  const warningByStudent = useMemo(
    () => new Map(warnings.map((w) => [w.student.id, w])),
    [warnings],
  );

  const questionById = useMemo(
    () => new Map(questions.map((q) => [q.id, q])),
    [questions],
  );

  const viewStudents = useMemo(() => {
    return students.filter((s) =>
      cohortView === 'active' ? s.status === 'Aktif' : s.status !== 'Aktif',
    );
  }, [students, cohortView]);

  const activeCount = useMemo(
    () => students.filter((s) => s.status === 'Aktif').length,
    [students],
  );
  const historyCount = students.length - activeCount;

  const cohortStats = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of viewStudents) {
      const yr = resolveStudentCohort(s);
      map.set(yr, (map.get(yr) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [viewStudents]);

  const classes = useMemo(
    () =>
      Array.from(new Set(viewStudents.map((s) => s.class_name))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [viewStudents],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return viewStudents.filter((s) => {
      if (cohortFilter !== 'ALL' && resolveStudentCohort(s) !== cohortFilter) return false;
      if (classFilter !== 'ALL' && s.class_name !== classFilter) return false;
      if (onlyEws && !warningByStudent.has(s.id)) return false;
      if (!q) return true;
      return (
        s.full_name.toLowerCase().includes(q) ||
        s.nisn.toLowerCase().includes(q) ||
        s.class_name.toLowerCase().includes(q) ||
        resolveStudentCohort(s).includes(q) ||
        s.parent_name.toLowerCase().includes(q)
      );
    });
  }, [viewStudents, cohortFilter, classFilter, onlyEws, search, warningByStudent]);

  useEffect(() => {
    setCohortFilter('ALL');
    setClassFilter('ALL');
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
    setWaText(
      fillWhatsAppTemplate(tpl.template, {
        nama_ortu: waStudent.parent_name || 'Orang Tua/Wali',
        nama_siswa: waStudent.full_name,
        kelas: waStudent.class_name,
        nama_sekolah: settings.school_name,
        hari_tanggal: waDate,
        jam: waTime,
      }),
    );
  }, [waStudent, waTemplateId, waDate, waTime, settings.school_name, waCustomReportMode]);

  async function openProfile360(studentId: number, initialTab: Profile360Tab = 'ringkasan') {
    try {
      const data = await getStudent360Detail(db, studentId);
      setDetailTab(initialTab);
      setDetail360(data);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal memuat Profil Siswa 360°.');
    }
  }

  async function handleDownloadTemplate() {
    const bytes = buildStudentTemplateXlsxBytes();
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
      const rows = parseStudentsSpreadsheet(picked.data);
      if (rows.length === 0) {
        notify('error', 'Tidak ditemukan kolom Nama & Kelas yang valid di berkas tersebut.');
        return;
      }
      const res = await importStudentsBatch(db, rows);
      await onReload();
      notify(
        'success',
        `Impor selesai: ${res.inserted} siswa ditambahkan, ${res.updated} diperbarui, ${res.skipped} dilewati.`,
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal mengimpor file spreadsheet.');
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
      await saveStudent(db, { ...form, id: editingId });
      await onReload();
      setFormOpen(false);
      notify('success', editingId ? 'Data siswa berhasil diperbarui.' : 'Siswa baru berhasil ditambahkan.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal menyimpan data siswa (cek duplikat NISN).');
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
      notify('error', err instanceof Error ? err.message : 'Gagal menghapus data siswa.');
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

  async function handleArchiveCohort(cohortYear: string, targetStatus: 'Lulus' | 'Aktif') {
    const count = await archiveCohortStudents(db, cohortYear, targetStatus);
    await onReload();
    if (count === 0) {
      notify('info', `Tidak ada siswa Angkatan ${cohortYear} yang perlu diubah statusnya.`);
      return;
    }
    notify(
      'success',
      targetStatus === 'Lulus'
        ? `${count} siswa Angkatan ${cohortYear} dipindahkan ke Riwayat Angkatan (Lulus).`
        : `${count} siswa Angkatan ${cohortYear} diaktifkan kembali.`,
    );
  }

  async function handleDownloadStudentReportPdf(detail: Student360Detail) {
    if (!detail.student) return;
    const safeName = detail.student.full_name.replace(/[^a-zA-Z0-9_-]+/g, '_');
    const bytes = buildStudentReportPdfBytes(detail, settings, questions);
    const saved = await saveBinaryFile(`Laporan_BK_${safeName}.pdf`, bytes, {
      name: 'PDF Document',
      extensions: ['pdf'],
    });
    if (saved) notify('success', `Laporan PDF ${detail.student.full_name} berhasil diunduh.`);
  }

  function handleOpenWaReportFrom360(detail: Student360Detail) {
    if (!detail.student) return;
    const reportText = formatStudentReportWhatsApp(detail, settings, questions);
    setWaCustomReportMode(true);
    setWaStudent(detail.student);
    setWaText(reportText);
  }

  function handleCopy360Report(detail: Student360Detail) {
    const text = formatStudentReportWhatsApp(detail, settings, questions);
    if (!text) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedSummary(true);
      notify('success', 'Ringkasan laporan siswa disalin ke clipboard.');
      setTimeout(() => setCopiedSummary(false), 1800);
    });
  }

  const sociometryProfileRows = useMemo(() => {
    if (!detail360?.student || detail360.sociometrySessions.length === 0) return [];
    const target = detail360.student;
    return detail360.sociometrySessions.map((session) => {
      const classmates = students.filter(
        (s) => s.class_name.trim().toLowerCase() === session.class_name.trim().toLowerCase(),
      );
      const choices = parseJsonSafe<SociometryChoice[]>(session.choices_json, []);
      const analysis = analyzeSociometry(classmates, choices, {
        weightingMode: session.weighting_mode ?? 'equal',
        negativeEnabled: session.negative_enabled === 1 ? true : undefined,
      });
      const node = analysis.nodes.find((n) => n.student.id === target.id);
      return { session, node };
    });
  }, [detail360, students]);

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Data Siswa Binaan & Profil 360°"
        subtitle="Modul 2 — Manajemen per Angkatan, Riwayat Alumni, Impor Dapodik/Excel, Laporan Siswa, & Sinkronisasi Wi-Fi."
        actions={
          <>
            <button type="button" onClick={() => setWifiSyncOpen(true)} className={btnSecondary}>
              <Wifi className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              <span>Sinkronisasi Wi-Fi</span>
              {lanStatus.running && lanStatus.assessmentType === 'SYNC' && (
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
              )}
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

      {/* Navigasi Siswa Aktif vs Riwayat Angkatan */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-[#E2E8F0] bg-white p-1">
          <button
            type="button"
            onClick={() => setCohortView('active')}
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
            onClick={() => setCohortView('history')}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
              cohortView === 'history'
                ? 'bg-[#0F766E] text-white'
                : 'text-[#475569] hover:bg-slate-100'
            }`}
          >
            <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Riwayat Angkatan ({historyCount})</span>
          </button>
        </div>

        {cohortFilter !== 'ALL' && cohortView === 'active' && (
          <button
            type="button"
            onClick={() => void handleArchiveCohort(cohortFilter, 'Lulus')}
            className={btnSecondary}
          >
            <Archive className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
            <span>Luluskan / Arsipkan Angkatan {cohortFilter}</span>
          </button>
        )}

        {cohortFilter !== 'ALL' && cohortView === 'history' && (
          <button
            type="button"
            onClick={() => void handleArchiveCohort(cohortFilter, 'Aktif')}
            className={btnSecondary}
          >
            <RotateCcw className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
            <span>Aktifkan Kembali Angkatan {cohortFilter}</span>
          </button>
        )}
      </div>

      {/* Ringkasan Angkatan di Tab Riwayat Angkatan */}
      {cohortView === 'history' && cohortStats.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {cohortStats.map(([yr, cnt]) => (
            <Card key={yr} className="flex items-center justify-between gap-3 p-3.5">
              <div>
                <p className="text-xs font-medium text-[#64748B]">Arsip Angkatan</p>
                <p className="text-base font-bold text-[#0F172A]">Angkatan {yr}</p>
                <p className="text-xs text-[#475569]">{cnt} siswa (Lulus / Pindah)</p>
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
            aria-label="Filter angkatan"
            className={`${inputCls} w-auto min-w-[155px]`}
            value={cohortFilter}
            onChange={(e) => setCohortFilter(e.target.value)}
          >
            <option value="ALL">Semua Angkatan ({viewStudents.length})</option>
            {cohortStats.map(([yr, cnt]) => (
              <option key={yr} value={yr}>
                Angkatan {yr} ({cnt})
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

          <button
            type="button"
            aria-pressed={onlyEws}
            onClick={() => setOnlyEws((v) => !v)}
            className={onlyEws ? btnDanger : btnSecondary}
          >
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            <span>Early Warning ({warnings.length})</span>
          </button>
        </div>
      </Card>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<Users className="h-6 w-6" />}
          title={
            cohortView === 'history'
              ? 'Belum Ada Siswa di Riwayat Angkatan'
              : 'Belum Ada Data Siswa yang Ditampilkan'
          }
          description={
            cohortView === 'history'
              ? 'Arsip siswa yang telah lulus atau pindah akan muncul di sini, terpisah dari angkatan aktif.'
              : 'Tambahkan siswa secara manual atau impor daftar siswa sekaligus dari file Excel/CSV Dapodik.'
          }
          action={
            cohortView === 'active' ? (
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
                  return (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <p className="font-semibold text-[#0F172A]">{s.full_name}</p>
                        <p className="text-xs text-[#64748B] tabular-nums">
                          {s.nisn ? `NISN ${s.nisn}` : 'Tanpa NISN'} • {s.gender === 'P' ? 'Perempuan' : 'Laki-laki'}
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
                        <p className="text-xs font-medium text-[#0F172A]">{s.parent_name || '-'}</p>
                        <p className="text-xs text-[#475569] tabular-nums">{s.parent_phone || 'Belum ada nomor'}</p>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1.5">
                          {warn ? (
                            <StatusBadge
                              tone={warn.severity === 'high' ? 'danger' : 'warning'}
                              icon={<AlertTriangle className="h-3 w-3" />}
                            >
                              {warn.severity === 'high' ? 'EWS Tinggi' : 'EWS Pantau'}
                            </StatusBadge>
                          ) : (
                            <StatusBadge tone={s.status === 'Aktif' ? 'success' : 'neutral'}>
                              {s.status}
                            </StatusBadge>
                          )}
                          {s.is_kip === 1 && <StatusBadge tone="teal">KIP</StatusBadge>}
                        </div>
                        {warn && (
                          <p className="mt-1 max-w-xs text-[11px] text-[#B91C1C]">
                            {warn.reasons[0]}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex justify-end gap-1.5">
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
                            onClick={() => {
                              setWaCustomReportMode(false);
                              setWaStudent(s);
                            }}
                            className={`${btnSecondary} px-2.5 py-1.5 text-xs text-[#047857]`}
                            aria-label={`Kirim WhatsApp ke orang tua ${s.full_name}`}
                            title="WhatsApp Orang Tua"
                          >
                            <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(s.id);
                              setForm({
                                nisn: s.nisn,
                                full_name: s.full_name,
                                gender: s.gender,
                                class_name: s.class_name,
                                grade_level: s.grade_level,
                                cohort_year: resolveStudentCohort(s),
                                birth_place_date: s.birth_place_date,
                                address: s.address,
                                parent_name: s.parent_name,
                                parent_phone: s.parent_phone,
                                family_condition: s.family_condition,
                                is_kip: s.is_kip,
                                risk_flag: s.risk_flag,
                                status: s.status,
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
      >
        <form onSubmit={handleSaveForm} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                <label htmlFor="st-gender" className={labelCls}>L/P</label>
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
                  value={form.status}
                  onChange={(e) =>
                    setForm({ ...form, status: e.target.value as 'Aktif' | 'Lulus' | 'Pindah' })
                  }
                >
                  <option value="Aktif">Aktif</option>
                  <option value="Lulus">Lulus</option>
                  <option value="Pindah">Pindah</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="st-ttl" className={labelCls}>Tempat, Tanggal Lahir</label>
              <input
                id="st-ttl"
                className={inputCls}
                placeholder="Sleman, 2011-01-19"
                value={form.birth_place_date}
                onChange={(e) => setForm({ ...form, birth_place_date: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="st-ortu" className={labelCls}>Nama Orang Tua / Wali</label>
              <input
                id="st-ortu"
                className={inputCls}
                value={form.parent_name}
                onChange={(e) => setForm({ ...form, parent_name: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="st-wa" className={labelCls}>No. WhatsApp Ortu</label>
              <input
                id="st-wa"
                className={`${inputCls} tabular-nums`}
                placeholder="0812xxxxxxxx"
                value={form.parent_phone}
                onChange={(e) => setForm({ ...form, parent_phone: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="st-addr" className={labelCls}>Alamat Rumah</label>
              <input
                id="st-addr"
                className={inputCls}
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="st-fam" className={labelCls}>Kondisi Sosial-Ekonomi / Keluarga</label>
              <input
                id="st-fam"
                className={inputCls}
                placeholder="Misal: Tinggal dengan nenek / Orang tua buruh harian"
                value={form.family_condition}
                onChange={(e) => setForm({ ...form, family_condition: e.target.value })}
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-[#0F172A]">
              <input
                type="checkbox"
                checked={form.is_kip === 1}
                onChange={(e) => setForm({ ...form, is_kip: e.target.checked ? 1 : 0 })}
                className="h-4 w-4 accent-[#0F766E]"
              />
              <span>Penerima KIP / Bantuan Sosial</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-[#B91C1C]">
              <input
                type="checkbox"
                checked={form.risk_flag === 1}
                onChange={(e) => setForm({ ...form, risk_flag: e.target.checked ? 1 : 0 })}
                className="h-4 w-4 accent-[#DC2626]"
              />
              <span>Tandai Prioritas Early Warning (Manual)</span>
            </label>
          </div>

          <div className="flex justify-end gap-2">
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
      <Modal
        open={Boolean(detail360?.student)}
        onClose={() => setDetail360(null)}
        title={`Profil Siswa 360° — ${detail360?.student?.full_name ?? ''}`}
        maxWidthClass="max-w-4xl"
      >
        {detail360?.student && (
          <div className="space-y-4">
            {/* Ringkasan Identitas & Aksi Cepat Laporan */}
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-bold text-[#0F172A]">{detail360.student.full_name}</h3>
                    <StatusBadge tone="teal">Kelas {detail360.student.class_name}</StatusBadge>
                    <StatusBadge tone="neutral">Angkatan {resolveStudentCohort(detail360.student)}</StatusBadge>
                    <StatusBadge tone={detail360.student.status === 'Aktif' ? 'success' : 'neutral'}>
                      {detail360.student.status}
                    </StatusBadge>
                  </div>
                  <p className="mt-1 text-xs text-[#475569] tabular-nums">
                    NISN: {detail360.student.nisn || '-'} • {detail360.student.birth_place_date || 'TTL belum diisi'} • Orang Tua/Wali: {detail360.student.parent_name || '-'} ({detail360.student.parent_phone || '-'})
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleDownloadStudentReportPdf(detail360)}
                    className={btnPrimary}
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Unduh Laporan PDF</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenWaReportFrom360(detail360)}
                    className={btnSecondary}
                  >
                    <MessageCircle className="h-3.5 w-3.5 text-[#047857]" aria-hidden="true" />
                    <span>Kirim ke Ortu (WA)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopy360Report(detail360)}
                    className={btnSecondary}
                  >
                    {copiedSummary ? (
                      <Check className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{copiedSummary ? 'Disalin' : 'Salin'}</span>
                  </button>
                </div>
              </div>
            </div>

            {warningByStudent.get(detail360.student.id) && (
              <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs text-[#991B1B]">
                <p className="font-semibold">Status Early Warning Aktif:</p>
                <p className="mt-1">{warningByStudent.get(detail360.student.id)!.reasons.join(' • ')}</p>
              </div>
            )}

            {/* Navigasi Tab Profil 360° */}
            <div className="flex flex-wrap gap-1.5 border-b border-[#E2E8F0] pb-2">
              {(
                [
                  ['ringkasan', 'Ringkasan & Keluarga'],
                  ['asesmen', `Asesmen (${detail360.akpdResponses.length + detail360.otherAssessments.length})`],
                  ['konseling', `Konseling & Home Visit (${detail360.counselingRecords.length + detail360.homeVisits.length})`],
                  ['panggilan', `Pemanggilan Ortu & Surat (${detail360.generatedLetters.length + detail360.guestBookEntries.length})`],
                  ['perilaku', `Perilaku & Prestasi (${detail360.behaviorLogs.length})`],
                ] as Array<[Profile360Tab, string]>
              ).map(([tabKey, tabLabel]) => (
                <button
                  key={tabKey}
                  type="button"
                  onClick={() => setDetailTab(tabKey)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    detailTab === tabKey
                      ? 'bg-[#0F766E] text-white'
                      : 'bg-slate-100 text-[#475569] hover:bg-slate-200'
                  }`}
                >
                  {tabLabel}
                </button>
              ))}
            </div>

            {/* Tab 1: Ringkasan & Keluarga */}
            {detailTab === 'ringkasan' && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="rounded-xl border border-[#E2E8F0] p-4 text-xs">
                  <h4 className="text-sm font-semibold text-[#0F172A]">Identitas & Domisili</h4>
                  <dl className="mt-2.5 space-y-1.5 text-[#334155]">
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#64748B]">Jenis Kelamin:</dt>
                      <dd className="font-medium">{detail360.student.gender === 'P' ? 'Perempuan' : 'Laki-laki'}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#64748B]">Kelas / Tingkat:</dt>
                      <dd className="font-medium">{detail360.student.class_name} ({detail360.student.grade_level || '-'})</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#64748B]">Angkatan Masuk:</dt>
                      <dd className="font-medium">{resolveStudentCohort(detail360.student)}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#64748B]">Tempat, Tanggal Lahir:</dt>
                      <dd className="font-medium">{detail360.student.birth_place_date || '-'}</dd>
                    </div>
                    <div className="pt-1">
                      <dt className="text-[#64748B]">Alamat Lengkap:</dt>
                      <dd className="mt-0.5 font-medium text-[#0F172A]">{detail360.student.address || '-'}</dd>
                    </div>
                  </dl>
                </div>

                <div className="rounded-xl border border-[#E2E8F0] p-4 text-xs">
                  <h4 className="text-sm font-semibold text-[#0F172A]">Keluarga, Wali & Rekap Aktivitas</h4>
                  <dl className="mt-2.5 space-y-1.5 text-[#334155]">
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#64748B]">Orang Tua / Wali:</dt>
                      <dd className="font-medium">{detail360.student.parent_name || '-'}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#64748B]">WhatsApp Ortu:</dt>
                      <dd className="font-medium tabular-nums">{detail360.student.parent_phone || '-'}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#64748B]">Status Bantuan:</dt>
                      <dd className="font-medium">{detail360.student.is_kip === 1 ? 'Penerima KIP' : 'Non-KIP'}</dd>
                    </div>
                    <div className="pt-1">
                      <dt className="text-[#64748B]">Kondisi Keluarga:</dt>
                      <dd className="mt-0.5 font-medium text-[#0F172A]">{detail360.student.family_condition || '-'}</dd>
                    </div>
                  </dl>

                  <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
                    <button
                      type="button"
                      onClick={() => {
                        setDetail360(null);
                        onNavigate('layanan');
                      }}
                      className={btnSecondary}
                    >
                      Buka Modul Layanan Konseling
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDetail360(null);
                        onNavigate('persuratan');
                      }}
                      className={btnSecondary}
                    >
                      Buat Surat Pemanggilan
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Tab 2: Asesmen Lengkap (AKPD + Butir Dipilih, VAK/RIASEC/DCM/AUM, Sosiometri) */}
            {detailTab === 'asesmen' && (
              <div className="space-y-4">
                <div className="rounded-xl border border-[#E2E8F0] p-4">
                  <h4 className="text-sm font-semibold text-[#0F172A]">Hasil AKPD & Rincian Butir Kebutuhan Siswa</h4>
                  {detail360.akpdResponses.length === 0 ? (
                    <p className="mt-2 text-xs text-[#64748B]">Belum mengisi kuesioner AKPD.</p>
                  ) : (
                    <div className="mt-2.5 space-y-3 text-xs">
                      {detail360.akpdResponses.map((r) => {
                        const checkedIds = parseJsonSafe<string[]>(r.answers_json, []);
                        return (
                          <div key={r.id} className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-[#0F766E]">
                                Tahun Ajaran {r.academic_year} {r.package_key ? `(${r.package_key})` : ''}
                              </span>
                              <span className="text-[#64748B]">{r.submitted_at.slice(0, 10)}</span>
                            </div>
                            <p className="mt-1 font-medium text-[#0F172A] tabular-nums">
                              Pribadi: {r.score_pribadi} • Sosial: {r.score_sosial} • Belajar: {r.score_belajar} • Karier: {r.score_karier}
                            </p>
                            {checkedIds.length > 0 && (
                              <div className="mt-2 max-h-40 overflow-y-auto rounded border border-slate-200 bg-white p-2">
                                <p className="mb-1 text-[11px] font-semibold text-[#475569]">
                                  Butir Kebutuhan yang Dipilih ({checkedIds.length} item):
                                </p>
                                <ul className="space-y-1 text-[11px] text-[#334155]">
                                  {checkedIds.map((qid) => {
                                    const q = questionById.get(qid);
                                    return (
                                      <li key={qid}>
                                        {q ? (
                                          <span>
                                            <strong>[{q.domain} #{q.item_number}]</strong> {q.statement}
                                          </span>
                                        ) : (
                                          <span>Butir {qid}</span>
                                        )}
                                      </li>
                                    );
                                  })}
                                </ul>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="rounded-xl border border-[#E2E8F0] p-4">
                    <h4 className="text-sm font-semibold text-[#0F172A]">VAK, RIASEC, DCM & AUM PTSDL</h4>
                    {detail360.otherAssessments.length === 0 ? (
                      <p className="mt-2 text-xs text-[#64748B]">Belum ada hasil VAK, RIASEC, DCM, atau AUM PTSDL.</p>
                    ) : (
                      <ul className="mt-2.5 space-y-2 text-xs">
                        {detail360.otherAssessments.map((a) => (
                          <li key={a.id} className="rounded-lg bg-[#F8FAFC] p-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-[#0F766E]">{a.assessment_type}</span>
                              <span className="text-[11px] text-[#64748B]">{a.taken_at.slice(0, 10)}</span>
                            </div>
                            <p className="mt-1 text-[#0F172A]">{a.result_summary}</p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="rounded-xl border border-[#E2E8F0] p-4">
                    <h4 className="text-sm font-semibold text-[#0F172A]">Status Sosiometri Kelas</h4>
                    {sociometryProfileRows.length === 0 ? (
                      <p className="mt-2 text-xs text-[#64748B]">Belum ada sesi sosiometri untuk kelas {detail360.student.class_name}.</p>
                    ) : (
                      <ul className="mt-2.5 space-y-2 text-xs">
                        {sociometryProfileRows.map(({ session, node }) => (
                          <li key={session.id} className="rounded-lg bg-[#F8FAFC] p-2.5">
                            <p className="font-semibold text-[#0F766E]">
                              {session.academic_year} • {session.criteria_question}
                            </p>
                            {node ? (
                              <p className="mt-1 text-[#0F172A]">
                                Kategori: <strong>{node.category}</strong> • I_p: {node.ip.toFixed(2)} • I_r: {node.ir.toFixed(2)} • Dipilih {node.chosenCount}x
                              </p>
                            ) : (
                              <p className="mt-1 text-[#64748B]">Siswa belum masuk kalkulasi node sesi ini.</p>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Tab 3: Konseling & Home Visit */}
            {detailTab === 'konseling' && (
              <div className="space-y-3">
                {detail360.counselingRecords.length === 0 && detail360.homeVisits.length === 0 ? (
                  <p className="rounded-xl border border-[#E2E8F0] p-4 text-xs text-[#64748B]">
                    Belum ada riwayat sesi konseling atau Home Visit untuk siswa ini.
                  </p>
                ) : (
                  <div className="space-y-3 text-xs">
                    {detail360.counselingRecords.map((rec) => (
                      <div key={`c-${rec.id}`} className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-[#0F766E]">
                            Konseling {rec.service_type} — Sesi #{rec.session_number} ({rec.session_date})
                          </span>
                          <span className="text-[11px] text-[#64748B]">
                            Rujukan: {rec.referral_source || 'Mandiri'}
                          </span>
                        </div>
                        {rec.counseling_approach && (
                          <p className="mt-1 text-[11px] font-medium text-[#475569]">
                            Pendekatan: {rec.counseling_approach}
                          </p>
                        )}
                        <p className="mt-1 text-[#0F172A]">
                          <strong>Masalah / Gejala:</strong> {rec.symptoms || '-'}
                        </p>
                        <p className="mt-0.5 text-[#0F172A]">
                          <strong>Ringkasan Sesi:</strong> {rec.summary || '-'}
                        </p>
                        {(rec.follow_up_plan || rec.next_session_date) && (
                          <p className="mt-1 font-medium text-[#0F766E]">
                            Tindak lanjut ({rec.next_session_date || 'Terjadwal'}): {rec.follow_up_plan || '-'}
                          </p>
                        )}
                      </div>
                    ))}
                    {detail360.homeVisits.map((hv) => (
                      <div key={`hv-${hv.id}`} className="rounded-xl border border-[#E2E8F0] bg-white p-3.5">
                        <p className="font-semibold text-[#0F172A]">Kunjungan Rumah (Home Visit) • {hv.visit_date}</p>
                        <p className="mt-0.5 text-[#475569]">Pihak ditemui: {hv.attendees || '-'} • Kondisi: {hv.family_condition || '-'}</p>
                        <p className="mt-1 text-[#0F172A]"><strong>Temuan:</strong> {hv.findings || '-'}</p>
                        <p className="mt-0.5 text-[#0F766E]"><strong>Kesepakatan:</strong> {hv.agreement || '-'}</p>
                        {hv.photo_path && (
                          <img
                            src={hv.photo_path}
                            alt="Foto Home Visit"
                            className="mt-2 h-20 w-28 rounded border object-cover"
                          />
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Tab 4: Pemanggilan Orang Tua, Surat Resmi & Buku Tamu */}
            {detailTab === 'panggilan' && (
              <div className="space-y-3 text-xs">
                {detail360.generatedLetters.length === 0 && detail360.guestBookEntries.length === 0 ? (
                  <div className="rounded-xl border border-[#E2E8F0] p-4 text-[#64748B]">
                    <p>Belum ada surat pemanggilan orang tua atau catatan kehadiran wali murid terkait siswa ini.</p>
                  </div>
                ) : (
                  <>
                    {detail360.generatedLetters.map((lt) => {
                      const payload = parseJsonSafe<Partial<LetterContentPayload>>(lt.content_json, {});
                      return (
                        <div key={`lt-${lt.id}`} className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-[#0F766E]">
                              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                              {payload.title || lt.letter_type.replace(/_/g, ' ')}
                            </span>
                            <StatusBadge tone={lt.letter_type === 'PANGGILAN_ORTU' ? 'warning' : 'teal'}>
                              No. {lt.letter_number} • {lt.issue_date}
                            </StatusBadge>
                          </div>
                          {payload.subject && (
                            <p className="mt-1 font-medium text-[#0F172A]">Perihal: {payload.subject}</p>
                          )}
                          {Array.isArray(payload.details) && payload.details.length > 0 && (
                            <ul className="mt-1 space-y-0.5 text-[#475569]">
                              {payload.details.map((d, idx) => (
                                <li key={idx}>• {d.label}: {d.value}</li>
                              ))}
                            </ul>
                          )}
                        </div>
                      );
                    })}
                    {detail360.guestBookEntries.map((gb) => (
                      <div key={`gb-${gb.id}`} className="rounded-xl border border-[#E2E8F0] bg-white p-3.5">
                        <p className="font-semibold text-[#0F172A]">
                          Kunjungan / Buku Tamu: {gb.visitor_name} ({gb.visitor_role}) • {gb.visit_date}
                        </p>
                        <p className="mt-0.5 text-[#334155]">Keperluan: {gb.purpose}</p>
                        {gb.follow_up && <p className="mt-0.5 text-[#0F766E]">Tindak lanjut: {gb.follow_up}</p>}
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}

            {/* Tab 5: Perilaku & Prestasi */}
            {detailTab === 'perilaku' && (
              <div className="space-y-3 text-xs">
                {detail360.behaviorLogs.length === 0 ? (
                  <p className="rounded-xl border border-[#E2E8F0] p-4 text-[#64748B]">
                    Belum ada catatan pelanggaran atau prestasi.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {detail360.behaviorLogs.map((log) => (
                      <li key={log.id} className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#0F172A]">
                            {log.category} • {log.log_date}
                          </span>
                          <span
                            className={`font-bold tabular-nums ${
                              log.category === 'Pelanggaran' ? 'text-[#DC2626]' : 'text-[#059669]'
                            }`}
                          >
                            {log.category === 'Pelanggaran'
                              ? `-${Math.abs(log.points)}`
                              : `+${Math.abs(log.points)}`}{' '}
                            poin
                          </span>
                        </div>
                        <p className="mt-1 text-[#334155]">{log.description}</p>
                        {log.action_taken && (
                          <p className="mt-0.5 text-[11px] text-[#64748B]">Tindak lanjut: {log.action_taken}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Modal WhatsApp Orang Tua / Kirim Laporan */}
      <Modal
        open={Boolean(waStudent)}
        onClose={() => setWaStudent(null)}
        title={`Kirim Pesan / Laporan WhatsApp — ${waStudent?.full_name ?? ''}`}
      >
        {waStudent && (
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
                Pratinjau Pesan ke {waStudent.parent_phone || '(nomor belum diisi)'}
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
                  notify('info', 'Teks pesan disalin ke clipboard.');
                }}
                className={btnSecondary}
              >
                <Copy className="h-4 w-4" aria-hidden="true" />
                <span>Salin Teks</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const url = buildWhatsAppUrl(waStudent.parent_phone, waText);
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
        )}
      </Modal>

      {/* Modal Sinkronisasi Wi-Fi Antar-Perangkat */}
      <WifiSyncModal
        open={wifiSyncOpen}
        onClose={() => setWifiSyncOpen(false)}
        db={db}
        schoolName={settings.school_name}
        academicYear={academicYear}
        lanStatus={lanStatus}
        onLanStatusChange={onLanStatusChange}
        onReload={onReload}
        notify={notify}
      />
    </div>
  );
}
