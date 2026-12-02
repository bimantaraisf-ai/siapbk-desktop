import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  BarChart3,
  BookOpenCheck,
  CalendarDays,
  ClipboardCheck,
  Heart,
  Home,
  Info,
  Lock,
  Mail,
  MessageSquareHeart,
  Moon,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  Users,
} from 'lucide-react';
import {
  EMPTY_LAN_STATUS,
  getLanServerStatus,
  stopLanServer,
  type LanSessionStatus,
} from './components/LanQrModal';
import { PinLockScreen, type PinScreenMode } from './components/PinLockScreen';
import {
  Card,
  ToastRegion,
  type ToastNotice,
} from './components/ui';
import {
  formatInvokeError,
  getDb,
  getDbStatus,
  isTauriRuntime,
  lockDb,
  resetDbVault,
  setupDbPin,
  unlockDb,
  type DbStatus,
  type SqlExecutor,
} from './db/client';
import { verifyPin } from './lib/security';
import { applyAppTheme, getStoredTheme, type AppTheme } from './lib/theme';
import {
  getSchoolSettings,
  listAkpdQuestions,
  listAkpdResponses,
  listBehaviorLogs,
  listCounselingRecords,
  listCustomInstrumentItems,
  listCustomInstruments,
  listGeneratedLetters,
  listGuestBook,
  listHomeVisits,
  listOtherAssessments,
  listRplDocuments,
  listSociometrySessions,
  listStudentInbox,
  listStudents,
} from './db/queries';
import { seedDatabase } from './db/seed';
import { computeEarlyWarnings } from './lib/bkLogic';
import { BerandaPage } from './pages/BerandaPage';
import type { PrefillRplRequest } from './pages/ProgramRplPage';
import type { PrefillCounselingRequest } from './pages/ServicesCasesPage';

