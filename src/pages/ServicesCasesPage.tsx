import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  BookOpen,
  CalendarClock,
  Download,
  FileSpreadsheet,
  Home,
  Inbox,
  Lock,
  MessageSquareHeart,
  Pencil,
  Plus,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { COUNSELING_APPROACHES } from '../data/bkInstruments';
import { InboxKioskView } from '../components/InboxKioskView';
import {
  Card,
  EmptyState,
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
import {
  createStudentInboxItem,
  deleteBehaviorLog,
  deleteCounselingRecord,
  deleteGuestBookEntry,
  deleteHomeVisit,
  deleteStudentInboxItem,
  importStudentInboxBatch,
  saveBehaviorLog,
  saveCounselingRecord,
  saveGuestBookEntry,
  saveHomeVisit,
  updateStudentInboxStatus,
} from '../db/queries';
import {
  buildDuplicateNameClassSet,
  formatStudentOptionLabel,
  resolveStudentMatch,
} from '../lib/bkLogic';
import { imageFileToPngDataUrl, pickAndReadBinaryFile, saveBinaryFile } from '../lib/files';
import { verifyPin } from '../lib/security';
import type {
  BehaviorCategory,
  BehaviorLog,
  CounselingRecord,
  CounselingServiceType,
  GuestBookEntry,
  HomeVisit,
  NavKey,
  SchoolSettings,
  Student,
  StudentInboxItem,
  StudentInboxStatus,
  VisitorRole,
} from '../types/models';

type ServiceTab = 'konseling' | 'inbox' | 'perilaku' | 'homevisit' | 'bukutamu' | 'agenda';

const todayIso = () => new Date().toISOString().slice(0, 10);

export interface PrefillCounselingRequest {
  studentId: number;
  serviceType?: CounselingServiceType;
  referral?: string;
  symptoms?: string;
  nextDate?: string;
}

export function ServicesCasesPage({
  db,
  settings,
  students,
  counselingRecords,
  studentInbox,
  behaviorLogs,
  homeVisits,
  guestBook,
  sensitiveUnlocked,
  onSetSensitiveUnlocked,
  prefillCounseling,
  onClearPrefillCounseling,
  onNavigate,
  onReload,
  notify,
}: {
  db: SqlExecutor;
  settings: SchoolSettings;
  students: Student[];
  counselingRecords: CounselingRecord[];
  studentInbox: StudentInboxItem[];
  behaviorLogs: BehaviorLog[];
  homeVisits: HomeVisit[];
  guestBook: GuestBookEntry[];
  sensitiveUnlocked: boolean;
  onSetSensitiveUnlocked: (unlocked: boolean) => void;
  prefillCounseling?: PrefillCounselingRequest | null;
  onClearPrefillCounseling?: () => void;
  onNavigate: (tab: NavKey) => void;
  onReload: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [tab, setTab] = useState<ServiceTab>('konseling');
  const [kioskMode, setKioskMode] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');

  // State 5.1 Rekam Konseling
  const [editingCounselingId, setEditingCounselingId] = useState<number | undefined>(undefined);
  const [cStudentId, setCStudentId] = useState<number>(0);
  const [cDate, setCDate] = useState(todayIso());
  const [cSessionNum, setCSessionNum] = useState(1);
  const [cServiceType, setCServiceType] = useState<CounselingServiceType>('Individu');
  const [cReferral, setCReferral] = useState('Datang Sendiri');
  const [cSymptoms, setCSymptoms] = useState('');
  const [cDiagnosis, setCDiagnosis] = useState('');
  const [cApproach, setCApproach] = useState(COUNSELING_APPROACHES[0].name);
  const [cTechnique, setCTechnique] = useState('');
  const [cSummary, setCSummary] = useState('');
  const [cFollowUp, setCFollowUp] = useState('');
  const [cNextDate, setCNextDate] = useState('');
  const [savingCounseling, setSavingCounseling] = useState(false);

  // State 5.2 Kotak Masalah filter & impor Excel/Google Form
  const [inboxFilter, setInboxFilter] = useState<'ALL' | StudentInboxStatus>('ALL');
  const [importingInbox, setImportingInbox] = useState(false);
  const [inboxImportSummary, setInboxImportSummary] = useState<{
    inserted: number;
    duplicates: number;
    skippedEmpty: number;
    unmatchedCount: number;
    unmatchedSamples: string[];
    ambiguousCount: number;
    ambiguousSamples: string[];
    duplicateNameClassNames: string[];
  } | null>(null);

  // State 5.3 Buku Perilaku
  const [bStudentId, setBStudentId] = useState<number>(0);
  const [bDate, setBDate] = useState(todayIso());
  const [bCategory, setBCategory] = useState<BehaviorCategory>('Pelanggaran');
  const [bDesc, setBDesc] = useState('');
  const [bPoints, setBPoints] = useState(15);
  const [bAction, setBAction] = useState('');

  // State 5.4 Home Visit
  const [hvStudentId, setHvStudentId] = useState<number>(0);
  const [hvDate, setHvDate] = useState(todayIso());
  const [hvAttendees, setHvAttendees] = useState('Guru BK, Wali Kelas, Orang Tua');
  const [hvFamilyCond, setHvFamilyCond] = useState('');
  const [hvFindings, setHvFindings] = useState('');
  const [hvAgreement, setHvAgreement] = useState('');
  const [hvPhoto, setHvPhoto] = useState('');

  // State 5.5 Buku Tamu
  const [gbDate, setGbDate] = useState(todayIso());
  const [gbName, setGbName] = useState('');
  const [gbRole, setGbRole] = useState<VisitorRole>('Orang Tua');
  const [gbStudentId, setGbStudentId] = useState<number>(0);
  const [gbPurpose, setGbPurpose] = useState('');
  const [gbFollowUp, setGbFollowUp] = useState('');

  const activeStudents = useMemo(() => students.filter((s) => s.status === 'Aktif'), [students]);
  const studentById = useMemo(() => new Map(students.map((s) => [s.id, s])), [students]);
  const duplicateNameClassSet = useMemo(() => buildDuplicateNameClassSet(students), [students]);
  const classes = useMemo(
    () => Array.from(new Set(activeStudents.map((s) => s.class_name))).sort((a, b) => a.localeCompare(b)),
    [activeStudents],
  );

  const selectedApproachObj = useMemo(
    () => COUNSELING_APPROACHES.find((a) => a.name === cApproach) ?? COUNSELING_APPROACHES[0],
    [cApproach],
  );

  const newInboxCount = useMemo(
    () => studentInbox.filter((i) => i.status === 'Baru').length,
    [studentInbox],
  );

  const filteredInbox = useMemo(() => {
    if (inboxFilter === 'ALL') return studentInbox;
    return studentInbox.filter((i) => i.status === inboxFilter);
  }, [studentInbox, inboxFilter]);

  const behaviorSummaryByStudent = useMemo(() => {
    const map = new Map<number, { violation: number; achievement: number }>();
    for (const log of behaviorLogs) {
      const cur = map.get(log.student_id) ?? { violation: 0, achievement: 0 };
      if (log.category === 'Pelanggaran') cur.violation += Math.abs(log.points);
      else cur.achievement += Math.abs(log.points);
      map.set(log.student_id, cur);
    }
    return map;
  }, [behaviorLogs]);

  const agendaFollowUps = useMemo(() => {
    return counselingRecords
      .filter((r) => Boolean(r.next_session_date))
      .slice()
      .sort((a, b) => a.next_session_date.localeCompare(b.next_session_date));
  }, [counselingRecords]);

  const pendingInboxRequests = useMemo(
    () => studentInbox.filter((i) => i.status !== 'Selesai'),
    [studentInbox],
  );

  function resetCounselingForm() {
    setEditingCounselingId(undefined);
    setCStudentId(0);
    setCDate(todayIso());
    setCSessionNum(1);
    setCServiceType('Individu');
    setCReferral('Datang Sendiri');
    setCSymptoms('');
    setCDiagnosis('');
    setCApproach(COUNSELING_APPROACHES[0].name);
    setCTechnique('');
    setCSummary('');
    setCFollowUp('');
    setCNextDate('');
  }

  function handlePickCounselingStudent(studentId: number) {
    setCStudentId(studentId);
    if (!editingCounselingId && studentId > 0) {
      const prevCount = counselingRecords.filter((r) => r.student_id === studentId).length;
      setCSessionNum(prevCount + 1);
    }
  }

  useEffect(() => {
    if (!prefillCounseling) return;
    setTab('konseling');
    setEditingCounselingId(undefined);
    setCStudentId(prefillCounseling.studentId);
    const prevCount = counselingRecords.filter(
      (r) => r.student_id === prefillCounseling.studentId,
    ).length;
    setCSessionNum(prevCount + 1);
    setCServiceType(prefillCounseling.serviceType ?? 'Individu');
    setCReferral(prefillCounseling.referral ?? 'Hasil Asesmen AKPD');
    setCSymptoms(prefillCounseling.symptoms ?? '');
    setCNextDate(prefillCounseling.nextDate ?? todayIso());
    onClearPrefillCounseling?.();
  }, [prefillCounseling, counselingRecords, onClearPrefillCounseling]);

  async function handleSaveCounseling(e: React.FormEvent) {
    e.preventDefault();
    if (!cStudentId) {
      notify('error', 'Pilih siswa konseli terlebih dahulu.');
      return;
    }
    setSavingCounseling(true);
    try {
      const approachValue = cTechnique ? `${cApproach} — Teknik: ${cTechnique}` : cApproach;
      await saveCounselingRecord(db, {
        id: editingCounselingId,
        student_id: cStudentId,
        session_date: cDate,
        session_number: cSessionNum,
        service_type: cServiceType,
        referral_source: cReferral,
        symptoms: cSymptoms,
        diagnosis: cDiagnosis,
        counseling_approach: approachValue,
        summary: cSummary,
        follow_up_plan: cFollowUp,
        next_session_date: cNextDate,
      });
      await onReload();
      resetCounselingForm();
      notify('success', 'Rekam sesi konseling berhasil disimpan secara rahasia.');
    } finally {
      setSavingCounseling(false);
    }
  }

  function resolveInboxStudent(item: StudentInboxItem): {
    student?: Student;
    ambiguous: boolean;
  } {
    const res = resolveStudentMatch(
      {
        nisn: item.nisn,
        nis: item.nis,
        fullName: item.student_name,
        className: item.class_name,
      },
      students,
      { allowNameOnlyFallback: !item.class_name.trim() },
    );
    if (res.kind === 'matched') return { student: res.student, ambiguous: false };
    return { student: undefined, ambiguous: res.kind === 'ambiguous' };
  }

  function startCounselingFromInbox(item: StudentInboxItem) {
    const resolved = resolveInboxStudent(item);
    resetCounselingForm();
    if (resolved.student) {
      handlePickCounselingStudent(resolved.student.id);
    }
    setCReferral(`Kotak Masalah (${item.student_name} / ${item.class_name})`);
    setCSymptoms(`[${item.category}] ${item.message}`);
    setTab('konseling');
    if (resolved.ambiguous) {
      notify(
        'info',
        `Terdapat beberapa siswa bernama "${item.student_name}" di kelas ${item.class_name}. Pilih konseli secara manual berdasarkan NISN/NIS.`,
      );
      return;
    }
    notify('info', 'Draf sesi konseling diisi dari Kotak Masalah. Lengkapi dan simpan.');
  }

  async function handleDownloadInboxTemplate() {
    const { buildInboxTemplateXlsxBytes } = await import('../lib/excel');
    const bytes = await buildInboxTemplateXlsxBytes();
    const saved = await saveBinaryFile('Template_Kotak_Masalah_GoogleForm_SI_Guru_BK.xlsx', bytes, {
      name: 'Excel Workbook',
      extensions: ['xlsx'],
    });
    if (saved) notify('success', 'Template Excel Kotak Masalah berhasil diunduh.');
  }

  async function handleImportInboxExcel() {
    setImportingInbox(true);
    try {
      const picked = await pickAndReadBinaryFile({
        name: 'Spreadsheet Kotak Masalah / Google Form',
        extensions: ['xlsx', 'xls', 'csv'],
      });
      if (!picked) return;
      const { parseInboxSpreadsheet } = await import('../lib/excel');
      const parsed = await parseInboxSpreadsheet(picked.data, students);
      if (parsed.rows.length === 0) {
        notify('error', 'Tidak ditemukan baris masalah/deskripsi valid pada berkas Excel/CSV tersebut.');
        return;
      }
      const res = await importStudentInboxBatch(db, parsed);
      setInboxImportSummary(res);
      await onReload();
      if (res.ambiguousCount > 0 || res.duplicateNameClassNames.length > 0) {
        notify(
          'info',
          `Impor Kotak Masalah: ${res.inserted} masuk, ${res.duplicates} duplikat dilewati, ${res.ambiguousCount} ambigu nama kembar tanpa NISN/NIS.`,
        );
      } else {
        notify(
          'success',
          `Impor Kotak Masalah selesai: ${res.inserted} masuk, ${res.duplicates} duplikat dilewati, ${res.unmatchedCount} belum cocok siswa.`,
        );
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal mengimpor respons Kotak Masalah.');
    } finally {
      setImportingInbox(false);
    }
  }

  async function handleSaveBehavior(e: React.FormEvent) {
    e.preventDefault();
    if (!bStudentId || !bDesc.trim()) {
      notify('error', 'Pilih siswa dan isi deskripsi perilaku.');
      return;
    }
    const mag = Math.max(1, Math.abs(Math.round(bPoints || 0)));
    const signedPoints = bCategory === 'Pelanggaran' ? -mag : mag;
    await saveBehaviorLog(db, {
      student_id: bStudentId,
      log_date: bDate,
      category: bCategory,
      description: bDesc.trim(),
      points: signedPoints,
      action_taken: bAction.trim(),
    });
    await onReload();
    setBDesc('');
    setBAction('');
    notify(
      'success',
      bCategory === 'Pelanggaran'
        ? `Pelanggaran (-${mag} poin) dicatat. Early Warning diperbarui otomatis.`
        : `Apresiasi prestasi (+${mag} poin) berhasil dicatat.`,
    );
  }

  async function handleHvPhotoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await imageFileToPngDataUrl(file);
      setHvPhoto(dataUrl);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal membaca foto dokumentasi.');
    }
  }

  async function handleSaveHomeVisit(e: React.FormEvent) {
    e.preventDefault();
    if (!hvStudentId) {
      notify('error', 'Pilih siswa sasaran Home Visit.');
      return;
    }
    await saveHomeVisit(db, {
      student_id: hvStudentId,
      visit_date: hvDate,
      attendees: hvAttendees.trim(),
      family_condition: hvFamilyCond.trim(),
      findings: hvFindings.trim(),
      agreement: hvAgreement.trim(),
      photo_path: hvPhoto,
    });
    await onReload();
    setHvFamilyCond('');
    setHvFindings('');
    setHvAgreement('');
    setHvPhoto('');
    notify('success', 'Catatan kunjungan rumah (Home Visit) berhasil disimpan.');
  }

  async function handleSaveGuestBook(e: React.FormEvent) {
    e.preventDefault();
    if (!gbName.trim() || !gbPurpose.trim()) {
      notify('error', 'Nama tamu dan keperluan wajib diisi.');
      return;
    }
    await saveGuestBookEntry(db, {
      visit_date: gbDate,
      visitor_name: gbName.trim(),
      visitor_role: gbRole,
      related_student_id: gbStudentId || null,
      purpose: gbPurpose.trim(),
      follow_up: gbFollowUp.trim(),
    });
    await onReload();
    setGbName('');
    setGbPurpose('');
    setGbFollowUp('');
    setGbStudentId(0);
    notify('success', 'Catatan buku tamu Ruang BK berhasil disimpan.');
  }

  if (kioskMode) {
    return (
      <InboxKioskView
        schoolName={settings.school_name}
        pinHash={settings.pin_hash}
        classes={classes}
        onSubmitMessage={async (payload) => {
          await createStudentInboxItem(db, payload);
          await onReload();
        }}
        onExit={() => {
          setKioskMode(false);
          // Kembali ke mode terkunci area sensitif bila PIN aktif agar siswa tak mengintip rekam konseling.
          if (settings.pin_hash) onSetSensitiveUnlocked(false);
        }}
      />
    );
  }

  if (settings.pin_hash && !sensitiveUnlocked) {
    return (
      <div className="space-y-5">
        <SectionHeader
          title="Layanan Konseling, Buku Tamu & Manajemen Kasus"
          subtitle="Modul 5 — Area Kerahasiaan Konseli (Kode Etik Bimbingan dan Konseling)."
        />
        <Card className="mx-auto max-w-md p-6">
          <div className="mb-4 flex items-center gap-3">
            <div className="rounded-xl bg-[#F0FDFA] p-2.5 text-[#0F766E]">
              <Lock className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-base font-bold text-[#0F172A]">Area Sensitif Terkunci</h2>
              <p className="text-xs text-[#475569]">
                Masukkan PIN 6 digit Guru BK untuk membuka rekam konseling & kasus siswa.
              </p>
            </div>
          </div>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setPinError('');
              const ok = await verifyPin(pinInput, settings.pin_hash);
              if (!ok) {
                setPinError('PIN salah. Akses rekam konseling ditolak.');
                return;
              }
              setPinInput('');
              onSetSensitiveUnlocked(true);
            }}
            className="space-y-3"
          >
            <div>
              <label htmlFor="sensitive-pin" className={labelCls}>PIN Keamanan (6 Digit)</label>
              <input
                id="sensitive-pin"
                type="password"
                inputMode="numeric"
                maxLength={6}
                required
                className={`${inputCls} text-center text-base tracking-[0.35em] tabular-nums`}
                value={pinInput}
                onChange={(e) => {
                  setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6));
                  if (pinError) setPinError('');
                }}
                placeholder="••••••"
              />
              {pinError && (
                <p role="alert" className="mt-1 text-xs font-medium text-[#DC2626]">
                  {pinError}
                </p>
              )}
            </div>
            <div className="flex gap-2">
              <button type="submit" className={`${btnPrimary} flex-1`}>
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                <span>Buka Area Konseling</span>
              </button>
              <button type="button" onClick={() => setKioskMode(true)} className={btnSecondary}>
                Mode Kios Siswa
              </button>
            </div>
          </form>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Layanan Konseling, Buku Tamu & Manajemen Kasus"
        subtitle="Modul 5 — Rekam konseling rahasia, Kotak Masalah Mode Kios, buku perilaku, Home Visit, dan agenda tindak lanjut."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone="teal" icon={<ShieldCheck className="h-3 w-3" />}>
              Area Kerahasiaan Konseli
            </StatusBadge>
            {settings.pin_hash ? (
              <button
                type="button"
                onClick={() => onSetSensitiveUnlocked(false)}
                className={btnSecondary}
              >
                <Lock className="h-4 w-4" aria-hidden="true" />
                <span>Kunci Halaman Ini</span>
              </button>
            ) : (
              <button type="button" onClick={() => onNavigate('pengaturan')} className={btnSecondary}>
                <ShieldAlert className="h-4 w-4 text-[#D97706]" aria-hidden="true" />
                <span>Aktifkan PIN Keamanan</span>
              </button>
            )}
            <button type="button" onClick={() => setKioskMode(true)} className={btnPrimary}>
              <MessageSquareHeart className="h-4 w-4" aria-hidden="true" />
              <span>Mode Kios Kotak Masalah</span>
            </button>
          </div>
        }
      />

      {!settings.pin_hash && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-xs text-[#92400E]"
        >
          <span>
            <strong>Perlindungan Asas Kerahasiaan:</strong> PIN 6 digit belum diaktifkan. Aktifkan PIN di Pengaturan agar data konseling di halaman ini terkunci otomatis.
          </span>
          <button
            type="button"
            onClick={() => onNavigate('pengaturan')}
            className="font-semibold text-[#0F766E] hover:underline"
          >
            Atur PIN Sekarang
          </button>
        </div>
      )}

      {/* Sub-Navigasi 6 Fitur Modul 5 */}
      <nav aria-label="Submenu Layanan dan Kasus" className="flex flex-wrap gap-2">
        {[
          { key: 'konseling' as ServiceTab, label: `5.1 Rekam Konseling (${counselingRecords.length})`, icon: MessageSquareHeart },
          { key: 'inbox' as ServiceTab, label: `5.2 Kotak Masalah (${newInboxCount} baru)`, icon: Inbox },
          { key: 'perilaku' as ServiceTab, label: `5.3 Kendali Perilaku (${behaviorLogs.length})`, icon: Award },
          { key: 'homevisit' as ServiceTab, label: `5.4 Home Visit (${homeVisits.length})`, icon: Home },
          { key: 'bukutamu' as ServiceTab, label: `5.5 Buku Tamu (${guestBook.length})`, icon: BookOpen },
          { key: 'agenda' as ServiceTab, label: `5.6 Agenda & Pengingat (${agendaFollowUps.length})`, icon: CalendarClock },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              aria-current={active ? 'page' : undefined}
              className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition ${
                active
                  ? 'bg-[#0F766E] text-white shadow-xs'
                  : 'border border-[#E2E8F0] bg-white text-[#334155] hover:bg-slate-50'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* ==================== 5.1 REKAM KONSELING ==================== */}
      {tab === 'konseling' && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-5">
          <Card className="p-5 xl:col-span-2">
            <h2 className="text-base font-semibold text-[#0F172A]">
              {editingCounselingId ? 'Edit Rekam Konseling' : 'Catat Sesi Layanan Konseling'}
            </h2>
            <form onSubmit={handleSaveCounseling} className="mt-4 space-y-3">
              <div>
                <label htmlFor="c-student" className={labelCls}>Konseli / Siswa *</label>
                <select
                  id="c-student"
                  required
                  className={inputCls}
                  value={cStudentId}
                  onChange={(e) => handlePickCounselingStudent(Number(e.target.value))}
                >
                  <option value={0}>-- Pilih siswa --</option>
                  {activeStudents.map((s) => (
                    <option key={s.id} value={s.id}>
                      {formatStudentOptionLabel(s, duplicateNameClassSet)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label htmlFor="c-date" className={labelCls}>Tanggal Sesi</label>
                  <input
                    id="c-date"
                    type="date"
                    required
                    className={inputCls}
                    value={cDate}
                    onChange={(e) => setCDate(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="c-num" className={labelCls}>Sesi Ke-</label>
                  <input
                    id="c-num"
                    type="number"
                    min={1}
                    className={`${inputCls} tabular-nums`}
                    value={cSessionNum}
                    onChange={(e) => setCSessionNum(Math.max(1, Number(e.target.value) || 1))}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="c-type" className={labelCls}>Jenis Layanan</label>
                  <select
                    id="c-type"
                    className={inputCls}
                    value={cServiceType}
                    onChange={(e) => setCServiceType(e.target.value as CounselingServiceType)}
                  >
                    <option value="Individu">Konseling Individu</option>
                    <option value="Kelompok">Konseling Kelompok</option>
                    <option value="Konsultasi">Konsultasi</option>
                    <option value="Mediasi">Mediasi</option>
                    <option value="Advokasi">Advokasi</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="c-ref" className={labelCls}>Sumber Rujukan</label>
                  <input
                    id="c-ref"
                    className={inputCls}
                    value={cReferral}
                    onChange={(e) => setCReferral(e.target.value)}
                    placeholder="Datang Sendiri / Wali Kelas"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="c-sym" className={labelCls}>Deskripsi Gejala / Masalah</label>
                <textarea
                  id="c-sym"
                  rows={2}
                  className={inputCls}
                  value={cSymptoms}
                  onChange={(e) => setCSymptoms(e.target.value)}
                  placeholder="Keluhan yang disampaikan konseli..."
                />
              </div>

              <div>
                <label htmlFor="c-diag" className={labelCls}>Analisis Diagnosis</label>
                <input
                  id="c-diag"
                  className={inputCls}
                  value={cDiagnosis}
                  onChange={(e) => setCDiagnosis(e.target.value)}
                  placeholder="Akar penyebab & faktor pemicu..."
                />
              </div>

              <div>
                <label htmlFor="c-approach" className={labelCls}>Pendekatan Konseling (BK Instruments)</label>
                <select
                  id="c-approach"
                  className={inputCls}
                  value={cApproach}
                  onChange={(e) => {
                    setCApproach(e.target.value);
                    setCTechnique('');
                  }}
                >
                  {COUNSELING_APPROACHES.map((ap) => (
                    <option key={ap.name} value={ap.name}>
                      {ap.name}
                    </option>
                  ))}
                </select>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {selectedApproachObj.techniques.map((tech) => (
                    <button
                      key={tech}
                      type="button"
                      onClick={() => setCTechnique((cur) => (cur === tech ? '' : tech))}
                      className={`rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                        cTechnique === tech
                          ? 'border-[#0F766E] bg-[#0F766E] text-white'
                          : 'border-[#CBD5E1] bg-[#F8FAFC] text-[#334155] hover:bg-slate-100'
                      }`}
                    >
                      {tech}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="c-sum" className={labelCls}>Kesepakatan / Komitmen Hasil</label>
                <textarea
                  id="c-sum"
                  rows={2}
                  className={inputCls}
                  value={cSummary}
                  onChange={(e) => setCSummary(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div>
                  <label htmlFor="c-plan" className={labelCls}>Rencana Tindak Lanjut</label>
                  <input
                    id="c-plan"
                    className={inputCls}
                    value={cFollowUp}
                    onChange={(e) => setCFollowUp(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="c-next" className={labelCls}>Jadwal Sesi Berikutnya</label>
                  <input
                    id="c-next"
                    type="date"
                    className={inputCls}
                    value={cNextDate}
                    onChange={(e) => setCNextDate(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex gap-2 pt-1">
                {editingCounselingId && (
                  <button type="button" onClick={resetCounselingForm} className={btnSecondary}>
                    Batal Edit
                  </button>
                )}
                <button type="submit" disabled={savingCounseling} className={`${btnPrimary} flex-1`}>
                  <Save className="h-4 w-4" aria-hidden="true" />
                  <span>{savingCounseling ? 'Menyimpan...' : 'Simpan Rekam Konseling'}</span>
                </button>
              </div>
            </form>
          </Card>

          <Card className="p-5 xl:col-span-3">
            <h2 className="text-base font-semibold text-[#0F172A]">Riwayat Layanan Konseling</h2>
            {counselingRecords.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  icon={<MessageSquareHeart className="h-6 w-6" />}
                  title="Belum Ada Rekam Konseling"
                  description="Catat sesi konseling individu, kelompok, mediasi, atau konsultasi pada formulir di samping."
                />
              </div>
            ) : (
              <ul className="mt-4 space-y-3">
                {counselingRecords.map((rec) => {
                  const st = studentById.get(rec.student_id);
                  return (
                    <li key={rec.id} className="rounded-xl border border-[#E2E8F0] p-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-[#0F172A]">
                              {st ? formatStudentOptionLabel(st, duplicateNameClassSet) : 'Siswa (-)'}
                            </span>
                            <SyncedNewBadge syncedAt={rec.synced_at} />
                            <StatusBadge tone="teal">
                              {rec.service_type} • Pertemuan #{rec.session_number}
                            </StatusBadge>
                          </div>
                          <p className="mt-1 text-xs text-[#64748B] tabular-nums">
                            {rec.session_date} • Rujukan: {rec.referral_source || '-'}
                          </p>
                        </div>
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingCounselingId(rec.id);
                              setCStudentId(rec.student_id);
                              setCDate(rec.session_date);
                              setCSessionNum(rec.session_number);
                              setCServiceType(rec.service_type);
                              setCReferral(rec.referral_source);
                              setCSymptoms(rec.symptoms);
                              setCDiagnosis(rec.diagnosis);
                              const [baseAp, techPart] = rec.counseling_approach.split(' — Teknik: ');
                              setCApproach(baseAp || COUNSELING_APPROACHES[0].name);
                              setCTechnique(techPart ?? '');
                              setCSummary(rec.summary);
                              setCFollowUp(rec.follow_up_plan);
                              setCNextDate(rec.next_session_date);
                            }}
                            aria-label="Edit sesi konseling"
                            className={`${btnSecondary} px-2.5 py-1.5 text-xs`}
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              if (!window.confirm('Hapus rekam sesi konseling ini?')) return;
                              await deleteCounselingRecord(db, rec.id);
                              await onReload();
                            }}
                            aria-label="Hapus sesi konseling"
                            className={`${btnDanger} px-2.5 py-1.5 text-xs`}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                      <div className="mt-2.5 space-y-1 text-xs text-[#334155]">
                        <p><strong>Pendekatan:</strong> {rec.counseling_approach}</p>
                        {rec.symptoms && <p><strong>Gejala:</strong> {rec.symptoms}</p>}
                        {rec.diagnosis && <p><strong>Diagnosis:</strong> {rec.diagnosis}</p>}
                        {rec.summary && <p><strong>Komitmen Hasil:</strong> {rec.summary}</p>}
                        {(rec.follow_up_plan || rec.next_session_date) && (
                          <p className="text-[#0F766E]">
                            <strong>Tindak Lanjut:</strong> {rec.follow_up_plan || '-'}{' '}
                            {rec.next_session_date ? `(Jadwal: ${rec.next_session_date})` : ''}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      )}

      {/* ==================== 5.2 KOTAK MASALAH ==================== */}
      {tab === 'inbox' && (
        <div className="space-y-4">
          <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex flex-wrap items-center gap-2">
              {(['ALL', 'Baru', 'Dijadwalkan', 'Selesai'] as const).map((statusKey) => (
                <button
                  key={statusKey}
                  type="button"
                  onClick={() => setInboxFilter(statusKey)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                    inboxFilter === statusKey
                      ? 'bg-[#0F766E] text-white'
                      : 'border border-[#CBD5E1] bg-white text-[#334155]'
                  }`}
                >
                  {statusKey === 'ALL' ? `Semua (${studentInbox.length})` : statusKey}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => void handleDownloadInboxTemplate()} className={btnSecondary}>
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>Template Excel</span>
              </button>
              <button
                type="button"
                disabled={importingInbox}
                onClick={() => void handleImportInboxExcel()}
                className={btnSecondary}
              >
                <FileSpreadsheet className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                <span>{importingInbox ? 'Mengimpor...' : 'Impor Excel / Google Form'}</span>
              </button>
              <button type="button" onClick={() => setKioskMode(true)} className={btnPrimary}>
                <MessageSquareHeart className="h-4 w-4" aria-hidden="true" />
                <span>Buka Mode Kios Kotak Masalah</span>
              </button>
            </div>
          </Card>

          {inboxImportSummary && (
            <div className="rounded-xl border border-[#99F6E4] bg-[#F0FDFA] px-4 py-3 text-xs text-[#0F172A]">
              <p className="font-semibold text-[#0F766E]">
                Ringkasan Impor Kotak Masalah: {inboxImportSummary.inserted} pesan baru masuk •{' '}
                {inboxImportSummary.duplicates} duplikat dilewati • {inboxImportSummary.skippedEmpty} baris kosong dilewati.
              </p>
              {inboxImportSummary.duplicateNameClassNames.length > 0 && (
                <p className="mt-1 text-[#B45309]">
                  Ditemukan siswa bernama + kelas sama di data siswa/berkas ({inboxImportSummary.duplicateNameClassNames.slice(0, 5).join(', ')}
                  {inboxImportSummary.duplicateNameClassNames.length > 5 ? ', ...' : ''}) — pencocokan mengutamakan NISN/NIS.
                </p>
              )}
              {inboxImportSummary.ambiguousCount > 0 && (
                <p className="mt-1 text-[#B45309]">
                  {inboxImportSummary.ambiguousCount} pesan memiliki nama+kelas kembar tanpa NISN/NIS sehingga tidak otomatis ditautkan (verifikasi manual):{' '}
                  {inboxImportSummary.ambiguousSamples.join(', ')}.
                </p>
              )}
              {inboxImportSummary.unmatchedCount > 0 && (
                <p className="mt-1 text-[#B45309]">
                  {inboxImportSummary.unmatchedCount} baris belum cocok persis dengan Data Siswa tetap disimpan agar tidak hilang:{' '}
                  {inboxImportSummary.unmatchedSamples.join(', ')}.
                </p>
              )}
            </div>
          )}

          {filteredInbox.length === 0 ? (
            <EmptyState
              icon={<Inbox className="h-6 w-6" />}
              title="Antrean Kotak Masalah Kosong"
              description="Aktifkan Mode Kios Kotak Masalah atau impor respons Google Form (.xlsx/.csv) agar siswa dapat menyampaikan curhat secara rahasia."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <button type="button" onClick={() => void handleImportInboxExcel()} className={btnSecondary}>
                    Impor Google Form / Excel
                  </button>
                  <button type="button" onClick={() => setKioskMode(true)} className={btnPrimary}>
                    Buka Mode Kios Siswa
                  </button>
                </div>
              }
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {filteredInbox.map((item) => {
                const { student: matchedStudent, ambiguous: isAmbiguous } = resolveInboxStudent(item);
                const urgency = item.urgency ?? 'Sedang';
                return (
                  <Card key={item.id} className="p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="font-semibold text-[#0F172A]">
                            {item.student_name}{' '}
                            <span className="text-xs font-normal text-[#475569]">({item.class_name})</span>
                          </p>
                          <SyncedNewBadge syncedAt={item.synced_at} />
                          {isAmbiguous ? (
                            <StatusBadge tone="warning">Nama kembar — verifikasi NISN/NIS</StatusBadge>
                          ) : !matchedStudent ? (
                            <StatusBadge tone="warning">Belum cocok di Data Siswa</StatusBadge>
                          ) : null}
                        </div>
                        <p className="mt-0.5 text-xs text-[#0F766E]">
                          {item.category} • {item.preferred_time || 'Kapan saja'}
                          {item.reported_at ? ` • Lapor: ${item.reported_at}` : ''}
                        </p>
                        {(item.nisn || item.nis || item.contact) && (
                          <p className="mt-0.5 text-[11px] text-[#64748B] tabular-nums">
                            {[
                              item.nisn ? `NISN: ${item.nisn}` : '',
                              item.nis ? `NIS: ${item.nis}` : '',
                              item.contact ? `Kontak: ${item.contact}` : '',
                            ]
                              .filter(Boolean)
                              .join(' • ')}
                          </p>
                        )}
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <StatusBadge
                          tone={
                            item.status === 'Baru'
                              ? 'danger'
                              : item.status === 'Dijadwalkan'
                                ? 'warning'
                                : 'success'
                          }
                        >
                          {item.status}
                        </StatusBadge>
                        <StatusBadge
                          tone={urgency === 'Tinggi' ? 'danger' : urgency === 'Rendah' ? 'neutral' : 'teal'}
                        >
                          Urgensi: {urgency}
                        </StatusBadge>
                      </div>
                    </div>
                    <p className="mt-3 rounded-lg bg-[#F8FAFC] p-3 text-xs leading-relaxed text-[#0F172A]">
                      {item.message}
                    </p>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex gap-1.5">
                        {(['Baru', 'Dijadwalkan', 'Selesai'] as StudentInboxStatus[]).map((st) => (
                          <button
                            key={st}
                            type="button"
                            onClick={async () => {
                              await updateStudentInboxStatus(db, item.id, st);
                              await onReload();
                            }}
                            className={`rounded border px-2 py-1 text-[11px] font-medium ${
                              item.status === st
                                ? 'border-[#0F766E] bg-[#F0FDFA] text-[#0F766E]'
                                : 'border-[#E2E8F0] bg-white text-[#475569] hover:bg-slate-50'
                            }`}
                          >
                            {st}
                          </button>
                        ))}
                      </div>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => startCounselingFromInbox(item)}
                          className={`${btnSecondary} px-2.5 py-1 text-xs`}
                        >
                          Tindak Lanjut
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await deleteStudentInboxItem(db, item.id);
                            await onReload();
                          }}
                          aria-label="Hapus pesan kotak masalah"
                          className={`${btnDanger} px-2 py-1 text-xs`}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ==================== 5.3 BUKU KENDALI PERILAKU ==================== */}
      {tab === 'perilaku' && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-5">
          <Card className="p-5 xl:col-span-2">
            <h2 className="text-base font-semibold text-[#0F172A]">Catat Pelanggaran / Apresiasi</h2>
            <p className="mt-0.5 text-xs text-[#475569]">
              Akumulasi poin pelanggaran ≥ 50 atau alpa ≥ 3× otomatis memicu Early Warning System.
            </p>
            <form onSubmit={handleSaveBehavior} className="mt-4 space-y-3">
              <div>
                <label htmlFor="b-student" className={labelCls}>Siswa *</label>
                <select
                  id="b-student"
                  required
                  className={inputCls}
                  value={bStudentId}
                  onChange={(e) => setBStudentId(Number(e.target.value))}
                >
                  <option value={0}>-- Pilih siswa --</option>
                  {activeStudents.map((s) => (
                    <option key={s.id} value={s.id}>
                      {formatStudentOptionLabel(s, duplicateNameClassSet)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label htmlFor="b-cat" className={labelCls}>Kategori</label>
                  <select
                    id="b-cat"
                    className={inputCls}
                    value={bCategory}
                    onChange={(e) => setBCategory(e.target.value as BehaviorCategory)}
                  >
                    <option value="Pelanggaran">Pelanggaran (−)</option>
                    <option value="Prestasi">Prestasi (+)</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="b-pts" className={labelCls}>Besar Poin</label>
                  <input
                    id="b-pts"
                    type="number"
                    min={1}
                    max={200}
                    className={`${inputCls} tabular-nums`}
                    value={bPoints}
                    onChange={(e) => setBPoints(Number(e.target.value) || 5)}
                  />
                </div>
                <div>
                  <label htmlFor="b-date" className={labelCls}>Tanggal</label>
                  <input
                    id="b-date"
                    type="date"
                    className={inputCls}
                    value={bDate}
                    onChange={(e) => setBDate(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <label htmlFor="b-desc" className={labelCls}>Deskripsi Kejadian / Prestasi *</label>
                <textarea
                  id="b-desc"
                  required
                  rows={2}
                  className={inputCls}
                  placeholder="Contoh: Alpa tanpa keterangan / Juara 1 Lomba Karya Ilmiah"
                  value={bDesc}
                  onChange={(e) => setBDesc(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="b-act" className={labelCls}>Tindakan / Pembinaan</label>
                <input
                  id="b-act"
                  className={inputCls}
                  value={bAction}
                  onChange={(e) => setBAction(e.target.value)}
                  placeholder="Teguran lisan / Pembinaan / Piagam apresiasi"
                />
              </div>
              <button type="submit" className={`${btnPrimary} w-full`}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Simpan Catatan Perilaku</span>
              </button>
            </form>
          </Card>

          <Card className="p-5 xl:col-span-3">
            <h2 className="text-base font-semibold text-[#0F172A]">Log Buku Kendali Perilaku</h2>
            {behaviorLogs.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  icon={<Award className="h-6 w-6" />}
                  title="Belum Ada Catatan Perilaku"
                  description="Catat perilaku positif maupun pelanggaran tata tertib untuk menjaga rekam jejak siswa yang berimbang."
                />
              </div>
            ) : (
              <div className="mt-4 overflow-x-auto rounded-lg border border-[#E2E8F0]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]">
                    <tr>
                      <th className="px-3 py-2.5">Tanggal & Siswa</th>
                      <th className="px-3 py-2.5">Catatan</th>
                      <th className="px-3 py-2.5 text-right">Poin</th>
                      <th className="px-3 py-2.5 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {behaviorLogs.map((log) => {
                      const st = studentById.get(log.student_id);
                      const sum = behaviorSummaryByStudent.get(log.student_id);
                      const isEwsTriggered = (sum?.violation ?? 0) >= 50;
                      return (
                        <tr key={log.id} className="hover:bg-slate-50">
                          <td className="px-3 py-2.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="font-semibold text-[#0F172A]">
                                {st ? formatStudentOptionLabel(st, duplicateNameClassSet) : 'Siswa (-)'}
                              </p>
                              <SyncedNewBadge syncedAt={log.synced_at} />
                            </div>
                            <p className="text-[11px] text-[#64748B] tabular-nums">{log.log_date}</p>
                            {isEwsTriggered && (
                              <span className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-semibold text-[#DC2626]">
                                <AlertTriangle className="h-3 w-3" /> Total Pelanggaran {sum?.violation} (EWS)
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <StatusBadge tone={log.category === 'Pelanggaran' ? 'danger' : 'success'}>
                              {log.category}
                            </StatusBadge>
                            <p className="mt-1 text-[#0F172A]">{log.description}</p>
                            {log.action_taken && (
                              <p className="text-[11px] text-[#64748B]">Tindak lanjut: {log.action_taken}</p>
                            )}
                          </td>
                          <td
                            className={`px-3 py-2.5 text-right font-bold tabular-nums ${
                              log.category === 'Pelanggaran' ? 'text-[#DC2626]' : 'text-[#059669]'
                            }`}
                          >
                            {log.category === 'Pelanggaran'
                              ? `-${Math.abs(log.points)}`
                              : `+${Math.abs(log.points)}`}
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <button
                              type="button"
                              onClick={async () => {
                                await deleteBehaviorLog(db, log.id);
                                await onReload();
                              }}
                              aria-label="Hapus catatan perilaku"
                              className={`${btnDanger} p-1.5`}
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* ==================== 5.4 HOME VISIT ==================== */}
      {tab === 'homevisit' && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-5">
          <Card className="p-5 xl:col-span-2">
            <h2 className="text-base font-semibold text-[#0F172A]">Catat Kunjungan Rumah (Home Visit)</h2>
            <form onSubmit={handleSaveHomeVisit} className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="hv-student" className={labelCls}>Siswa *</label>
                  <select
                    id="hv-student"
                    required
                    className={inputCls}
                    value={hvStudentId}
                    onChange={(e) => setHvStudentId(Number(e.target.value))}
                  >
                    <option value={0}>-- Pilih siswa --</option>
                    {activeStudents.map((s) => (
                      <option key={s.id} value={s.id}>
                        {formatStudentOptionLabel(s, duplicateNameClassSet)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="hv-date" className={labelCls}>Tanggal Kunjungan</label>
                  <input
                    id="hv-date"
                    type="date"
                    required
                    className={inputCls}
                    value={hvDate}
                    onChange={(e) => setHvDate(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <label htmlFor="hv-att" className={labelCls}>Pihak yang Ditemui / Petugas</label>
                <input
                  id="hv-att"
                  className={inputCls}
                  value={hvAttendees}
                  onChange={(e) => setHvAttendees(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="hv-fam" className={labelCls}>Kondisi Lingkungan Keluarga</label>
                <textarea
                  id="hv-fam"
                  rows={2}
                  className={inputCls}
                  value={hvFamilyCond}
                  onChange={(e) => setHvFamilyCond(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="hv-find" className={labelCls}>Temuan Lapangan / Konferensi Kasus</label>
                <textarea
                  id="hv-find"
                  rows={2}
                  className={inputCls}
                  value={hvFindings}
                  onChange={(e) => setHvFindings(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="hv-agr" className={labelCls}>Kesepakatan & Tindak Lanjut</label>
                <textarea
                  id="hv-agr"
                  rows={2}
                  className={inputCls}
                  value={hvAgreement}
                  onChange={(e) => setHvAgreement(e.target.value)}
                />
              </div>
              <div>
                <span className={labelCls}>Foto Dokumentasi Lokal (Opsional)</span>
                <div className="flex flex-wrap items-center gap-3">
                  <label className={`${btnSecondary} cursor-pointer text-xs`}>
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Pilih Foto</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={handleHvPhotoUpload}
                      className="sr-only"
                    />
                  </label>
                  {hvPhoto && (
                    <div className="flex items-center gap-2">
                      <img src={hvPhoto} alt="Pratinjau foto Home Visit" className="h-12 w-12 rounded border object-cover" />
                      <button
                        type="button"
                        onClick={() => setHvPhoto('')}
                        className="text-xs font-medium text-[#DC2626] hover:underline"
                      >
                        Hapus
                      </button>
                    </div>
                  )}
                </div>
              </div>
              <button type="submit" className={`${btnPrimary} w-full`}>
                <Save className="h-4 w-4" aria-hidden="true" />
                <span>Simpan Log Home Visit</span>
              </button>
            </form>
          </Card>

          <Card className="p-5 xl:col-span-3">
            <h2 className="text-base font-semibold text-[#0F172A]">Riwayat Kunjungan Rumah</h2>
            {homeVisits.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  icon={<Home className="h-6 w-6" />}
                  title="Belum Ada Catatan Home Visit"
                  description="Catat hasil kunjungan rumah bersama wali kelas dan orang tua beserta foto dokumentasi lokal."
                />
              </div>
            ) : (
              <ul className="mt-4 space-y-3">
                {homeVisits.map((hv) => {
                  const st = studentById.get(hv.student_id);
                  return (
                    <li key={hv.id} className="rounded-xl border border-[#E2E8F0] p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="font-semibold text-[#0F172A]">
                              {st ? formatStudentOptionLabel(st, duplicateNameClassSet) : 'Siswa (-)'}
                            </p>
                            <SyncedNewBadge syncedAt={hv.synced_at} />
                          </div>
                          <p className="text-xs text-[#64748B] tabular-nums">
                            {hv.visit_date} • Ditemui: {hv.attendees || '-'}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            await deleteHomeVisit(db, hv.id);
                            await onReload();
                          }}
                          aria-label="Hapus catatan Home Visit"
                          className={`${btnDanger} p-1.5`}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                      <div className="mt-2.5 flex flex-col gap-3 sm:flex-row">
                        <div className="flex-1 space-y-1 text-xs text-[#334155]">
                          {hv.family_condition && <p><strong>Kondisi Keluarga:</strong> {hv.family_condition}</p>}
                          {hv.findings && <p><strong>Temuan:</strong> {hv.findings}</p>}
                          {hv.agreement && <p className="text-[#0F766E]"><strong>Kesepakatan:</strong> {hv.agreement}</p>}
                        </div>
                        {hv.photo_path && (
                          <img
                            src={hv.photo_path}
                            alt={`Dokumentasi Home Visit ${st?.full_name ?? ''}`}
                            className="h-24 w-28 shrink-0 rounded-lg border border-[#E2E8F0] object-cover"
                          />
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      )}

      {/* ==================== 5.5 BUKU TAMU ==================== */}
      {tab === 'bukutamu' && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-5">
          <Card className="p-5 xl:col-span-2">
            <h2 className="text-base font-semibold text-[#0F172A]">Catat Buku Tamu Ruang BK</h2>
            <form onSubmit={handleSaveGuestBook} className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="gb-date" className={labelCls}>Tanggal</label>
                  <input
                    id="gb-date"
                    type="date"
                    required
                    className={inputCls}
                    value={gbDate}
                    onChange={(e) => setGbDate(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="gb-role" className={labelCls}>Peran Tamu</label>
                  <select
                    id="gb-role"
                    className={inputCls}
                    value={gbRole}
                    onChange={(e) => setGbRole(e.target.value as VisitorRole)}
                  >
                    <option value="Orang Tua">Orang Tua / Wali</option>
                    <option value="Wali Kelas">Wali Kelas</option>
                    <option value="Guru Mapel">Guru Mapel</option>
                    <option value="Tamu">Tamu Eksternal</option>
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="gb-name" className={labelCls}>Nama Pengunjung *</label>
                <input
                  id="gb-name"
                  required
                  className={inputCls}
                  value={gbName}
                  onChange={(e) => setGbName(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="gb-student" className={labelCls}>Siswa Terkait (Opsional)</label>
                <select
                  id="gb-student"
                  className={inputCls}
                  value={gbStudentId}
                  onChange={(e) => setGbStudentId(Number(e.target.value))}
                >
                  <option value={0}>-- Tidak terkait siswa spesifik --</option>
                  {activeStudents.map((s) => (
                    <option key={s.id} value={s.id}>
                      {formatStudentOptionLabel(s, duplicateNameClassSet)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="gb-purpose" className={labelCls}>Pokok Konsultasi / Keperluan *</label>
                <textarea
                  id="gb-purpose"
                  required
                  rows={2}
                  className={inputCls}
                  value={gbPurpose}
                  onChange={(e) => setGbPurpose(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="gb-follow" className={labelCls}>Tindak Lanjut</label>
                <input
                  id="gb-follow"
                  className={inputCls}
                  value={gbFollowUp}
                  onChange={(e) => setGbFollowUp(e.target.value)}
                />
              </div>
              <button type="submit" className={`${btnPrimary} w-full`}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Simpan Buku Tamu</span>
              </button>
            </form>
          </Card>

          <Card className="p-5 xl:col-span-3">
            <h2 className="text-base font-semibold text-[#0F172A]">Daftar Kunjungan & Konsultasi Tamu</h2>
            {guestBook.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  icon={<BookOpen className="h-6 w-6" />}
                  title="Buku Tamu Masih Kosong"
                  description="Setiap konsultasi orang tua, wali kelas, maupun guru mapel di Ruang BK tercatat sebagai bukti layanan e-Kinerja."
                />
              </div>
            ) : (
              <ul className="mt-4 space-y-2.5">
                {guestBook.map((g) => {
                  const st = g.related_student_id ? studentById.get(g.related_student_id) : null;
                  return (
                    <li key={g.id} className="flex items-start justify-between gap-3 rounded-xl border border-[#E2E8F0] p-3.5 text-xs">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-[#0F172A]">{g.visitor_name}</span>
                          <SyncedNewBadge syncedAt={g.synced_at} />
                          <StatusBadge tone="teal">{g.visitor_role}</StatusBadge>
                          <span className="text-[#64748B] tabular-nums">{g.visit_date}</span>
                        </div>
                        {st && (
                          <p className="mt-1 text-[#475569]">
                            Siswa terkait: <strong>{formatStudentOptionLabel(st, duplicateNameClassSet)}</strong>
                          </p>
                        )}
                        <p className="mt-1 text-[#0F172A]">{g.purpose}</p>
                        {g.follow_up && <p className="mt-0.5 text-[#0F766E]">Tindak lanjut: {g.follow_up}</p>}
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await deleteGuestBookEntry(db, g.id);
                          await onReload();
                        }}
                        aria-label="Hapus entri buku tamu"
                        className={`${btnDanger} p-1.5`}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      )}

      {/* ==================== 5.6 AGENDA & PENGINGAT ==================== */}
      {tab === 'agenda' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card className="p-5">
            <h2 className="text-base font-semibold text-[#0F172A]">
              Jadwal Tindak Lanjut Konseling ({agendaFollowUps.length})
            </h2>
            <p className="mt-0.5 text-xs text-[#475569]">
              Ditarik otomatis dari tanggal sesi berikutnya (`next_session_date`) pada rekam konseling.
            </p>
            {agendaFollowUps.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  icon={<CalendarClock className="h-6 w-6" />}
                  title="Tidak Ada Jadwal Tindak Lanjut"
                  description="Isi kolom 'Jadwal Sesi Berikutnya' saat mencatat konseling untuk memunculkan pengingat otomatis."
                />
              </div>
            ) : (
              <ul className="mt-4 space-y-2.5">
                {agendaFollowUps.map((rec) => {
                  const st = studentById.get(rec.student_id);
                  const isDueOrOverdue = rec.next_session_date <= todayIso();
                  return (
                    <li key={rec.id} className="flex items-center justify-between gap-3 rounded-xl border border-[#E2E8F0] p-3.5 text-xs">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-[#0F172A]">
                            {st ? formatStudentOptionLabel(st, duplicateNameClassSet) : 'Siswa (-)'}
                          </span>
                          <SyncedNewBadge syncedAt={rec.synced_at} />
                          <StatusBadge tone={isDueOrOverdue ? 'danger' : 'teal'}>
                            {rec.next_session_date}
                          </StatusBadge>
                        </div>
                        <p className="mt-1 text-[#475569]">
                          Rencana: {rec.follow_up_plan || rec.summary || 'Sesi lanjutan'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          resetCounselingForm();
                          handlePickCounselingStudent(rec.student_id);
                          setCServiceType(rec.service_type);
                          setCReferral(`Tindak Lanjut Sesi #${rec.session_number}`);
                          setTab('konseling');
                        }}
                        className={btnSecondary}
                      >
                        Catat Sesi
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <Card className="p-5">
            <h2 className="text-base font-semibold text-[#0F172A]">
              Permohonan Kotak Masalah Menunggu ({pendingInboxRequests.length})
            </h2>
            <p className="mt-0.5 text-xs text-[#475569]">
              Pengajuan siswa berstatus `Baru` atau `Dijadwalkan`.
            </p>
            {pendingInboxRequests.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  icon={<Inbox className="h-6 w-6" />}
                  title="Semua Pengajuan Sudah Ditangani"
                  description="Tidak ada permohonan konseling siswa yang tertunda."
                />
              </div>
            ) : (
              <ul className="mt-4 space-y-2.5">
                {pendingInboxRequests.map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-3 rounded-xl border border-[#E2E8F0] p-3.5 text-xs">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-[#0F172A]">
                          {item.student_name} ({item.class_name})
                          {(item.nisn || item.nis)
                            ? ` • ${item.nisn ? `NISN ${item.nisn}` : `NIS ${item.nis}`}`
                            : ''}
                        </span>
                        <StatusBadge tone={item.status === 'Baru' ? 'danger' : 'warning'}>
                          {item.status}
                        </StatusBadge>
                      </div>
                      <p className="mt-1 text-[#475569]">
                        {item.category} • {item.preferred_time}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => startCounselingFromInbox(item)}
                      className={btnSecondary}
                    >
                      Tindak Lanjut
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
