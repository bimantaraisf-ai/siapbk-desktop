import { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Award,
  CalendarDays,
  CheckCheck,
  Printer,
  QrCode,
  RefreshCw,
  Save,
  ShieldAlert,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { PrintLetterhead } from '../components/PrintLetterhead';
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
} from '../components/ui';
import type { SqlExecutor } from '../db/client';
import {
  addBehaviorPoint,
  deleteAttendance,
  deleteBehaviorPoint,
  getAttendancePointsSummary,
  listAttendance,
  listBehaviorPoints,
  listStudentQrCards,
  recordAttendance,
} from '../db/queries';
import {
  buildDuplicateNameClassSet,
  formatStudentOptionLabel,
  isStudentActive,
  normalizeClassToken,
} from '../lib/bkLogic';
import { formatInvokeError } from '../lib/db';
import type {
  AttendanceEntryInput,
  AttendanceLog,
  AttendancePointsSummary,
  AttendanceStatus,
  BehaviorPoint,
  BehaviorPointCategory,
  SchoolSettings,
  Student,
  StudentQrCard,
} from '../types/models';

type PageTab = 'absensi' | 'bulanan' | 'poin' | 'kartu_qr';

const MONTH_NAMES_ID = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

const MATRIX_BADGE_STYLE: Record<
  AttendanceStatus,
  { code: string; label: string; cls: string }
> = {
  hadir: {
    code: 'H',
    label: 'Hadir',
    cls: 'border-emerald-200 bg-emerald-100 text-emerald-800 hover:bg-emerald-200/80',
  },
  terlambat: {
    code: 'T',
    label: 'Terlambat',
    cls: 'border-amber-200 bg-amber-100 text-amber-800 hover:bg-amber-200/80',
  },
  sakit: {
    code: 'S',
    label: 'Sakit',
    cls: 'border-sky-200 bg-sky-100 text-sky-800 hover:bg-sky-200/80',
  },
  izin: {
    code: 'I',
    label: 'Izin',
    cls: 'border-indigo-200 bg-indigo-100 text-indigo-800 hover:bg-indigo-200/80',
  },
  alpa: {
    code: 'A',
    label: 'Alpa',
    cls: 'border-rose-200 bg-rose-100 text-rose-800 hover:bg-rose-200/80',
  },
};

interface DraftAttendanceRow {
  status: AttendanceStatus;
  checkInTime: string;
  notes: string;
  dirty: boolean;
}

const STATUS_OPTIONS: Array<{ value: AttendanceStatus; label: string }> = [
  { value: 'hadir', label: 'Hadir' },
  { value: 'terlambat', label: 'Terlambat' },
  { value: 'izin', label: 'Izin' },
  { value: 'sakit', label: 'Sakit' },
  { value: 'alpa', label: 'Alpa' },
];

const POINT_PRESETS: Array<{
  category: BehaviorPointCategory;
  title: string;
  points: number;
}> = [
  { category: 'pelanggaran', title: 'Terlambat > 15 menit', points: 10 },
  { category: 'pelanggaran', title: 'Tidak berseragam lengkap', points: 5 },
  { category: 'pelanggaran', title: 'Alpa tanpa keterangan', points: 15 },
  { category: 'prestasi', title: 'Juara Lomba', points: 25 },
  { category: 'prestasi', title: 'Kontribusi & Keteladanan Sekolah', points: 10 },
];

const SAFE_LOGO_DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,/i;

function todayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function nowHms(): string {
  const now = new Date();
  return [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((v) => String(v).padStart(2, '0'))
    .join(':');
}

export function AttendancePointsPage({
  db,
  settings,
  students,
  academicYear,
  activeCounselorId,
  isDemoMode,
  onReload,
  notify,
}: {
  db: SqlExecutor;
  settings: SchoolSettings;
  students: Student[];
  academicYear: string;
  activeCounselorId: string | null;
  isDemoMode: boolean;
  onReload: () => Promise<void> | void;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [tab, setTab] = useState<PageTab>('absensi');
  const [logDate, setLogDate] = useState<string>(() => todayYmd());
  const [selectedClass, setSelectedClass] = useState<string>('ALL');
  const [printPreviewOpen, setPrintPreviewOpen] = useState(false);

  const [attendanceLogs, setAttendanceLogs] = useState<AttendanceLog[]>([]);
  const [drafts, setDrafts] = useState<Record<number, DraftAttendanceRow>>({});
  const [savingAttendance, setSavingAttendance] = useState(false);

  const [behaviorPoints, setBehaviorPoints] = useState<BehaviorPoint[]>([]);
  const [summary, setSummary] = useState<AttendancePointsSummary | null>(null);
  const [pointCategoryFilter, setPointCategoryFilter] = useState<'ALL' | BehaviorPointCategory>('ALL');

  const [ptStudentId, setPtStudentId] = useState<number>(0);
  const [ptCategory, setPtCategory] = useState<BehaviorPointCategory>('pelanggaran');
  const [ptTitle, setPtTitle] = useState('');
  const [ptPoints, setPtPoints] = useState('10');
  const [ptNotes, setPtNotes] = useState('');
  const [ptShareParent, setPtShareParent] = useState(true);
  const [savingPoint, setSavingPoint] = useState(false);

  const [qrCards, setQrCards] = useState<StudentQrCard[]>([]);
  const [qrSvgMap, setQrSvgMap] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);

  const [matrixClass, setMatrixClass] = useState<string>('');
  const [matrixMonth, setMatrixMonth] = useState<number>(() => new Date().getMonth() + 1);
  const [matrixYear, setMatrixYear] = useState<number>(() => new Date().getFullYear());
  const [matrixLogs, setMatrixLogs] = useState<AttendanceLog[]>([]);
  const [matrixLoading, setMatrixLoading] = useState(false);
  const [cellEdit, setCellEdit] = useState<{
    student: Student;
    date: string;
    existing: AttendanceLog | null;
    status: AttendanceStatus;
    checkInTime: string;
    notes: string;
  } | null>(null);
  const [savingCell, setSavingCell] = useState(false);

  const activeStudents = useMemo(
    () =>
      students
        .filter((s) => isStudentActive(s))
        .slice()
        .sort(
          (a, b) =>
            a.class_name.localeCompare(b.class_name, 'id', { numeric: true }) ||
            a.full_name.localeCompare(b.full_name, 'id'),
        ),
    [students],
  );

  const classOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of activeStudents) {
      const cls = s.class_name.trim();
      const tok = normalizeClassToken(cls);
      if (tok && !map.has(tok)) map.set(tok, cls);
    }
    return Array.from(map.values()).sort((a, b) =>
      a.localeCompare(b, 'id', { numeric: true }),
    );
  }, [activeStudents]);

  const filteredStudents = useMemo(() => {
    if (selectedClass === 'ALL') return activeStudents;
    const target = normalizeClassToken(selectedClass);
    return activeStudents.filter((s) => normalizeClassToken(s.class_name) === target);
  }, [activeStudents, selectedClass]);

  const duplicateNameClassSet = useMemo(
    () => buildDuplicateNameClassSet(activeStudents),
    [activeStudents],
  );

  useEffect(() => {
    if (selectedClass !== 'ALL' && !classOptions.includes(selectedClass)) {
      setSelectedClass('ALL');
    }
  }, [classOptions, selectedClass]);

  useEffect(() => {
    if (classOptions.length === 0) {
      setMatrixClass('');
      return;
    }
    if (!matrixClass || !classOptions.includes(matrixClass)) {
      setMatrixClass(classOptions[0]);
    }
  }, [classOptions, matrixClass]);

  useEffect(() => {
    if (activeStudents.length === 0) {
      setPtStudentId(0);
      return;
    }
    if (!activeStudents.some((s) => s.id === ptStudentId)) {
      setPtStudentId(activeStudents[0].id);
    }
  }, [activeStudents, ptStudentId]);

  const loadTabData = useCallback(async () => {
    setLoading(true);
    try {
      const classFilter = selectedClass === 'ALL' ? null : selectedClass;
      const [attRows, ptRows, sumRes, cardRows] = await Promise.all([
        listAttendance(db, {
          academicYear,
          logDate,
          className: classFilter,
          counselorId: activeCounselorId,
        }),
        listBehaviorPoints(db, {
          academicYear,
          className: classFilter,
          category: pointCategoryFilter === 'ALL' ? null : pointCategoryFilter,
          counselorId: activeCounselorId,
        }),
        getAttendancePointsSummary(db, {
          academicYear,
          className: classFilter,
          counselorId: activeCounselorId,
          referenceDate: logDate,
        }),
        listStudentQrCards(db, {
          className: classFilter,
          counselorId: activeCounselorId,
          academicYear,
        }),
      ]);
      setAttendanceLogs(attRows);
      setBehaviorPoints(ptRows);
      setSummary(sumRes);
      setQrCards(cardRows);

      const byStudent = new Map(attRows.map((a) => [a.studentId, a]));
      const nextDrafts: Record<number, DraftAttendanceRow> = {};
      for (const s of activeStudents) {
        const existing = byStudent.get(s.id);
        nextDrafts[s.id] = {
          status: (existing?.status as AttendanceStatus) || 'hadir',
          checkInTime: existing?.checkInTime ?? '',
          notes: existing?.notes ?? '',
          dirty: Boolean(existing),
        };
      }
      setDrafts(nextDrafts);
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal memuat data absensi & poin siswa.'));
    } finally {
      setLoading(false);
    }
  }, [
    db,
    academicYear,
    logDate,
    selectedClass,
    activeCounselorId,
    pointCategoryFilter,
    activeStudents,
    notify,
  ]);

  useEffect(() => {
    void loadTabData();
  }, [loadTabData]);

  const matrixDaysInMonth = useMemo(
    () => new Date(matrixYear, matrixMonth, 0).getDate(),
    [matrixYear, matrixMonth],
  );

  const matrixStudents = useMemo(() => {
    if (!matrixClass) return [];
    const target = normalizeClassToken(matrixClass);
    return activeStudents.filter((s) => normalizeClassToken(s.class_name) === target);
  }, [activeStudents, matrixClass]);

  const loadMatrixData = useCallback(async () => {
    if (!matrixClass) {
      setMatrixLogs([]);
      return;
    }
    setMatrixLoading(true);
    try {
      const mm = String(matrixMonth).padStart(2, '0');
      const ddMax = String(new Date(matrixYear, matrixMonth, 0).getDate()).padStart(2, '0');
      const rows = await listAttendance(db, {
        startDate: `${matrixYear}-${mm}-01`,
        endDate: `${matrixYear}-${mm}-${ddMax}`,
        className: matrixClass,
        counselorId: activeCounselorId,
      });
      setMatrixLogs(rows);
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal memuat matriks absensi bulanan.'));
    } finally {
      setMatrixLoading(false);
    }
  }, [db, matrixClass, matrixMonth, matrixYear, activeCounselorId, notify]);

  useEffect(() => {
    if (tab === 'bulanan') {
      void loadMatrixData();
    }
  }, [tab, loadMatrixData]);

  const matrixLogMap = useMemo(() => {
    const map = new Map<string, AttendanceLog>();
    for (const row of matrixLogs) {
      map.set(`${row.studentId}|${row.logDate}`, row);
    }
    return map;
  }, [matrixLogs]);

  async function handleSaveMatrixCell(e: React.FormEvent) {
    e.preventDefault();
    if (!cellEdit) return;
    setSavingCell(true);
    try {
      await recordAttendance(db, [
        {
          studentId: cellEdit.student.id,
          academicYear,
          logDate: cellEdit.date,
          checkInTime: cellEdit.checkInTime.trim() || null,
          status: cellEdit.status,
          recordedByCounselorId: activeCounselorId,
          recordedByDevice: 'desktop',
          notes: cellEdit.notes.trim() || null,
        },
      ]);
      notify('success', `Absensi ${cellEdit.student.full_name} (${cellEdit.date}) diperbarui.`);
      setCellEdit(null);
      await loadMatrixData();
      await loadTabData();
      await onReload();
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menyimpan status kehadiran.'));
    } finally {
      setSavingCell(false);
    }
  }

  async function handleDeleteMatrixCell() {
    if (!cellEdit?.existing) return;
    setSavingCell(true);
    try {
      await deleteAttendance(db, cellEdit.existing.id);
      notify('info', `Catatan absensi ${cellEdit.student.full_name} (${cellEdit.date}) dihapus.`);
      setCellEdit(null);
      await loadMatrixData();
      await loadTabData();
      await onReload();
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menghapus catatan kehadiran.'));
    } finally {
      setSavingCell(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    if (tab !== 'kartu_qr' || qrCards.length === 0) {
      return;
    }
    void Promise.all(
      qrCards.map(async (card) => {
        const svg = await QRCode.toString(card.qrPayload, {
          type: 'svg',
          margin: 1,
          errorCorrectionLevel: 'M',
          color: { dark: '#0F172A', light: '#FFFFFF' },
        });
        return [
          card.studentUuid,
          `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
        ] as const;
      }),
    )
      .then((entries) => {
        if (!cancelled) {
          setQrSvgMap(Object.fromEntries(entries));
        }
      })
      .catch(() => {
        if (!cancelled) notify('error', 'Gagal merender kode QR kartu siswa.');
      });
    return () => {
      cancelled = true;
    };
  }, [tab, qrCards, notify]);

  function updateDraft(studentId: number, patch: Partial<DraftAttendanceRow>) {
    setDrafts((prev) => {
      const current = prev[studentId] ?? {
        status: 'hadir',
        checkInTime: '',
        notes: '',
        dirty: false,
      };
      return {
        ...prev,
        [studentId]: { ...current, ...patch, dirty: true },
      };
    });
  }

  function handleMarkAllPresent() {
    if (filteredStudents.length === 0) return;
    const stamp = nowHms();
    setDrafts((prev) => {
      const next = { ...prev };
      for (const s of filteredStudents) {
        const cur = next[s.id];
        next[s.id] = {
          status: 'hadir',
          checkInTime: cur?.checkInTime?.trim() || stamp,
          notes: cur?.notes ?? '',
          dirty: true,
        };
      }
      return next;
    });
    notify(
      'info',
      `${filteredStudents.length} siswa aktif ditandai Hadir. Klik Simpan Absensi untuk menyimpan.`,
    );
  }

  async function handleSaveAttendance() {
    if (filteredStudents.length === 0) {
      notify('error', 'Tidak ada siswa aktif pada rombel terpilih.');
      return;
    }
    setSavingAttendance(true);
    try {
      const items: AttendanceEntryInput[] = filteredStudents.map((s) => {
        const d = drafts[s.id] ?? {
          status: 'hadir',
          checkInTime: '',
          notes: '',
          dirty: true,
        };
        return {
          studentId: s.id,
          academicYear,
          logDate,
          checkInTime: d.checkInTime.trim() || null,
          status: d.status,
          recordedByCounselorId: activeCounselorId,
          recordedByDevice: 'desktop',
          notes: d.notes.trim() || null,
        };
      });
      await recordAttendance(db, items);
      notify('success', `Absensi ${items.length} siswa tanggal ${logDate} berhasil disimpan.`);
      await loadTabData();
      await onReload();
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menyimpan absensi harian.'));
    } finally {
      setSavingAttendance(false);
    }
  }

  async function handleAddPoint(e: React.FormEvent) {
    e.preventDefault();
    if (!ptStudentId) {
      notify('error', 'Pilih siswa terlebih dahulu.');
      return;
    }
    const pts = Math.trunc(Number(ptPoints));
    if (!Number.isFinite(pts) || pts === 0) {
      notify('error', 'Bobot poin harus berupa angka selain nol.');
      return;
    }
    if (!ptTitle.trim()) {
      notify('error', 'Judul catatan poin wajib diisi.');
      return;
    }
    setSavingPoint(true);
    try {
      await addBehaviorPoint(db, {
        studentId: ptStudentId,
        academicYear,
        category: ptCategory,
        title: ptTitle.trim(),
        points: pts,
        notes: ptNotes.trim() || null,
        recordedByCounselorId: activeCounselorId,
        recordedByDevice: 'desktop',
        shareWithParent: ptShareParent,
      });
      setPtTitle('');
      setPtNotes('');
      notify('success', 'Poin kedisiplinan/prestasi siswa berhasil dicatat.');
      await loadTabData();
      await onReload();
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menyimpan poin perilaku siswa.'));
    } finally {
      setSavingPoint(false);
    }
  }

  async function handleDeletePoint(id: string) {
    try {
      await deleteBehaviorPoint(db, id);
      notify('info', 'Catatan poin diarsipkan (soft-delete).');
      await loadTabData();
      await onReload();
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menghapus catatan poin.'));
    }
  }

  const schoolLogo = useMemo(() => {
    const raw =
      (settings.logo_right_data_url ?? '').trim() ||
      (settings.logo_base64 ?? '').trim() ||
      (settings.logo_left_data_url ?? '').trim();
    return SAFE_LOGO_DATA_URL_RE.test(raw) ? raw : '';
  }, [settings]);

  const savedByStudentId = useMemo(
    () => new Map(attendanceLogs.map((a) => [a.studentId, a])),
    [attendanceLogs],
  );

  const qrCardPages = useMemo(() => {
    const pages: StudentQrCard[][] = [];
    for (let i = 0; i < qrCards.length; i += 8) {
      pages.push(qrCards.slice(i, i + 8));
    }
    return pages;
  }, [qrCards]);

  return (
    <div className="space-y-6">
      <div className="print:hidden">
        <SectionHeader
          title="Absensi QR & Poin Kedisiplinan"
          subtitle={`Kelola kehadiran harian, poin prestasi/pelanggaran, dan kartu QR siswa aktif • TA ${academicYear}${isDemoMode ? ' • Mode Demo' : ''}`}
          actions={
            <button
              type="button"
              onClick={() => {
                void loadTabData();
                if (tab === 'bulanan') void loadMatrixData();
              }}
              className={`${btnSecondary} py-1.5 text-xs`}
              disabled={loading || matrixLoading}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading || matrixLoading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Muat Ulang</span>
            </button>
          }
        />

        <div
          role="tablist"
          aria-label="Sub-menu Absensi QR dan Poin"
          className="mt-4 flex flex-wrap gap-2 border-b border-[#E2E8F0] pb-3"
        >
          {(
            [
              { key: 'absensi', label: 'Absensi Harian', icon: UserCheck },
              { key: 'bulanan', label: 'Matriks Bulanan', icon: CalendarDays },
              { key: 'poin', label: 'Poin Kedisiplinan & Prestasi', icon: Award },
              { key: 'kartu_qr', label: 'Cetak Kartu QR Siswa', icon: QrCode },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setPrintPreviewOpen(false);
                  setTab(item.key);
                }}
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none ${
                  active
                    ? 'bg-[#0F766E] text-white shadow-xs'
                    : 'border border-[#E2E8F0] bg-white text-[#334155] hover:bg-[#F8FAFC]'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span>{item.label}</span>
                {item.key === 'poin' && (summary?.earlyWarningCount ?? 0) > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                      active ? 'bg-white/25 text-white' : 'bg-[#FEF2F2] text-[#DC2626]'
                    }`}
                  >
                    {summary?.earlyWarningCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: ABSENSI HARIAN */}
      {tab === 'absensi' && (
        <div className="space-y-4">
          <Card className="p-4 print:hidden">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label htmlFor="att-date" className="mb-1 block text-xs font-medium text-[#475569]">
                    Tanggal Absensi
                  </label>
                  <input
                    id="att-date"
                    type="date"
                    className={`${inputCls} w-auto`}
                    value={logDate}
                    onChange={(e) => setLogDate(e.target.value || todayYmd())}
                  />
                </div>
                <div>
                  <label htmlFor="att-class" className="mb-1 block text-xs font-medium text-[#475569]">
                    Filter Rombel
                  </label>
                  <select
                    id="att-class"
                    className={`${inputCls} w-auto min-w-[160px]`}
                    value={selectedClass}
                    onChange={(e) => setSelectedClass(e.target.value)}
                  >
                    <option value="ALL">Semua Rombel ({activeStudents.length})</option>
                    {classOptions.map((cls) => (
                      <option key={cls} value={cls}>
                        {cls}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleMarkAllPresent}
                  disabled={filteredStudents.length === 0}
                  className={btnSecondary}
                >
                  <CheckCheck className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                  <span>Tandai Semua Hadir</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPrintPreviewOpen((v) => !v)}
                  className={btnSecondary}
                >
                  <Printer className="h-4 w-4" aria-hidden="true" />
                  <span>{printPreviewOpen ? 'Tutup Pratinjau Cetak' : 'Pratinjau Cetak Rekap'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveAttendance()}
                  disabled={savingAttendance || filteredStudents.length === 0}
                  className={btnPrimary}
                >
                  <Save className="h-4 w-4" aria-hidden="true" />
                  <span>{savingAttendance ? 'Menyimpan...' : 'Simpan Absensi'}</span>
                </button>
              </div>
            </div>
          </Card>

          {printPreviewOpen ? (
            <Card className="p-6 print:border-0 print:p-0 print:shadow-none">
              <div className="mb-4 flex items-center justify-between border-b border-[#E2E8F0] pb-3 print:hidden">
                <p className="text-sm font-semibold text-[#0F172A]">
                  Pratinjau Cetak Rekap Absensi Rombel
                </p>
                <button type="button" onClick={() => window.print()} className={btnPrimary}>
                  <Printer className="h-4 w-4" aria-hidden="true" />
                  <span>Cetak / Simpan PDF</span>
                </button>
              </div>
              <PrintLetterhead settings={settings} compact />
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[#334155]">
                <div>
                  <h2 className="text-sm font-bold uppercase text-[#0F172A]">
                    REKAPITULASI ABSENSI HARIAN SISWA
                  </h2>
                  <p>
                    Tanggal: <strong>{logDate}</strong> • Rombel:{' '}
                    <strong>{selectedClass === 'ALL' ? 'Semua Rombel Binaan' : selectedClass}</strong> • TA {academicYear}
                  </p>
                </div>
                <p>Total Siswa Aktif: {filteredStudents.length}</p>
              </div>
              <table className="w-full border-collapse border border-[#CBD5E1] text-left text-xs">
                <thead>
                  <tr className="bg-[#F8FAFC] text-[#0F172A]">
                    <th className="border border-[#CBD5E1] px-2.5 py-1.5">No</th>
                    <th className="border border-[#CBD5E1] px-2.5 py-1.5">Nama Siswa</th>
                    <th className="border border-[#CBD5E1] px-2.5 py-1.5">Rombel</th>
                    <th className="border border-[#CBD5E1] px-2.5 py-1.5">Status</th>
                    <th className="border border-[#CBD5E1] px-2.5 py-1.5">Jam Masuk</th>
                    <th className="border border-[#CBD5E1] px-2.5 py-1.5">Catatan</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredStudents.map((s, idx) => {
                    const row = savedByStudentId.get(s.id);
                    const draft = drafts[s.id];
                    const statusVal = row?.status ?? draft?.status ?? '-';
                    const timeVal = row?.checkInTime ?? draft?.checkInTime ?? '-';
                    const notesVal = row?.notes ?? draft?.notes ?? '-';
                    return (
                      <tr key={s.id}>
                        <td className="border border-[#CBD5E1] px-2.5 py-1.5 tabular-nums">{idx + 1}</td>
                        <td className="border border-[#CBD5E1] px-2.5 py-1.5 font-medium">{s.full_name}</td>
                        <td className="border border-[#CBD5E1] px-2.5 py-1.5">{s.class_name}</td>
                        <td className="border border-[#CBD5E1] px-2.5 py-1.5 uppercase">{statusVal}</td>
                        <td className="border border-[#CBD5E1] px-2.5 py-1.5 tabular-nums">{timeVal || '-'}</td>
                        <td className="border border-[#CBD5E1] px-2.5 py-1.5">{notesVal || '-'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Card>
          ) : filteredStudents.length === 0 ? (
            <EmptyState
              icon={<UserCheck className="h-6 w-6" />}
              title="Belum Ada Siswa Aktif"
              description="Tambahkan atau impor siswa berstatus aktif pada menu Data Siswa (siswa alumni otomatis dikecualikan dari absensi harian)."
            />
          ) : (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-semibold text-[#475569]">
                      <th className="px-4 py-3">Siswa</th>
                      <th className="px-3 py-3">Rombel</th>
                      <th className="px-3 py-3">Status Kehadiran</th>
                      <th className="px-3 py-3">Jam Masuk</th>
                      <th className="px-4 py-3">Catatan Singkat</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {filteredStudents.map((s) => {
                      const d = drafts[s.id] ?? {
                        status: 'hadir' as AttendanceStatus,
                        checkInTime: '',
                        notes: '',
                        dirty: false,
                      };
                      const saved = savedByStudentId.get(s.id);
                      return (
                        <tr key={s.id} className="hover:bg-[#F8FAFC]">
                          <td className="px-4 py-2.5">
                            <div className="font-medium text-[#0F172A]">{s.full_name}</div>
                            <div className="flex items-center gap-2 text-xs text-[#64748B]">
                              <span className="tabular-nums">NISN: {s.nisn || '-'}</span>
                              {saved && (
                                <StatusBadge tone="teal">
                                  Tersimpan ({saved.recordedByDevice})
                                </StatusBadge>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-xs font-medium text-[#334155]">
                            {s.class_name}
                          </td>
                          <td className="px-3 py-2.5">
                            <select
                              aria-label={`Status absensi ${s.full_name}`}
                              className={`${inputCls} w-auto py-1.5 text-xs font-medium`}
                              value={d.status}
                              onChange={(e) =>
                                updateDraft(s.id, { status: e.target.value as AttendanceStatus })
                              }
                            >
                              {STATUS_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="px-3 py-2.5">
                            <input
                              type="text"
                              aria-label={`Jam masuk ${s.full_name}`}
                              placeholder="07:00:00"
                              className={`${inputCls} w-28 py-1.5 text-xs tabular-nums`}
                              value={d.checkInTime}
                              onChange={(e) => updateDraft(s.id, { checkInTime: e.target.value })}
                            />
                          </td>
                          <td className="px-4 py-2.5">
                            <input
                              type="text"
                              aria-label={`Catatan absensi ${s.full_name}`}
                              placeholder="Keterangan singkat..."
                              className={`${inputCls} py-1.5 text-xs`}
                              value={d.notes}
                              onChange={(e) => updateDraft(s.id, { notes: e.target.value })}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* TAB 2: MATRIKS ABSENSI BULANAN PER KELAS */}
      {tab === 'bulanan' && (
        <div className="space-y-4">
          <Card className="p-4 print:hidden">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label htmlFor="matrix-class" className="mb-1 block text-xs font-medium text-[#475569]">
                    Kelas
                  </label>
                  <select
                    id="matrix-class"
                    className={`${inputCls} w-auto min-w-[160px]`}
                    value={matrixClass}
                    onChange={(e) => setMatrixClass(e.target.value)}
                    disabled={classOptions.length === 0}
                  >
                    {classOptions.length === 0 ? (
                      <option value="">Belum ada kelas aktif</option>
                    ) : (
                      classOptions.map((cls) => (
                        <option key={cls} value={cls}>
                          {cls}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div>
                  <label htmlFor="matrix-month" className="mb-1 block text-xs font-medium text-[#475569]">
                    Bulan
                  </label>
                  <select
                    id="matrix-month"
                    className={`${inputCls} w-auto min-w-[140px]`}
                    value={matrixMonth}
                    onChange={(e) => setMatrixMonth(Number(e.target.value))}
                  >
                    {MONTH_NAMES_ID.map((name, idx) => (
                      <option key={name} value={idx + 1}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="matrix-year" className="mb-1 block text-xs font-medium text-[#475569]">
                    Tahun
                  </label>
                  <select
                    id="matrix-year"
                    className={`${inputCls} w-auto min-w-[100px] tabular-nums`}
                    value={matrixYear}
                    onChange={(e) => setMatrixYear(Number(e.target.value))}
                  >
                    {Array.from({ length: 5 }, (_, i) => new Date().getFullYear() - 2 + i).map((yr) => (
                      <option key={yr} value={yr}>
                        {yr}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#475569]">
                <span className="inline-flex items-center gap-1">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded border border-emerald-200 bg-emerald-100 font-bold text-emerald-800">
                    H
                  </span>
                  <span>Hadir</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded border border-amber-200 bg-amber-100 font-bold text-amber-800">
                    T
                  </span>
                  <span>Terlambat</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded border border-sky-200 bg-sky-100 font-bold text-sky-800">
                    S
                  </span>
                  <span>Sakit</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded border border-indigo-200 bg-indigo-100 font-bold text-indigo-800">
                    I
                  </span>
                  <span>Izin</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded border border-rose-200 bg-rose-100 font-bold text-rose-800">
                    A
                  </span>
                  <span>Alpa</span>
                </span>
              </div>
            </div>
          </Card>

          {matrixStudents.length === 0 ? (
            <EmptyState
              icon={<CalendarDays className="h-6 w-6" />}
              title="Belum Ada Siswa Aktif di Kelas Ini"
              description="Pilih kelas yang memiliki siswa aktif, atau tambahkan siswa aktif pada menu Data Siswa."
            />
          ) : (
            <Card className="overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] px-4 py-2.5 text-xs text-[#475569]">
                <span>
                  Matriks <strong>{matrixClass}</strong> •{' '}
                  <strong>
                    {MONTH_NAMES_ID[matrixMonth - 1]} {matrixYear}
                  </strong>{' '}
                  ({matrixStudents.length} siswa aktif)
                </span>
                <span>Klik sel tanggal untuk lihat detail atau ubah status (H rekap = Hadir + Terlambat).</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] font-semibold text-[#475569]">
                      <th className="sticky left-0 z-20 min-w-[200px] border-r border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2.5 shadow-[2px_0_4px_-2px_rgba(15,23,42,0.08)]">
                        Nama Siswa
                      </th>
                      {Array.from({ length: matrixDaysInMonth }, (_, i) => i + 1).map((day) => (
                        <th
                          key={day}
                          className="min-w-[32px] px-1 py-2 text-center font-semibold tabular-nums"
                        >
                          {day}
                        </th>
                      ))}
                      <th className="border-l border-[#E2E8F0] bg-emerald-50/70 px-2 py-2 text-center text-emerald-800">
                        H
                      </th>
                      <th className="bg-sky-50/70 px-2 py-2 text-center text-sky-800">S</th>
                      <th className="bg-indigo-50/70 px-2 py-2 text-center text-indigo-800">I</th>
                      <th className="bg-rose-50/70 px-2 py-2 text-center text-rose-800">A</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {matrixStudents.map((s) => {
                      let countH = 0;
                      let countS = 0;
                      let countI = 0;
                      let countA = 0;
                      const mm = String(matrixMonth).padStart(2, '0');
                      return (
                        <tr key={s.id} className="hover:bg-[#F8FAFC]">
                          <td className="sticky left-0 z-10 border-r border-[#E2E8F0] bg-white px-3 py-2 shadow-[2px_0_4px_-2px_rgba(15,23,42,0.06)]">
                            <div className="truncate font-medium text-[#0F172A]" title={s.full_name}>
                              {s.full_name}
                            </div>
                            <div className="text-[10px] text-[#64748B] tabular-nums">
                              {s.nisn || '-'}
                            </div>
                          </td>
                          {Array.from({ length: matrixDaysInMonth }, (_, i) => i + 1).map((day) => {
                            const dd = String(day).padStart(2, '0');
                            const dateStr = `${matrixYear}-${mm}-${dd}`;
                            const log = matrixLogMap.get(`${s.id}|${dateStr}`) ?? null;
                            if (log) {
                              if (log.status === 'hadir' || log.status === 'terlambat') countH += 1;
                              else if (log.status === 'sakit') countS += 1;
                              else if (log.status === 'izin') countI += 1;
                              else if (log.status === 'alpa') countA += 1;
                            }
                            const badge = log
                              ? MATRIX_BADGE_STYLE[log.status as AttendanceStatus] ?? MATRIX_BADGE_STYLE.hadir
                              : null;
                            return (
                              <td key={day} className="px-0.5 py-1.5 text-center">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCellEdit({
                                      student: s,
                                      date: dateStr,
                                      existing: log,
                                      status: (log?.status as AttendanceStatus) || 'hadir',
                                      checkInTime: log?.checkInTime ?? '',
                                      notes: log?.notes ?? '',
                                    })
                                  }
                                  title={
                                    log
                                      ? `${s.full_name} (${dateStr}): ${badge?.label}${log.checkInTime ? ` • ${log.checkInTime}` : ''}${log.notes ? ` • ${log.notes}` : ''}`
                                      : `${s.full_name} (${dateStr}): Belum dicatat — klik untuk isi`
                                  }
                                  aria-label={`Absensi ${s.full_name} tanggal ${dateStr}: ${badge?.label ?? 'Belum dicatat'}`}
                                  className={`inline-flex h-6 w-6 items-center justify-center rounded border text-[11px] font-bold transition ${
                                    badge
                                      ? badge.cls
                                      : 'border-slate-200 bg-slate-50 text-slate-400 hover:border-teal-300 hover:text-teal-700'
                                  }`}
                                >
                                  {badge ? badge.code : '·'}
                                </button>
                              </td>
                            );
                          })}
                          <td className="border-l border-[#E2E8F0] bg-emerald-50/40 px-2 py-2 text-center font-bold text-emerald-800 tabular-nums">
                            {countH}
                          </td>
                          <td className="bg-sky-50/40 px-2 py-2 text-center font-bold text-sky-800 tabular-nums">
                            {countS}
                          </td>
                          <td className="bg-indigo-50/40 px-2 py-2 text-center font-bold text-indigo-800 tabular-nums">
                            {countI}
                          </td>
                          <td className="bg-rose-50/40 px-2 py-2 text-center font-bold text-rose-800 tabular-nums">
                            {countA}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* MODAL DETAIL / EDIT SEL MATRIKS ABSENSI */}
      <Modal
        open={Boolean(cellEdit)}
        onClose={() => !savingCell && setCellEdit(null)}
        title={cellEdit ? `Detail Absensi — ${cellEdit.student.full_name}` : 'Detail Absensi'}
        maxWidthClass="max-w-md"
      >
        {cellEdit && (
          <form onSubmit={(e) => void handleSaveMatrixCell(e)} className="space-y-3.5">
            <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs text-[#334155]">
              <p>
                <strong>Tanggal:</strong> <span className="tabular-nums">{cellEdit.date}</span> •{' '}
                <strong>Kelas:</strong> {cellEdit.student.class_name}
              </p>
              <p className="mt-1 text-[#64748B]">
                {cellEdit.existing
                  ? `Sumber: ${cellEdit.existing.recordedByDevice} • Diperbarui: ${cellEdit.existing.updatedAt.slice(0, 19).replace('T', ' ')}`
                  : 'Belum ada catatan kehadiran pada tanggal ini.'}
              </p>
            </div>

            <div>
              <label htmlFor="cell-status" className="mb-1 block text-xs font-medium text-[#475569]">
                Status Kehadiran
              </label>
              <select
                id="cell-status"
                className={inputCls}
                value={cellEdit.status}
                onChange={(e) =>
                  setCellEdit((prev) =>
                    prev ? { ...prev, status: e.target.value as AttendanceStatus } : prev,
                  )
                }
              >
                {STATUS_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="cell-time" className="mb-1 block text-xs font-medium text-[#475569]">
                Jam Masuk (opsional)
              </label>
              <input
                id="cell-time"
                type="text"
                placeholder="07:00:00"
                className={`${inputCls} tabular-nums`}
                value={cellEdit.checkInTime}
                onChange={(e) =>
                  setCellEdit((prev) => (prev ? { ...prev, checkInTime: e.target.value } : prev))
                }
              />
            </div>

            <div>
              <label htmlFor="cell-notes" className="mb-1 block text-xs font-medium text-[#475569]">
                Catatan
              </label>
              <input
                id="cell-notes"
                type="text"
                placeholder="Keterangan singkat..."
                className={inputCls}
                value={cellEdit.notes}
                onChange={(e) =>
                  setCellEdit((prev) => (prev ? { ...prev, notes: e.target.value } : prev))
                }
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              {cellEdit.existing ? (
                <button
                  type="button"
                  disabled={savingCell}
                  onClick={() => void handleDeleteMatrixCell()}
                  className={btnDanger}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  <span>Hapus</span>
                </button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={savingCell}
                  onClick={() => setCellEdit(null)}
                  className={btnSecondary}
                >
                  Batal
                </button>
                <button type="submit" disabled={savingCell} className={btnPrimary}>
                  <Save className="h-4 w-4" aria-hidden="true" />
                  <span>{savingCell ? 'Menyimpan...' : 'Simpan'}</span>
                </button>
              </div>
            </div>
          </form>
        )}
      </Modal>

      {/* TAB 3: POIN KEDISIPLINAN & PRESTASI */}
      {tab === 'poin' && (
        <div className="space-y-5">
          <Card className="border-[#FECACA] bg-[#FEF2F2]/60 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-5 w-5 text-[#DC2626]" aria-hidden="true" />
                <div>
                  <h2 className="text-sm font-semibold text-[#0F172A]">
                    Panel Early Warning (Absensi & Poin Perilaku)
                  </h2>
                  <p className="text-xs text-[#475569]">
                    Menyorot siswa dengan terlambat/alpa &ge; 3x dalam 30 hari terakhir atau akumulasi pelanggaran &le; -30 poin.
                  </p>
                </div>
              </div>
              <StatusBadge tone={(summary?.earlyWarningCount ?? 0) > 0 ? 'danger' : 'success'}>
                {summary?.earlyWarningCount ?? 0} Siswa Prioritas
              </StatusBadge>
            </div>

            {summary && summary.earlyWarningStudents.length > 0 ? (
              <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {summary.earlyWarningStudents.slice(0, 6).map((ew) => (
                  <div
                    key={ew.studentId}
                    className="rounded-lg border border-[#FECACA] bg-white p-3 shadow-2xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#0F172A]">{ew.studentName}</span>
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-[#334155]">
                        {ew.className}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#475569] tabular-nums">
                      30h Terlambat/Alpa: <strong>{ew.recent30dLateOrAlpa}x</strong> • Poin:{' '}
                      <strong className="text-[#DC2626]">{ew.violationPoints}</strong> /{' '}
                      <strong className="text-[#059669]">+{ew.achievementPoints}</strong>
                    </p>
                    <div className="mt-1.5 flex items-start gap-1.5 text-xs text-[#B91C1C]">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{ew.warningReasons.join(' • ')}</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-xs text-[#047857]">
                Belum ada siswa yang melewati ambang Early Warning absensi maupun poin pelanggaran.
              </p>
            )}
          </Card>

          <Card className="p-5">
            <h2 className="text-base font-semibold text-[#0F172A]">
              Tambah Catatan Poin Kedisiplinan / Prestasi
            </h2>
            <p className="mt-0.5 text-xs text-[#475569]">
              Pilih preset umum sekolah atau isi manual. Backend otomatis menormalisasi tanda poin (+ prestasi, - pelanggaran).
            </p>

            <div className="mt-3 flex flex-wrap gap-2">
              {POINT_PRESETS.map((preset) => (
                <button
                  key={preset.title}
                  type="button"
                  onClick={() => {
                    setPtCategory(preset.category);
                    setPtTitle(preset.title);
                    setPtPoints(String(preset.points));
                  }}
                  className="rounded-full border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1 text-xs font-medium text-[#334155] transition hover:border-[#0F766E] hover:text-[#0F766E]"
                >
                  {preset.title} ({preset.category === 'prestasi' ? `+${preset.points}` : `-${preset.points}`})
                </button>
              ))}
            </div>

            <form onSubmit={(e) => void handleAddPoint(e)} className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-12">
              <div className="md:col-span-4">
                <label htmlFor="pt-student" className="mb-1 block text-xs font-medium text-[#475569]">
                  Siswa Aktif
                </label>
                <select
                  id="pt-student"
                  className={inputCls}
                  value={ptStudentId}
                  onChange={(e) => setPtStudentId(Number(e.target.value))}
                >
                  {activeStudents.map((s) => (
                    <option key={s.id} value={s.id}>
                      {formatStudentOptionLabel(s, duplicateNameClassSet)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-2">
                <label htmlFor="pt-category" className="mb-1 block text-xs font-medium text-[#475569]">
                  Kategori
                </label>
                <select
                  id="pt-category"
                  className={inputCls}
                  value={ptCategory}
                  onChange={(e) => setPtCategory(e.target.value as BehaviorPointCategory)}
                >
                  <option value="pelanggaran">Pelanggaran (-)</option>
                  <option value="prestasi">Prestasi (+)</option>
                </select>
              </div>

              <div className="md:col-span-4">
                <label htmlFor="pt-title" className="mb-1 block text-xs font-medium text-[#475569]">
                  Judul / Deskripsi Singkat
                </label>
                <input
                  id="pt-title"
                  type="text"
                  required
                  placeholder="Misal: Terlambat > 15 menit"
                  className={inputCls}
                  value={ptTitle}
                  onChange={(e) => setPtTitle(e.target.value)}
                />
              </div>

              <div className="md:col-span-2">
                <label htmlFor="pt-points" className="mb-1 block text-xs font-medium text-[#475569]">
                  Bobot Poin
                </label>
                <input
                  id="pt-points"
                  type="number"
                  min={1}
                  required
                  className={`${inputCls} tabular-nums`}
                  value={ptPoints}
                  onChange={(e) => setPtPoints(e.target.value)}
                />
              </div>

              <div className="md:col-span-7">
                <label htmlFor="pt-notes" className="mb-1 block text-xs font-medium text-[#475569]">
                  Catatan Tambahan (Opsional)
                </label>
                <input
                  id="pt-notes"
                  type="text"
                  placeholder="Tindak lanjut atau keterangan pembinaan..."
                  className={inputCls}
                  value={ptNotes}
                  onChange={(e) => setPtNotes(e.target.value)}
                />
              </div>

              <div className="flex items-end md:col-span-3">
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs font-medium text-[#334155]">
                  <input
                    type="checkbox"
                    checked={ptShareParent}
                    onChange={(e) => setPtShareParent(e.target.checked)}
                    className="h-4 w-4 accent-[#0F766E]"
                  />
                  <span>Tampilkan di Portal Wali Murid</span>
                </label>
              </div>

              <div className="flex items-end md:col-span-2">
                <button
                  type="submit"
                  disabled={savingPoint || activeStudents.length === 0}
                  className={`${btnPrimary} w-full`}
                >
                  <Save className="h-4 w-4" aria-hidden="true" />
                  <span>{savingPoint ? 'Menyimpan...' : 'Simpan Poin'}</span>
                </button>
              </div>
            </form>
          </Card>

          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] px-4 py-3">
              <h3 className="text-sm font-semibold text-[#0F172A]">
                Riwayat Poin Perilaku & Prestasi ({behaviorPoints.length})
              </h3>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Filter Kategori Poin"
                  className={`${inputCls} w-auto py-1.5 text-xs`}
                  value={pointCategoryFilter}
                  onChange={(e) =>
                    setPointCategoryFilter(e.target.value as 'ALL' | BehaviorPointCategory)
                  }
                >
                  <option value="ALL">Semua Kategori</option>
                  <option value="pelanggaran">Pelanggaran (-)</option>
                  <option value="prestasi">Prestasi (+)</option>
                </select>
                <select
                  aria-label="Filter Rombel Poin"
                  className={`${inputCls} w-auto py-1.5 text-xs`}
                  value={selectedClass}
                  onChange={(e) => setSelectedClass(e.target.value)}
                >
                  <option value="ALL">Semua Rombel</option>
                  {classOptions.map((cls) => (
                    <option key={cls} value={cls}>
                      {cls}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {behaviorPoints.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<Award className="h-6 w-6" />}
                  title="Belum Ada Catatan Poin"
                  description="Gunakan form di atas untuk menambahkan poin prestasi atau pelanggaran kedisiplinan siswa."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-semibold text-[#475569]">
                      <th className="px-4 py-2.5">Waktu</th>
                      <th className="px-3 py-2.5">Siswa</th>
                      <th className="px-3 py-2.5">Rombel</th>
                      <th className="px-3 py-2.5">Kategori & Judul</th>
                      <th className="px-3 py-2.5 text-right">Poin</th>
                      <th className="px-3 py-2.5">Portal Wali</th>
                      <th className="px-4 py-2.5 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {behaviorPoints.map((row) => (
                      <tr key={row.id} className="hover:bg-[#F8FAFC]">
                        <td className="px-4 py-2.5 text-xs text-[#475569] tabular-nums">
                          {row.occurredAt}
                        </td>
                        <td className="px-3 py-2.5 font-medium text-[#0F172A]">{row.studentName}</td>
                        <td className="px-3 py-2.5 text-xs text-[#334155]">{row.className}</td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-[#0F172A]">{row.title}</div>
                          {row.notes && <div className="text-xs text-[#64748B]">{row.notes}</div>}
                        </td>
                        <td className="px-3 py-2.5 text-right font-bold tabular-nums">
                          <StatusBadge tone={row.points > 0 ? 'success' : 'danger'}>
                            {row.points > 0 ? `+${row.points}` : row.points}
                          </StatusBadge>
                        </td>
                        <td className="px-3 py-2.5 text-xs text-[#475569]">
                          {row.shareWithParent ? 'Tampil' : 'Internal BK'}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => void handleDeletePoint(row.id)}
                            aria-label={`Hapus poin ${row.title} milik ${row.studentName}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#FECACA] bg-white px-2.5 py-1 text-xs font-medium text-[#DC2626] transition hover:bg-[#FEF2F2]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Hapus</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 3: CETAK KARTU QR SISWA */}
      {tab === 'kartu_qr' && (
        <div className="space-y-4">
          <Card className="p-4 print:hidden">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <label htmlFor="qr-class" className="mb-1 block text-xs font-medium text-[#475569]">
                  Filter Rombel Kartu QR
                </label>
                <select
                  id="qr-class"
                  className={`${inputCls} w-auto min-w-[180px]`}
                  value={selectedClass}
                  onChange={(e) => setSelectedClass(e.target.value)}
                >
                  <option value="ALL">Semua Rombel Aktif ({activeStudents.length})</option>
                  {classOptions.map((cls) => (
                    <option key={cls} value={cls}>
                      {cls}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-[#475569]">
                  {qrCards.length} kartu • 8 kartu per lembar A4
                </span>
                <button
                  type="button"
                  onClick={() => window.print()}
                  disabled={qrCards.length === 0}
                  className={btnPrimary}
                >
                  <Printer className="h-4 w-4" aria-hidden="true" />
                  <span>Cetak / Simpan PDF</span>
                </button>
              </div>
            </div>
          </Card>

          {qrCards.length === 0 ? (
            <EmptyState
              icon={<QrCode className="h-6 w-6" />}
              title="Belum Ada Kartu QR Siswa"
              description="Tambahkan siswa aktif pada menu Data Siswa untuk mencetak Kartu QR absensi."
            />
          ) : (
            <div className="space-y-6">
              {qrCardPages.map((pageCards, pageIdx) => (
                <div
                  key={pageIdx}
                  className="rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-xs print:break-after-page print:border-0 print:p-0 print:shadow-none"
                >
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 print:grid-cols-2 print:gap-3">
                    {pageCards.map((card) => {
                      const qrSrc = qrSvgMap[card.studentUuid];
                      return (
                        <article
                          key={card.studentUuid}
                          className="flex break-inside-avoid items-center justify-between gap-3 rounded-xl border border-[#CBD5E1] bg-white p-3.5"
                        >
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex items-center gap-2 border-b border-[#E2E8F0] pb-1.5">
                              {schoolLogo ? (
                                <img
                                  src={schoolLogo}
                                  alt="Logo Sekolah"
                                  className="h-6 w-6 shrink-0 object-contain"
                                />
                              ) : (
                                <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[#F0FDFA] text-[#0F766E]">
                                  <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                                </div>
                              )}
                              <div className="min-w-0">
                                <p className="truncate text-[10px] font-bold uppercase tracking-wide text-[#0F766E]">
                                  Kartu Absensi BK
                                </p>
                                <p className="truncate text-[11px] font-semibold text-[#0F172A]">
                                  {settings.school_name || 'Satuan Pendidikan'}
                                </p>
                              </div>
                            </div>

                            <div>
                              <h3 className="truncate text-sm font-bold text-[#0F172A]">
                                {card.fullName}
                              </h3>
                              <p className="text-xs font-medium text-[#334155]">
                                Kelas {card.className}
                              </p>
                              <p className="text-[11px] text-[#64748B] tabular-nums">
                                NISN: {card.nisn || '-'}
                              </p>
                            </div>
                            <p className="truncate font-mono text-[9px] text-[#64748B]">
                              {card.qrPayload}
                            </p>
                          </div>

                          <div className="flex h-24 w-24 shrink-0 items-center justify-center rounded-lg border border-[#E2E8F0] bg-white p-1">
                            {qrSrc ? (
                              <img
                                src={qrSrc}
                                alt={`QR Absensi ${card.fullName}`}
                                className="h-full w-full object-contain"
                              />
                            ) : (
                              <QrCode className="h-8 w-8 text-[#94A3B8]" aria-hidden="true" />
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