const AboutPage = lazy(() => import('./pages/AboutPage').then((m) => ({ default: m.AboutPage })));
const AssessmentsPage = lazy(() =>
  import('./pages/AssessmentsPage').then((m) => ({ default: m.AssessmentsPage })),
);
const CalendarPage = lazy(() =>
  import('./pages/CalendarPage').then((m) => ({ default: m.CalendarPage })),
);
const LettersPage = lazy(() =>
  import('./pages/LettersPage').then((m) => ({ default: m.LettersPage })),
);
const ProgramRplPage = lazy(() =>
  import('./pages/ProgramRplPage').then((m) => ({ default: m.ProgramRplPage })),
);
const ReportsPage = lazy(() =>
  import('./pages/ReportsPage').then((m) => ({ default: m.ReportsPage })),
);
const ServicesCasesPage = lazy(() =>
  import('./pages/ServicesCasesPage').then((m) => ({ default: m.ServicesCasesPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const StudentsPage = lazy(() =>
  import('./pages/StudentsPage').then((m) => ({ default: m.StudentsPage })),
);
const LocalAiDrawer = lazy(() =>
  import('./components/LocalAiDrawer').then((m) => ({ default: m.LocalAiDrawer })),
);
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
  NavKey,
  OtherAssessment,
  RplDocument,
  SchoolSettings,
  SociometrySession,
  Student,
  StudentInboxItem,
} from './types/models';

const SIDEBAR_ITEMS: Array<{
  key: NavKey;
  label: string;
  icon: typeof Home;
}> = [
  { key: 'beranda', label: 'Beranda', icon: Home },
  { key: 'siswa', label: 'Data Siswa', icon: Users },
  { key: 'asesmen', label: 'Asesmen', icon: ClipboardCheck },
  { key: 'program', label: 'Program & RPL', icon: BookOpenCheck },
  { key: 'kalender', label: 'Kalender & Agenda', icon: CalendarDays },
  { key: 'layanan', label: 'Layanan & Kasus', icon: MessageSquareHeart },
  { key: 'persuratan', label: 'Persuratan', icon: Mail },
  { key: 'laporan', label: 'Laporan & e-Kinerja', icon: BarChart3 },
  { key: 'pengaturan', label: 'Pengaturan & Keamanan', icon: Settings },
  { key: 'tentang', label: 'Tentang Aplikasi', icon: Info },
];

export function App() {
  const [db, setDb] = useState<SqlExecutor | null>(null);
  const [dbStatus, setDbStatus] = useState<DbStatus | null>(null);
  const [lanStatus, setLanStatus] = useState<LanSessionStatus>(EMPTY_LAN_STATUS);
  const [bootError, setBootError] = useState('');
  const [loading, setLoading] = useState(true);

  const [activeTab, setActiveTab] = useState<NavKey>('beranda');
  const [focusDonation, setFocusDonation] = useState(false);
  const [theme, setTheme] = useState<AppTheme>(() => getStoredTheme());
  const [academicYear, setAcademicYear] = useState('2026/2027');
  const [locked, setLocked] = useState(false);
  const [sensitiveUnlocked, setSensitiveUnlocked] = useState(true);

  const handleChangeTheme = useCallback((next: AppTheme) => {
    setTheme(next);
    applyAppTheme(next);
  }, []);

  useEffect(() => {
    applyAppTheme(theme);
  }, [theme]);

  const [settings, setSettings] = useState<SchoolSettings | null>(null);
  const [students, setStudents] = useState<Student[]>([]);
  const [questions, setQuestions] = useState<AkpdQuestionRow[]>([]);
  const [akpdResponses, setAkpdResponses] = useState<AkpdResponse[]>([]);
  const [sociometrySessions, setSociometrySessions] = useState<SociometrySession[]>([]);
  const [otherAssessments, setOtherAssessments] = useState<OtherAssessment[]>([]);
  const [customInstruments, setCustomInstruments] = useState<CustomInstrumentRow[]>([]);
  const [customInstrumentItems, setCustomInstrumentItems] = useState<CustomInstrumentItemRow[]>([]);
  const [rplDocuments, setRplDocuments] = useState<RplDocument[]>([]);
  const [counselingRecords, setCounselingRecords] = useState<CounselingRecord[]>([]);
  const [studentInbox, setStudentInbox] = useState<StudentInboxItem[]>([]);
  const [behaviorLogs, setBehaviorLogs] = useState<BehaviorLog[]>([]);
  const [homeVisits, setHomeVisits] = useState<HomeVisit[]>([]);
  const [guestBook, setGuestBook] = useState<GuestBookEntry[]>([]);
  const [generatedLetters, setGeneratedLetters] = useState<GeneratedLetter[]>([]);

  const [selectedStudentId, setSelectedStudentId] = useState<number | null>(null);
  const [prefillRpl, setPrefillRpl] = useState<PrefillRplRequest | null>(null);
  const [prefillCounseling, setPrefillCounseling] = useState<PrefillCounselingRequest | null>(null);
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [aiDrawerMounted, setAiDrawerMounted] = useState(false);
  const [notice, setNotice] = useState<ToastNotice | null>(null);
  const toastTimer = useRef<number | null>(null);
  const loadDataReqIdRef = useRef(0);

  const notify = useCallback((tone: 'success' | 'error' | 'info', text: string) => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setNotice({ id: Date.now(), tone, text });
    if (tone !== 'error') {
      toastTimer.current = window.setTimeout(() => setNotice(null), 4500);
    }
  }, []);

  const loadAllData = useCallback(async (executor: SqlExecutor) => {
    const reqId = ++loadDataReqIdRef.current;
    const [
      cfg,
      stList,
      qList,
      respList,
      socList,
      otherList,
      customInstList,
      customItemList,
      rplList,
      counList,
      inboxList,
      behList,
      hvList,
      gbList,
      letterList,
    ] = await Promise.all([
      getSchoolSettings(executor),
      listStudents(executor),
      listAkpdQuestions(executor),
      listAkpdResponses(executor),
      listSociometrySessions(executor),
      listOtherAssessments(executor),
      listCustomInstruments(executor),
      listCustomInstrumentItems(executor),
      listRplDocuments(executor),
      listCounselingRecords(executor),
      listStudentInbox(executor),
      listBehaviorLogs(executor),
      listHomeVisits(executor),
      listGuestBook(executor),
      listGeneratedLetters(executor),
    ]);
    if (reqId !== loadDataReqIdRef.current) return cfg;
    setSettings(cfg);
    setStudents(stList);
    setQuestions(qList);
    setAkpdResponses(respList);
    setSociometrySessions(socList);
    setOtherAssessments(otherList);
    setCustomInstruments(customInstList);
    setCustomInstrumentItems(customItemList);
    setRplDocuments(rplList);
    setCounselingRecords(counList);
    setStudentInbox(inboxList);
    setBehaviorLogs(behList);
    setHomeVisits(hvList);
    setGuestBook(gbList);
    setGeneratedLetters(letterList);
    return cfg;
  }, []);

  const openAndLoadDatabase = useCallback(async () => {
    const executor = await getDb();
    await seedDatabase(executor);
    const cfg = await loadAllData(executor);
    setDb(executor);
    if (isTauriRuntime()) {
      setLanStatus(await getLanServerStatus().catch(() => EMPTY_LAN_STATUS));
    }
    return cfg;
  }, [loadAllData]);

  const lockApp = useCallback(async () => {
    setLocked(true);
    setSensitiveUnlocked(false);
    setAiDrawerOpen(false);
    setAiDrawerMounted(false);
    if (isTauriRuntime()) {
      await stopLanServer().catch(() => {});
      setLanStatus(EMPTY_LAN_STATUS);
      await lockDb().catch(() => {});
      const status = await getDbStatus().catch(() => null);
      if (status) setDbStatus(status);
    }
  }, []);

  useEffect(() => {
    if (!db || !isTauriRuntime()) return;
    let active = true;
    let reloadDebounceTimer: number | null = null;
    const unlistenPromise = listen<{ submissionCount?: number }>('lan-assessment-submitted', (event) => {
      if (!active) return;
      const nextCount = event.payload?.submissionCount;
      setLanStatus((prev) => ({
        ...prev,
        submissionCount: typeof nextCount === 'number' ? nextCount : prev.submissionCount + 1,
      }));
      if (reloadDebounceTimer !== null) window.clearTimeout(reloadDebounceTimer);
      reloadDebounceTimer = window.setTimeout(() => {
        reloadDebounceTimer = null;
        if (active) void loadAllData(db);
      }, 400);
    });
    const unlistenStoppedPromise = listen('lan-server-stopped', () => {
      if (!active) return;
      setLanStatus((prev) => ({ ...EMPTY_LAN_STATUS, ips: prev.ips }));
      notify('error', 'Mode berbagi Wi-Fi dihentikan otomatis setelah 5 percobaan kode pasangan salah.');
    });
    const unlistenVaultLockedPromise = listen('db-vault-locked', () => {
      if (!active) return;
      void lockApp();
    });
    return () => {
      active = false;
      if (reloadDebounceTimer !== null) window.clearTimeout(reloadDebounceTimer);
      void unlistenPromise.then((fn) => fn());
      void unlistenStoppedPromise.then((fn) => fn());
      void unlistenVaultLockedPromise.then((fn) => fn());
    };
  }, [db, loadAllData, notify, lockApp]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const status = await getDbStatus();
        if (!active) return;
        setDbStatus(status);
        if (isTauriRuntime() && !status.unlocked) {
          setLocked(true);
          setSensitiveUnlocked(false);
          return;
        }
        const cfg = await openAndLoadDatabase();
        if (!active) return;
        if (!isTauriRuntime() && cfg.pin_hash) {
          setLocked(true);
          setSensitiveUnlocked(false);
        }
      } catch (err) {
        if (active) {
          setBootError(formatInvokeError(err, 'Gagal membuka penyimpanan data aplikasi.'));
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [openAndLoadDatabase]);

  // Pintasan Panic Lock Ctrl + L & Idle Auto-Lock
  useEffect(() => {
    const pinActive = isTauriRuntime() || Boolean(settings?.pin_hash);
    if (!pinActive || locked) return;

    const handleKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        void lockApp();
      }
    };
    window.addEventListener('keydown', handleKey);

    let idleHandle: number | null = null;
    // Jeda idle auto-lock saat sesi QR kelas aktif agar pengumpulan jawaban siswa tidak terputus.
    const minutes = lanStatus.running ? 0 : (settings?.auto_lock_minutes ?? 5);
    const resetIdle = () => {
      if (idleHandle) window.clearTimeout(idleHandle);
      if (minutes > 0) {
        idleHandle = window.setTimeout(() => {
          void lockApp();
        }, minutes * 60_000);
      }
    };
    let lastMoveResetAt = 0;
    const resetIdleOnMove = () => {
      const now = Date.now();
      if (now - lastMoveResetAt < 1000) return;
      lastMoveResetAt = now;
      resetIdle();
    };

    if (minutes > 0) {
      resetIdle();
      window.addEventListener('mousemove', resetIdleOnMove, { passive: true });
      window.addEventListener('mousedown', resetIdle);
      window.addEventListener('keydown', resetIdle);
    }

    return () => {
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('mousemove', resetIdleOnMove);
      window.removeEventListener('mousedown', resetIdle);
      window.removeEventListener('keydown', resetIdle);
      if (idleHandle) window.clearTimeout(idleHandle);
    };
  }, [settings?.pin_hash, settings?.auto_lock_minutes, locked, lockApp, lanStatus.running]);

  const warnings = useMemo(
    () =>
      computeEarlyWarnings({
        students,
        akpdResponses,
        akpdQuestions: questions,
        sociometrySessions,
        behaviorLogs,
      }),
    [students, akpdResponses, questions, sociometrySessions, behaviorLogs],
  );

  const activeStudentsCount = useMemo(
    () => students.filter((s) => s.status === 'Aktif').length,
    [students],
  );
  const classCount = useMemo(
    () => new Set(students.filter((s) => s.status === 'Aktif').map((s) => s.class_name)).size,
    [students],
  );
  const newInboxCount = useMemo(
    () => studentInbox.filter((i) => i.status === 'Baru').length,
    [studentInbox],
  );

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#F8FAFC] text-sm text-[#475569]">
        Memuat data SI Guru BK...
      </main>
    );
  }

  if (bootError) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#F8FAFC] p-6">
        <Card className="max-w-lg p-6">
          <h1 className="text-lg font-bold text-[#0F172A]">Gagal Memuat Aplikasi</h1>
          <p className="mt-2 text-sm leading-relaxed text-[#475569]">{bootError}</p>
        </Card>
      </main>
    );
  }

  const tauriMode = isTauriRuntime();
  const pinScreenMode: PinScreenMode =
    tauriMode && dbStatus && (!dbStatus.initialized || (dbStatus.needsMigration && !dbStatus.hasLegacyPin))
      ? 'setup'
      : tauriMode && dbStatus?.needsMigration && dbStatus.hasLegacyPin
        ? 'migrate_pin'
        : 'unlock';

  if (locked && (tauriMode || settings?.pin_hash)) {
    return (
      <PinLockScreen
        mode={pinScreenMode}
        schoolName={settings?.school_name || dbStatus?.schoolName || ''}
        needsMigration={Boolean(dbStatus?.needsMigration)}
        onSubmitPin={async (pin) => {
          if (tauriMode) {
            if (pinScreenMode === 'setup') {
              await setupDbPin(pin);
            } else {
              await unlockDb(pin);
            }
            setDbStatus(await getDbStatus());
            await openAndLoadDatabase();
          } else {
            const ok = await verifyPin(pin, settings?.pin_hash ?? '');
            if (!ok) {
              throw new Error('PIN tidak sesuai. Periksa kembali 6 digit PIN Guru BK Anda.');
            }
          }
          setLocked(false);
          setSensitiveUnlocked(true);
        }}
        onResetVault={async () => {
          await resetDbVault();
          setDb(null);
          setSettings(null);
          setDbStatus(await getDbStatus());
          setLocked(true);
          setSensitiveUnlocked(false);
          if (!tauriMode) {
            window.location.reload();
          }
        }}
      />
    );
  }

  if (!db || !settings) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#F8FAFC] p-6">
        <Card className="max-w-lg p-6">
          <h1 className="text-lg font-bold text-[#0F172A]">Gagal Memuat Aplikasi</h1>
          <p className="mt-2 text-sm leading-relaxed text-[#475569]">
            Penyimpanan data aplikasi tidak dapat diakses.
          </p>
        </Card>
      </main>
    );
  }

  const reloadAll = async () => {
    await loadAllData(db);
  };

  return (
    <div className="flex min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      {/* Sidebar Kiri (8 Menu Utama sesuai PRD §6) */}
      <aside className="sticky top-0 flex h-screen w-64 shrink-0 flex-col border-r border-[#E2E8F0] bg-white">
        <div className="flex items-center gap-3 border-b border-[#E2E8F0] px-4 py-4">
          {settings.logo_base64 ? (
            <img
              src={settings.logo_base64}
              alt="Logo sekolah"
              className="h-9 w-9 rounded-lg border border-[#E2E8F0] object-contain p-0.5"
            />
          ) : (
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#0F766E] text-white">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
          )}
          <div className="min-w-0">
            <p className="truncate text-sm font-bold text-[#0F172A]">SI Guru BK</p>
            <p className="truncate text-[10px] font-medium text-[#475569]">Sistem Informasi Guru BK</p>
            <p className="truncate text-[11px] text-[#475569]">{settings.school_name}</p>
            <p className="truncate text-[10px] font-medium text-[#0F766E]">
              {isTauriRuntime() ? 'Penyimpanan Lokal Aman' : 'Mode Peramban Web'}
            </p>
          </div>
        </div>

        <nav aria-label="Navigasi Utama" className="flex-1 space-y-1 overflow-y-auto p-3">
          {SIDEBAR_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  setFocusDonation(false);
                  setActiveTab(item.key);
                }}
                aria-current={active ? 'page' : undefined}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm font-medium transition focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none ${
                  active
                    ? 'bg-[#0F766E] text-white shadow-xs'
                    : 'text-[#334155] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </span>
                {item.key === 'layanan' && newInboxCount > 0 && (
                  <span
                    aria-label={`${newInboxCount} pesan baru di kotak masalah`}
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                      active ? 'bg-white/25 text-white' : 'bg-[#FEF2F2] text-[#DC2626]'
                    }`}
                  >
                    {newInboxCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="space-y-2 border-t border-[#E2E8F0] p-3">
          <button
            type="button"
            onClick={() => {
              setAiDrawerMounted(true);
              setAiDrawerOpen(true);
            }}
            aria-expanded={aiDrawerOpen}
            className="flex w-full items-center justify-between rounded-lg border border-[#99F6E4] bg-[#F0FDFA] px-3 py-2 text-xs font-semibold text-[#0F766E] transition hover:bg-[#CCFBF1]/60 focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none"
          >
            <span className="flex items-center gap-2">
              <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Asisten AI Lokal</span>
            </span>
            <span className="rounded-full bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#0F766E]">
              Opsional
            </span>
          </button>

          {(settings.hide_sidebar_donation ?? 0) === 0 && (
            <button
              type="button"
              onClick={() => {
                setFocusDonation(true);
                setActiveTab('tentang');
              }}
              className="flex w-full items-center justify-between rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-1.5 text-xs font-semibold text-[#B91C1C] transition hover:bg-[#FEE2E2]"
              title="Dukung pengembangan SI Guru BK (dapat disembunyikan melalui Pengaturan / Tentang Aplikasi)"
            >
              <span className="flex items-center gap-2">
                <Heart className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Donasi Developer</span>
              </span>
              <span className="text-[10px] font-medium opacity-80">Sukarela</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => handleChangeTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label={`Ubah tema ke ${theme === 'dark' ? 'terang' : 'gelap'}`}
            className="flex w-full items-center justify-between rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs font-medium text-[#334155] transition hover:bg-slate-100"
          >
            <span className="flex items-center gap-2">
              {theme === 'dark' ? (
                <Sun className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
              ) : (
                <Moon className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
              )}
              <span>{theme === 'dark' ? 'Tema Gelap Aktif' : 'Tema Terang Aktif'}</span>
            </span>
            <span className="text-[10px] text-[#64748B]">Ubah</span>
          </button>

          {tauriMode || settings.pin_hash ? (
            <button
              type="button"
              onClick={() => void lockApp()}
              className="flex w-full items-center justify-between rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs font-semibold text-[#0F172A] transition hover:bg-slate-100"
            >
              <span className="flex items-center gap-2">
                <Lock className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                <span>Kunci Cepat</span>
              </span>
              <kbd className="rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[10px] text-[#475569]">
                Ctrl+L
              </kbd>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setActiveTab('pengaturan')}
              className="w-full rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-left text-[11px] font-medium text-[#B45309] hover:bg-[#FEF3C7]"
            >
              PIN keamanan belum aktif. Klik untuk atur PIN 6 digit.
            </button>
          )}
        </div>
      </aside>

      {/* Area Konten Utama */}
      <main className="min-w-0 flex-1 overflow-y-auto p-6 lg:p-8">
        <div className="mx-auto max-w-7xl">
          {activeTab === 'beranda' && (
            <BerandaPage
              settings={settings}
              students={students}
              totalStudents={activeStudentsCount}
              classCount={classCount}
              akpdCount={akpdResponses.length}
              rplCount={rplDocuments.length}
              warnings={warnings}
              counselingRecords={counselingRecords}
              studentInbox={studentInbox}
              onNavigate={setActiveTab}
              onOpenStudent={(stId) => {
                setSelectedStudentId(stId);
                setActiveTab('siswa');
              }}
            />
          )}

          <Suspense
            fallback={
              <Card className="p-8 text-center text-sm text-[var(--text-muted)]">
                Memuat halaman...
              </Card>
            }
          >
            {activeTab === 'siswa' && (
            <StudentsPage
              db={db}
              settings={settings}
              students={students}
              questions={questions}
              academicYear={academicYear}
              warnings={warnings}
              lanStatus={lanStatus}
              onLanStatusChange={setLanStatus}
              selectedStudentId={selectedStudentId}
              onClearSelectedStudent={() => setSelectedStudentId(null)}
              onNavigate={setActiveTab}
              onReload={reloadAll}
              notify={notify}
            />
          )}

          {activeTab === 'asesmen' && (
            <AssessmentsPage
              db={db}
              settings={settings}
              students={students}
              questions={questions}
              responses={akpdResponses}
              sociometrySessions={sociometrySessions}
              otherAssessments={otherAssessments}
              customInstruments={customInstruments}
              customInstrumentItems={customInstrumentItems}
              academicYear={academicYear}
              onChangeAcademicYear={setAcademicYear}
              lanStatus={lanStatus}
              onLanStatusChange={setLanStatus}
              onReload={reloadAll}
              onCreateRplFromTopic={(topicRank, cls) => {
                setPrefillRpl({
                  topic: topicRank.topic,
                  domain: topicRank.domain,
                  component: topicRank.recommendedComponent,
                  skkpdAspect: topicRank.skkpdAspect,
                  targetClass: cls,
                });
                setActiveTab('program');
              }}
              onOpenStudent={(stId) => {
                setSelectedStudentId(stId);
                setActiveTab('siswa');
              }}
              onScheduleCounseling={(req) => {
                setPrefillCounseling(req);
                setActiveTab('layanan');
              }}
              notify={notify}
            />
          )}

          {activeTab === 'program' && (
            <ProgramRplPage
              db={db}
              settings={settings}
              students={students}
              questions={questions}
              responses={akpdResponses}
              rplDocuments={rplDocuments}
              academicYear={academicYear}
              prefillRpl={prefillRpl}
              onClearPrefill={() => setPrefillRpl(null)}
              onOpenCalendar={() => setActiveTab('kalender')}
              onReload={reloadAll}
              notify={notify}
            />
          )}

          {activeTab === 'kalender' && (
            <CalendarPage
              db={db}
              settings={settings}
              rplDocuments={rplDocuments}
              onNavigate={(t) => setActiveTab(t)}
              onReload={reloadAll}
              notify={notify}
            />
          )}

          {activeTab === 'layanan' && (
            <ServicesCasesPage
              db={db}
              settings={settings}
              students={students}
              counselingRecords={counselingRecords}
              studentInbox={studentInbox}
              behaviorLogs={behaviorLogs}
              homeVisits={homeVisits}
              guestBook={guestBook}
              sensitiveUnlocked={sensitiveUnlocked}
              onSetSensitiveUnlocked={setSensitiveUnlocked}
              prefillCounseling={prefillCounseling}
              onClearPrefillCounseling={() => setPrefillCounseling(null)}
              onNavigate={setActiveTab}
              onReload={reloadAll}
              notify={notify}
            />
          )}

          {activeTab === 'persuratan' && (
            <LettersPage
              db={db}
              settings={settings}
              students={students}
              generatedLetters={generatedLetters}
              onReload={reloadAll}
              notify={notify}
            />
          )}

          {activeTab === 'laporan' && (
            <ReportsPage
              settings={settings}
              students={students}
              rplDocuments={rplDocuments}
              counselingRecords={counselingRecords}
              homeVisits={homeVisits}
              behaviorLogs={behaviorLogs}
              guestBook={guestBook}
              academicYear={academicYear}
              onChangeAcademicYear={setAcademicYear}
              notify={notify}
            />
          )}

          {activeTab === 'pengaturan' && (
            <SettingsPage
              db={db}
              dbStatus={dbStatus}
              settings={settings}
              theme={theme}
              onChangeTheme={handleChangeTheme}
              onNavigate={(t) => {
                setFocusDonation(false);
                setActiveTab(t);
              }}
              onSettingsChanged={reloadAll}
              onLockNow={() => void lockApp()}
              notify={notify}
            />
          )}

          {activeTab === 'tentang' && (
            <AboutPage
              db={db}
              dbStatus={dbStatus}
              settings={settings}
              theme={theme}
              onChangeTheme={handleChangeTheme}
              onSettingsChanged={reloadAll}
              onNavigate={(t) => {
                setFocusDonation(false);
                setActiveTab(t);
              }}
              notify={notify}
              focusDonation={focusDonation}
            />
          )}
          </Suspense>
        </div>
      </main>

      {aiDrawerMounted && (
        <Suspense fallback={null}>
          <LocalAiDrawer
            open={aiDrawerOpen}
            onClose={() => setAiDrawerOpen(false)}
            onReload={reloadAll}
            notify={notify}
          />
        </Suspense>
      )}

      <ToastRegion notice={notice} onDismiss={() => setNotice(null)} />
    </div>
  );
}

export default App;
