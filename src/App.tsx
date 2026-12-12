import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { relaunch } from '@tauri-apps/plugin-process';
import {
  AlertCircle,
  AlertTriangle,
  BarChart3,
  BookOpenCheck,
  Building2,
  CalendarDays,
  ClipboardCheck,
  Download,
  Heart,
  Home,
  Info,
  Loader2,
  Lock,
  LogOut,
  Mail,
  MessageSquareHeart,
  Moon,
  QrCode,
  RotateCcw,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  UserCheck,
  Users,
  X,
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
  Modal,
  StatusBadge,
  ToastRegion,
  btnPrimary,
  btnSecondary,
  type ToastNotice,
} from './components/ui';
import {
  enterDemoMode,
  exitDemoMode,
  formatInvokeError,
  getDb,
  getDbStatus,
  isTauriRuntime,
  lockDb,
  resetDbVault,
  resetDemoMode,
  setupDbPin,
  unlockDb,
  type DbStatus,
  type SqlExecutor,
} from './db/client';
import {
  AUTO_SYNC_DEBOUNCE_MS,
  AUTO_SYNC_INTERVAL_MS,
  calcProSyncBackoffMs,
  isProAutoSyncEligible,
  runProSyncGuarded,
  type ProAutoSyncVisualState,
} from './lib/proAutoSync';
import { verifyPin } from './lib/security';
import { applyAppTheme, getStoredTheme, type AppTheme } from './lib/theme';
import {
  calcDownloadProgressPercent,
  checkForUpdateSilently,
  formatUpdateBytes,
  type AvailableAppUpdate,
} from './lib/updater';
import {
  getAttendancePointsSummary,
  getClassAssignmentMatrix,
  getSchoolSettings,
  listAkpdQuestions,
  listAkpdResponses,
  listBehaviorLogs,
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
  listOtherAssessments,
  listRplDocuments,
  listSociometrySessions,
  listStudentInbox,
  listStudents,
  proSyncGetStatus,
  updateActiveAcademicYear,
} from './db/queries';
import { seedDatabase, seedDemoBrowserDatabase } from './db/seed';
import { computeEarlyWarnings, isStudentActive, normalizeClassToken } from './lib/bkLogic';
import { BerandaPage } from './pages/BerandaPage';
import type { PrefillRplRequest } from './pages/ProgramRplPage';
import type { PrefillCounselingRequest } from './pages/ServicesCasesPage';
import type { PrefillCaseDocRequest } from './components/CaseDocumentsPanel';

const AboutPage = lazy(() => import('./pages/AboutPage').then((m) => ({ default: m.AboutPage })));
const AttendancePointsPage = lazy(() =>
  import('./pages/AttendancePointsPage').then((m) => ({ default: m.AttendancePointsPage })),
);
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
const PrincipalDashboardPage = lazy(() =>
  import('./pages/PrincipalDashboardPage').then((m) => ({ default: m.PrincipalDashboardPage })),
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
  BkCaseDocument,
  BkClassAssignment,
  BkCounselor,
  BkEvaluationEntry,
  BkJournalEntry,
  ClassAssignmentMatrixRow,
  CounselingRecord,
  CustomInstrumentItemRow,
  CustomInstrumentRow,
  GeneratedLetter,
  GuestBookEntry,
  HomeVisit,
  NavKey,
  OtherAssessment,
  ProSyncStatus,
  RplDocument,
  SchoolSettings,
  SociometrySession,
  Student,
  StudentInboxItem,
} from './types/models';
import type { ReportsSubTab } from './pages/ReportsPage';

const ACTIVE_COUNSELOR_STORAGE_KEY = 'sigurubk_active_counselor_id_v1';

const SIDEBAR_ITEMS: Array<{
  key: NavKey;
  label: string;
  icon: typeof Home;
}> = [
  { key: 'beranda', label: 'Beranda', icon: Home },
  { key: 'siswa', label: 'Data Siswa', icon: Users },
  { key: 'absensi', label: 'Absensi QR & Poin', icon: QrCode },
  { key: 'asesmen', label: 'Asesmen', icon: ClipboardCheck },
  { key: 'program', label: 'Program & RPL', icon: BookOpenCheck },
  { key: 'kalender', label: 'Kalender & Agenda', icon: CalendarDays },
  { key: 'layanan', label: 'Layanan & Kasus', icon: MessageSquareHeart },
  { key: 'persuratan', label: 'Persuratan', icon: Mail },
  { key: 'laporan', label: 'Jurnal, Laporan & Evaluasi', icon: BarChart3 },
  { key: 'kepala_sekolah', label: 'Dasbor Kepala Sekolah', icon: Building2 },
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
  const [academicYear, setAcademicYear] = useState('2025/2026');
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
  const [bkJournals, setBkJournals] = useState<BkJournalEntry[]>([]);
  const [bkEvaluations, setBkEvaluations] = useState<BkEvaluationEntry[]>([]);
  const [reportsSubTab, setReportsSubTab] = useState<ReportsSubTab | undefined>(undefined);
  const [prefillEvalRplId, setPrefillEvalRplId] = useState<number | null>(null);
  const [counselingRecords, setCounselingRecords] = useState<CounselingRecord[]>([]);
  const [studentInbox, setStudentInbox] = useState<StudentInboxItem[]>([]);
  const [behaviorLogs, setBehaviorLogs] = useState<BehaviorLog[]>([]);
  const [homeVisits, setHomeVisits] = useState<HomeVisit[]>([]);
  const [guestBook, setGuestBook] = useState<GuestBookEntry[]>([]);
  const [generatedLetters, setGeneratedLetters] = useState<GeneratedLetter[]>([]);
  const [caseDocuments, setCaseDocuments] = useState<BkCaseDocument[]>([]);
  const [bkCounselors, setBkCounselors] = useState<BkCounselor[]>([]);
  const [classAssignments, setClassAssignments] = useState<BkClassAssignment[]>([]);
  const [assignmentMatrix, setAssignmentMatrix] = useState<ClassAssignmentMatrixRow[]>([]);
  const [attendanceEarlyWarningCount, setAttendanceEarlyWarningCount] = useState(0);
  const [activeCounselorId, setActiveCounselorId] = useState<string>(() => {
    try {
      return localStorage.getItem(ACTIVE_COUNSELOR_STORAGE_KEY) || 'ALL';
    } catch {
      return 'ALL';
    }
  });

  const [selectedStudentId, setSelectedStudentId] = useState<number | null>(null);
  const [prefillRpl, setPrefillRpl] = useState<PrefillRplRequest | null>(null);
  const [prefillCounseling, setPrefillCounseling] = useState<PrefillCounselingRequest | null>(null);
  const [prefillCaseDoc, setPrefillCaseDoc] = useState<PrefillCaseDocRequest | null>(null);
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [aiDrawerMounted, setAiDrawerMounted] = useState(false);
  const [availableUpdate, setAvailableUpdate] = useState<AvailableAppUpdate | null>(null);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);
  const [proSyncStatus, setProSyncStatus] = useState<ProSyncStatus | null>(null);
  const [proSyncGraceDismissed, setProSyncGraceDismissed] = useState(false);
  const [proSyncIndicator, setProSyncIndicator] = useState<ProAutoSyncVisualState>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'synced',
  );
  const proSyncBackoffRef = useRef<{ failures: number; nextRetryAt: number }>({
    failures: 0,
    nextRetryAt: 0,
  });
  const proSyncDebounceTimerRef = useRef<number | null>(null);
  const proSyncStartupDoneRef = useRef(false);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [updateDownload, setUpdateDownload] = useState<{
    status: 'idle' | 'downloading' | 'relaunching' | 'error';
    percent: number | null;
    downloadedBytes: number;
    totalBytes: number | null;
    errorText: string;
  }>({
    status: 'idle',
    percent: null,
    downloadedBytes: 0,
    totalBytes: null,
    errorText: '',
  });
  const startupUpdateCheckedRef = useRef(false);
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
    const cfg = await getSchoolSettings(executor);
    const activeYr = (cfg.active_academic_year ?? '').trim() || '2025/2026';
    const [
      stList,
      qList,
      respList,
      socList,
      otherList,
      customInstList,
      customItemList,
      rplList,
      journalList,
      evalList,
      counList,
      inboxList,
      behList,
      hvList,
      gbList,
      letterList,
      caseDocList,
      counselorList,
      assignList,
      matrixList,
    ] = await Promise.all([
      listStudents(executor),
      listAkpdQuestions(executor),
      listAkpdResponses(executor),
      listSociometrySessions(executor),
      listOtherAssessments(executor),
      listCustomInstruments(executor),
      listCustomInstrumentItems(executor),
      listRplDocuments(executor),
      listBkJournals(executor),
      listBkEvaluations(executor),
      listCounselingRecords(executor),
      listStudentInbox(executor),
      listBehaviorLogs(executor),
      listHomeVisits(executor),
      listGuestBook(executor),
      listGeneratedLetters(executor),
      listBkCaseDocuments(executor),
      listBkCounselors(executor, true),
      listBkClassAssignments(executor, activeYr),
      getClassAssignmentMatrix(executor, activeYr),
    ]);
    if (reqId !== loadDataReqIdRef.current) return cfg;
    setSettings(cfg);
    setAcademicYear(activeYr);
    setStudents(stList);
    setQuestions(qList);
    setAkpdResponses(respList);
    setSociometrySessions(socList);
    setOtherAssessments(otherList);
    setCustomInstruments(customInstList);
    setCustomInstrumentItems(customItemList);
    setRplDocuments(rplList);
    setBkJournals(journalList);
    setBkEvaluations(evalList);
    setCounselingRecords(counList);
    setStudentInbox(inboxList);
    setBehaviorLogs(behList);
    setHomeVisits(hvList);
    setGuestBook(gbList);
    setGeneratedLetters(letterList);
    setCaseDocuments(caseDocList);
    setBkCounselors(counselorList);
    setClassAssignments(assignList);
    setAssignmentMatrix(matrixList);
    setActiveCounselorId((prev) => {
      if (prev === 'ALL') return 'ALL';
      const stillActive = counselorList.some((c) => c.id === prev && c.isActive);
      return stillActive ? prev : 'ALL';
    });
    return cfg;
  }, []);

  const openAndLoadDatabase = useCallback(async (seedBrowserDemo = false) => {
    const executor = await getDb();
    if (!isTauriRuntime() && seedBrowserDemo) {
      await seedDemoBrowserDatabase(executor, false);
    } else {
      await seedDatabase(executor);
    }
    const cfg = await loadAllData(executor);
    setDb(executor);
    if (isTauriRuntime()) {
      setLanStatus(await getLanServerStatus().catch(() => EMPTY_LAN_STATUS));
      if (!seedBrowserDemo) {
        void proSyncGetStatus(true)
          .then((ps) => setProSyncStatus(ps))
          .catch(() => null);
      }
    }
    return cfg;
  }, [loadAllData]);

  const handleEnterDemoMode = useCallback(async () => {
    try {
      await enterDemoMode();
      const status = await getDbStatus();
      setDbStatus(status);
      await openAndLoadDatabase(!isTauriRuntime());
      setLocked(false);
      setSensitiveUnlocked(true);
      setLanStatus(EMPTY_LAN_STATUS);
      setProSyncStatus(null);
      notify('info', 'Mode Demo aktif: data simulasi siap untuk presentasi tanpa menyentuh brankas asli.');
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal masuk ke Mode Demo.'));
    }
  }, [openAndLoadDatabase, notify]);

  const handleResetDemoData = useCallback(async () => {
    try {
      await resetDemoMode();
      const executor = await getDb();
      if (!isTauriRuntime()) {
        await seedDemoBrowserDatabase(executor, true);
      }
      await loadAllData(executor);
      setDb(executor);
      notify('success', 'Data simulasi Mode Demo telah direset ke kondisi awal.');
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal mereset data Mode Demo.'));
    }
  }, [loadAllData, notify]);

  const handleExitDemoMode = useCallback(async () => {
    try {
      await exitDemoMode();
      const status = await getDbStatus();
      setDbStatus(status);
      setActiveCounselorId('ALL');
      if (isTauriRuntime()) {
        setDb(null);
        setSettings(null);
        setLocked(true);
        setSensitiveUnlocked(false);
      } else {
        const cfg = await openAndLoadDatabase(false);
        setLocked(Boolean(cfg.pin_hash));
        setSensitiveUnlocked(!cfg.pin_hash);
      }
      notify('info', 'Keluar dari Mode Demo. Data simulasi terisolasi tidak memengaruhi brankas asli.');
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal keluar dari Mode Demo.'));
    }
  }, [openAndLoadDatabase, notify]);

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

  useEffect(() => {
    if (startupUpdateCheckedRef.current || !isTauriRuntime()) return;
    startupUpdateCheckedRef.current = true;
    let active = true;
    void checkForUpdateSilently().then((found) => {
      if (active && found) {
        setAvailableUpdate(found);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleInstallAvailableUpdate = useCallback(async () => {
    if (!availableUpdate) return;
    setUpdateDownload({
      status: 'downloading',
      percent: 0,
      downloadedBytes: 0,
      totalBytes: null,
      errorText: '',
    });

    let totalBytes: number | null = null;
    let downloadedBytes = 0;

    try {
      await availableUpdate.update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          totalBytes = event.data.contentLength ?? null;
          downloadedBytes = 0;
          setUpdateDownload({
            status: 'downloading',
            percent: totalBytes ? 0 : null,
            downloadedBytes: 0,
            totalBytes,
            errorText: '',
          });
        } else if (event.event === 'Progress') {
          downloadedBytes += event.data.chunkLength;
          setUpdateDownload({
            status: 'downloading',
            percent: calcDownloadProgressPercent(downloadedBytes, totalBytes),
            downloadedBytes,
            totalBytes,
            errorText: '',
          });
        } else if (event.event === 'Finished') {
          setUpdateDownload({
            status: 'relaunching',
            percent: 100,
            downloadedBytes,
            totalBytes,
            errorText: '',
          });
        }
      });

      setUpdateDownload((prev) => ({
        ...prev,
        status: 'relaunching',
        percent: 100,
      }));
      await relaunch();
    } catch (err) {
      setUpdateDownload((prev) => ({
        ...prev,
        status: 'error',
        errorText: formatInvokeError(err, 'Gagal mengunduh atau memasang pembaruan aplikasi.'),
      }));
    }
  }, [availableUpdate]);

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

  const handleSelectActiveCounselor = useCallback((nextId: string) => {
    setActiveCounselorId(nextId);
    try {
      localStorage.setItem(ACTIVE_COUNSELOR_STORAGE_KEY, nextId);
    } catch {
      // Abaikan jika localStorage dibatasi.
    }
  }, []);

  const activeCounselors = useMemo(
    () => bkCounselors.filter((c) => c.isActive),
    [bkCounselors],
  );
  const activeCounselor = useMemo(
    () =>
      activeCounselorId !== 'ALL'
        ? (activeCounselors.find((c) => c.id === activeCounselorId) ?? null)
        : null,
    [activeCounselors, activeCounselorId],
  );
  const assignedClasses = useMemo(() => {
    if (!activeCounselor) return [];
    return classAssignments
      .filter((a) => a.academicYear === academicYear && a.counselorId === activeCounselor.id)
      .map((a) => a.className);
  }, [activeCounselor, classAssignments, academicYear]);
  const assignedClassTokens = useMemo(
    () => new Set(assignedClasses.map((c) => normalizeClassToken(c))),
    [assignedClasses],
  );

  const scopedStudents = useMemo(
    () =>
      activeCounselor
        ? students.filter((s) => assignedClassTokens.has(normalizeClassToken(s.class_name)))
        : students,
    [activeCounselor, students, assignedClassTokens],
  );
  const scopedStudentIds = useMemo(
    () => new Set(scopedStudents.map((s) => s.id)),
    [scopedStudents],
  );
  const scopedAkpdResponses = useMemo(
    () =>
      activeCounselor
        ? akpdResponses.filter((r) => scopedStudentIds.has(r.student_id))
        : akpdResponses,
    [activeCounselor, akpdResponses, scopedStudentIds],
  );
  const scopedSociometry = useMemo(
    () =>
      activeCounselor
        ? sociometrySessions.filter((s) => assignedClassTokens.has(normalizeClassToken(s.class_name)))
        : sociometrySessions,
    [activeCounselor, sociometrySessions, assignedClassTokens],
  );
  const scopedBehaviorLogs = useMemo(
    () =>
      activeCounselor
        ? behaviorLogs.filter((b) => scopedStudentIds.has(b.student_id))
        : behaviorLogs,
    [activeCounselor, behaviorLogs, scopedStudentIds],
  );
  const scopedCounselingRecords = useMemo(
    () =>
      activeCounselor
        ? counselingRecords.filter((c) =>
            c.counselor_id
              ? c.counselor_id === activeCounselor.id
              : scopedStudentIds.has(c.student_id),
          )
        : counselingRecords,
    [activeCounselor, counselingRecords, scopedStudentIds],
  );
  const scopedInbox = useMemo(
    () =>
      activeCounselor
        ? studentInbox.filter((i) => assignedClassTokens.has(normalizeClassToken(i.class_name)))
        : studentInbox,
    [activeCounselor, studentInbox, assignedClassTokens],
  );
  const scopedHomeVisits = useMemo(
    () =>
      activeCounselor
        ? homeVisits.filter((h) => scopedStudentIds.has(h.student_id))
        : homeVisits,
    [activeCounselor, homeVisits, scopedStudentIds],
  );
  const scopedGuestBook = useMemo(
    () =>
      activeCounselor
        ? guestBook.filter(
            (g) => g.related_student_id === null || scopedStudentIds.has(g.related_student_id),
          )
        : guestBook,
    [activeCounselor, guestBook, scopedStudentIds],
  );
  const scopedLetters = useMemo(
    () =>
      activeCounselor
        ? generatedLetters.filter(
            (l) => l.student_id !== null && scopedStudentIds.has(l.student_id),
          )
        : generatedLetters,
    [activeCounselor, generatedLetters, scopedStudentIds],
  );
  const scopedRplDocuments = useMemo(
    () =>
      activeCounselor
        ? rplDocuments.filter((r) => {
            if (r.counselor_id) return r.counselor_id === activeCounselor.id;
            const clsTok = normalizeClassToken(r.target_class);
            return clsTok === 'semuakelas' || assignedClassTokens.has(clsTok);
          })
        : rplDocuments,
    [activeCounselor, rplDocuments, assignedClassTokens],
  );
  const scopedBkJournals = useMemo(
    () =>
      activeCounselor
        ? bkJournals.filter((j) => {
            if (j.counselor_id) return j.counselor_id === activeCounselor.id;
            const sasTok = normalizeClassToken(j.sasaran);
            if (assignedClassTokens.has(sasTok)) return true;
            const open = j.sasaran.lastIndexOf('(');
            const close = j.sasaran.lastIndexOf(')');
            if (open >= 0 && close > open) {
              return assignedClassTokens.has(normalizeClassToken(j.sasaran.slice(open + 1, close)));
            }
            return false;
          })
        : bkJournals,
    [activeCounselor, bkJournals, assignedClassTokens],
  );
  const scopedCaseDocuments = useMemo(
    () =>
      activeCounselor
        ? caseDocuments.filter((doc) => {
            if (doc.counselor_id) return doc.counselor_id === activeCounselor.id;
            if (doc.student_id !== null && scopedStudentIds.has(doc.student_id)) return true;
            try {
              const parsed = JSON.parse(doc.payload_json) as { studentClass?: string };
              return assignedClassTokens.has(normalizeClassToken(parsed.studentClass ?? ''));
            } catch {
              return false;
            }
          })
        : caseDocuments,
    [activeCounselor, caseDocuments, scopedStudentIds, assignedClassTokens],
  );

  const scopedOtherAssessments = useMemo(
    () =>
      activeCounselor
        ? otherAssessments.filter((a) => scopedStudentIds.has(a.student_id))
        : otherAssessments,
    [activeCounselor, otherAssessments, scopedStudentIds],
  );
  const scopedBkEvaluations = useMemo(() => {
    if (!activeCounselor) return bkEvaluations;
    const scopedRplIds = new Set(scopedRplDocuments.map((r) => r.id));
    return bkEvaluations.filter((ev) => ev.rpl_id !== null && scopedRplIds.has(ev.rpl_id));
  }, [activeCounselor, bkEvaluations, scopedRplDocuments]);

  const effectiveSettings = useMemo(() => {
    if (!settings) return null;
    if (!activeCounselor) return settings;
    return {
      ...settings,
      counselor_name: activeCounselor.name,
      counselor_nip: activeCounselor.nip,
    };
  }, [settings, activeCounselor]);

  const availableAcademicYears = useMemo(() => {
    const set = new Set<string>([academicYear]);
    for (const r of rplDocuments) if (r.academic_year.trim()) set.add(r.academic_year.trim());
    for (const a of akpdResponses) if (a.academic_year.trim()) set.add(a.academic_year.trim());
    for (const asg of classAssignments) if (asg.academicYear.trim()) set.add(asg.academicYear.trim());
    return Array.from(set);
  }, [academicYear, rplDocuments, akpdResponses, classAssignments]);

  const warnings = useMemo(
    () =>
      computeEarlyWarnings({
        students: scopedStudents,
        akpdResponses: scopedAkpdResponses,
        akpdQuestions: questions,
        sociometrySessions: scopedSociometry,
        behaviorLogs: scopedBehaviorLogs,
      }),
    [scopedStudents, scopedAkpdResponses, questions, scopedSociometry, scopedBehaviorLogs],
  );

  const activeStudentsCount = useMemo(
    () => scopedStudents.filter((s) => isStudentActive(s)).length,
    [scopedStudents],
  );

  useEffect(() => {
    let cancelled = false;
    if (!db || locked) return;
    void getAttendancePointsSummary(db, {
      academicYear,
      counselorId: activeCounselor?.id ?? null,
    })
      .then((res) => {
        if (!cancelled) setAttendanceEarlyWarningCount(res.earlyWarningCount);
      })
      .catch(() => {
        if (!cancelled) setAttendanceEarlyWarningCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [db, locked, academicYear, activeCounselor?.id, students, behaviorLogs]);
  const classCount = useMemo(
    () => new Set(scopedStudents.filter((s) => isStudentActive(s)).map((s) => s.class_name)).size,
    [scopedStudents],
  );
  const activeAkpdCount = useMemo(() => {
    const activeIds = new Set(scopedStudents.filter((s) => isStudentActive(s)).map((s) => s.id));
    return scopedAkpdResponses.filter((r) => activeIds.has(r.student_id)).length;
  }, [scopedStudents, scopedAkpdResponses]);
  const newInboxCount = useMemo(
    () => scopedInbox.filter((i) => i.status === 'Baru').length,
    [scopedInbox],
  );

  const proSyncEligible =
    isTauriRuntime() &&
    !dbStatus?.isDemoMode &&
    !locked &&
    Boolean(db) &&
    isProAutoSyncEligible(proSyncStatus);

  const triggerAutoProSync = useCallback(
    async (
      reason: 'startup' | 'online' | 'debounced' | 'interval' | 'manual',
      force = false,
    ) => {
      if (!proSyncEligible || !db) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setProSyncIndicator('offline');
        return;
      }
      if (!force && Date.now() < proSyncBackoffRef.current.nextRetryAt) {
        return;
      }
      setProSyncIndicator('syncing');
      try {
        const outcome = await runProSyncGuarded({ joinIfRunning: reason === 'manual' });
        if (outcome.skipped) return;
        const res = outcome.result;
        proSyncBackoffRef.current = { failures: 0, nextRetryAt: 0 };
        setProSyncIndicator('synced');
        const refreshed = await proSyncGetStatus(false).catch(() => null);
        if (refreshed) setProSyncStatus(refreshed);
        if (
          res.pulledAttendanceApplied + res.pulledBehaviorApplied + res.pulledE2eeApplied > 0
        ) {
          await loadAllData(db);
        }
        if (reason === 'manual') {
          notify(
            'success',
            `Pro Sync selesai (${res.pushedAttendance + res.pulledAttendanceApplied} absensi, ${res.pushedStudents} siswa).`,
          );
        }
      } catch (err) {
        const failures = proSyncBackoffRef.current.failures + 1;
        proSyncBackoffRef.current = {
          failures,
          nextRetryAt: Date.now() + calcProSyncBackoffMs(failures),
        };
        setProSyncIndicator('offline');
        if (reason === 'manual') {
          notify('error', formatInvokeError(err, 'Gagal menjalankan Pro Sync Cloud.'));
        }
      }
    },
    [proSyncEligible, db, loadAllData, notify],
  );

  const triggerAutoProSyncRef = useRef(triggerAutoProSync);
  useEffect(() => {
    triggerAutoProSyncRef.current = triggerAutoProSync;
  }, [triggerAutoProSync]);

  useEffect(() => {
    if (!proSyncEligible) {
      proSyncStartupDoneRef.current = false;
      if (proSyncDebounceTimerRef.current !== null) {
        window.clearTimeout(proSyncDebounceTimerRef.current);
        proSyncDebounceTimerRef.current = null;
      }
      return;
    }

    if (!proSyncStartupDoneRef.current) {
      proSyncStartupDoneRef.current = true;
      void triggerAutoProSyncRef.current('startup');
    }

    const onOnline = () => {
      proSyncBackoffRef.current = { failures: 0, nextRetryAt: 0 };
      void triggerAutoProSyncRef.current('online', true);
    };
    const onOffline = () => {
      setProSyncIndicator('offline');
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    const intervalId = window.setInterval(() => {
      void triggerAutoProSyncRef.current('interval');
    }, AUTO_SYNC_INTERVAL_MS);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.clearInterval(intervalId);
      if (proSyncDebounceTimerRef.current !== null) {
        window.clearTimeout(proSyncDebounceTimerRef.current);
        proSyncDebounceTimerRef.current = null;
      }
    };
  }, [proSyncEligible]);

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
        onEnterDemoMode={handleEnterDemoMode}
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
    if (proSyncEligible) {
      if (proSyncDebounceTimerRef.current !== null) {
        window.clearTimeout(proSyncDebounceTimerRef.current);
      }
      proSyncDebounceTimerRef.current = window.setTimeout(() => {
        proSyncDebounceTimerRef.current = null;
        void triggerAutoProSyncRef.current('debounced');
      }, AUTO_SYNC_DEBOUNCE_MS);
    }
  };

  const handleChangeAcademicYear = async (nextYear: string) => {
    const clean = nextYear.trim();
    if (!clean) return;
    setAcademicYear(clean);
    await updateActiveAcademicYear(db, clean);
    await loadAllData(db);
  };

  return (
    <div className="flex min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      {/* Sidebar Kiri (8 Menu Utama sesuai PRD §6) */}
      <aside className="sticky top-0 flex h-screen w-64 shrink-0 flex-col border-r border-[#E2E8F0] bg-white print:hidden">
        <div className="flex items-center gap-3 border-b border-[#E2E8F0] px-4 py-4">
          {/^data:image\/(png|jpeg|webp);base64,/i.test((settings.logo_base64 ?? '').trim()) ? (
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
              <div key={item.key} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setFocusDonation(false);
                    setActiveTab(item.key);
                  }}
                  aria-current={active ? 'page' : undefined}
                  className={`flex min-w-0 flex-1 items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm font-medium transition focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none ${
                    active
                      ? 'bg-[#0F766E] text-white shadow-xs'
                      : 'text-[#334155] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">{item.label}</span>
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
                  {item.key === 'absensi' && attendanceEarlyWarningCount > 0 && (
                    <span
                      aria-label={`${attendanceEarlyWarningCount} siswa early warning absensi/poin`}
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                        active ? 'bg-white/25 text-white' : 'bg-[#FEF2F2] text-[#DC2626]'
                      }`}
                    >
                      {attendanceEarlyWarningCount}
                    </span>
                  )}
                </button>
                {item.key === 'tentang' && availableUpdate && (
                  <button
                    type="button"
                    onClick={() => setUpdateDialogOpen(true)}
                    title={`Pembaruan v${availableUpdate.version} tersedia — klik untuk detail & pasang`}
                    aria-label={`Pembaruan v${availableUpdate.version} tersedia`}
                    className="shrink-0 rounded-full border border-[#99F6E4] bg-[#F0FDFA] px-2 py-1 text-[10px] font-semibold text-[#0F766E] transition hover:bg-[#CCFBF1] focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none"
                  >
                    v{availableUpdate.version}
                  </button>
                )}
              </div>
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
          {dbStatus?.isDemoMode && (
            <div
              role="region"
              aria-label="Banner Mode Demo"
              className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-950 shadow-xs print:hidden"
            >
              <div className="flex items-center gap-2 font-semibold">
                <Sparkles className="h-4 w-4 text-amber-700" aria-hidden="true" />
                <span>MODE DEMO AKTIF — Data simulasi untuk presentasi, brankas asli Anda aman.</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleResetDemoData()}
                  className={`${btnSecondary} px-2.5 py-1 text-xs`}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Reset Demo</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleExitDemoMode()}
                  className={`${btnPrimary} px-2.5 py-1 text-xs`}
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Keluar Mode Demo</span>
                </button>
              </div>
            </div>
          )}

          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E2E8F0] bg-white px-4 py-2.5 shadow-xs print:hidden">
            <div className="flex flex-wrap items-center gap-2">
              {activeCounselor ? (
                <>
                  <StatusBadge tone="teal" icon={<UserCheck className="h-3.5 w-3.5" />}>
                    Filter Rombel Asuh Aktif: {activeCounselor.name}
                  </StatusBadge>
                  {assignedClasses.length > 0 ? (
                    <span className="text-xs font-medium text-[#475569]">
                      {assignedClasses.length} rombel ({assignedClasses.join(', ')})
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setActiveTab('pengaturan')}
                      className="text-xs font-medium text-[#B45309] hover:underline"
                    >
                      Belum ada rombel asuh pada TA {academicYear} — atur di Pengaturan
                    </button>
                  )}
                </>
              ) : (
                <span className="flex items-center gap-2 text-xs text-[#475569]">
                  <Building2 className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                  <span>
                    Menampilkan <strong className="text-[#0F172A]">Semua Rombel (Sekolah)</strong> • TA{' '}
                    <span className="tabular-nums font-medium">{academicYear}</span>
                  </span>
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {proSyncEligible && (
                <button
                  type="button"
                  onClick={() => void triggerAutoProSync('manual', true)}
                  title={
                    proSyncIndicator === 'syncing'
                      ? 'Sedang menyinkronkan Pro Sync Cloud...'
                      : proSyncIndicator === 'offline'
                        ? 'Offline atau menunggu koneksi — klik untuk coba sinkronkan'
                        : `Tersinkron${proSyncStatus?.lastPullAt ? ` (${proSyncStatus.lastPullAt.slice(0, 16).replace('T', ' ')})` : ''} — klik untuk sinkronkan sekarang`
                  }
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                    proSyncIndicator === 'syncing'
                      ? 'border-[#99F6E4] bg-[#F0FDFA] text-[#0F766E]'
                      : proSyncIndicator === 'offline'
                        ? 'border-amber-200 bg-amber-50 text-amber-800'
                        : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      proSyncIndicator === 'syncing'
                        ? 'animate-pulse bg-[#0F766E]'
                        : proSyncIndicator === 'offline'
                          ? 'bg-amber-500'
                          : 'bg-emerald-500'
                    }`}
                  />
                  <span>
                    {proSyncIndicator === 'syncing'
                      ? 'Menyinkronkan...'
                      : proSyncIndicator === 'offline'
                        ? 'Offline'
                        : 'Tersinkron'}
                  </span>
                </button>
              )}
              <label
                htmlFor="active-counselor-select"
                className="text-xs font-semibold text-[#334155]"
              >
                Guru BK Aktif:
              </label>
              <select
                id="active-counselor-select"
                value={activeCounselor ? activeCounselor.id : 'ALL'}
                onChange={(e) => handleSelectActiveCounselor(e.target.value)}
                className="rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-xs font-medium text-[#0F172A] focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/20 focus:outline-none"
              >
                <option value="ALL">Semua Rombel (Sekolah)</option>
                {activeCounselors.map((c) => {
                  const cnt = classAssignments.filter(
                    (a) => a.academicYear === academicYear && a.counselorId === c.id,
                  ).length;
                  return (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.role === 'koordinator' ? 'Koordinator' : 'Guru BK'} • {cnt} rombel)
                    </option>
                  );
                })}
              </select>
            </div>
          </div>

          {!dbStatus?.isDemoMode &&
            proSyncStatus &&
            (proSyncStatus.licenseStatus === 'grace' || proSyncStatus.gracePeriod) &&
            !proSyncGraceDismissed && (
              <div
                role="region"
                aria-label="Pengingat masa tenggang lisensi Pro Sync"
                className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-2.5 text-xs text-[#92400E] shadow-xs print:hidden"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
                  <p className="min-w-0">
                    <strong>Masa Tenggang Pro Sync</strong>
                    {typeof proSyncStatus.graceDaysRemaining === 'number'
                      ? ` (${Math.max(0, Math.trunc(proSyncStatus.graceDaysRemaining))} hari tersisa)`
                      : ' (14 Hari)'}{' '}
                    — Perbarui lisensi agar sinkronisasi cloud &amp; portal wali tetap berjalan. Data lokal tetap aman offline.
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveTab('pengaturan')}
                    className={`${btnSecondary} px-2.5 py-1 text-xs`}
                  >
                    Kelola di Pengaturan
                  </button>
                  <button
                    type="button"
                    onClick={() => setProSyncGraceDismissed(true)}
                    aria-label="Tutup pengingat masa tenggang untuk sesi ini"
                    className="rounded-lg p-1 text-[#92400E] transition hover:bg-[#FEF3C7]"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}

          {availableUpdate && !updateBannerDismissed && (
            <div
              role="region"
              aria-label="Notifikasi pembaruan aplikasi"
              className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#99F6E4] bg-white px-4 py-3 shadow-xs"
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#F0FDFA] text-[#0F766E]">
                  <Download className="h-4 w-4" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[#0F172A]">
                    Pembaruan v{availableUpdate.version} tersedia
                  </p>
                  <p className="truncate text-xs text-[#475569]">
                    Anda dapat memperbarui sekarang tanpa mengganggu pekerjaan atau menghapus data siswa.
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setUpdateDialogOpen(true);
                    void handleInstallAvailableUpdate();
                  }}
                  className={`${btnPrimary} px-3 py-1.5 text-xs`}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Perbarui Sekarang</span>
                </button>
                <button
                  type="button"
                  onClick={() => setUpdateBannerDismissed(true)}
                  className={`${btnSecondary} px-3 py-1.5 text-xs`}
                >
                  Nanti
                </button>
                <button
                  type="button"
                  onClick={() => setUpdateBannerDismissed(true)}
                  aria-label="Tutup sementara notifikasi pembaruan"
                  className="rounded-lg p-1.5 text-[#475569] transition hover:bg-slate-100 hover:text-[#0F172A] focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          {activeTab === 'beranda' && (
            <BerandaPage
              settings={effectiveSettings ?? settings}
              students={scopedStudents}
              totalStudents={activeStudentsCount}
              classCount={classCount}
              akpdCount={activeAkpdCount}
              rplCount={scopedRplDocuments.length}
              warnings={warnings}
              attendanceEarlyWarningCount={attendanceEarlyWarningCount}
              counselingRecords={scopedCounselingRecords}
              studentInbox={scopedInbox}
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
              settings={effectiveSettings ?? settings}
              students={scopedStudents}
              questions={questions}
              academicYear={academicYear}
              activeCounselorId={activeCounselor?.id ?? null}
              isDemoMode={Boolean(dbStatus?.isDemoMode)}
              onChangeAcademicYear={handleChangeAcademicYear}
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

          {activeTab === 'absensi' && (
            <AttendancePointsPage
              db={db}
              settings={effectiveSettings ?? settings}
              students={scopedStudents}
              academicYear={academicYear}
              activeCounselorId={activeCounselor?.id ?? null}
              isDemoMode={Boolean(dbStatus?.isDemoMode)}
              onReload={reloadAll}
              notify={notify}
            />
          )}

          {activeTab === 'asesmen' && (
            <AssessmentsPage
              db={db}
              settings={effectiveSettings ?? settings}
              students={scopedStudents}
              questions={questions}
              responses={scopedAkpdResponses}
              sociometrySessions={scopedSociometry}
              otherAssessments={scopedOtherAssessments}
              customInstruments={customInstruments}
              customInstrumentItems={customInstrumentItems}
              academicYear={academicYear}
              activeCounselorId={activeCounselor?.id ?? null}
              isDemoMode={Boolean(dbStatus?.isDemoMode)}
              onChangeAcademicYear={handleChangeAcademicYear}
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
              settings={effectiveSettings ?? settings}
              students={scopedStudents}
              questions={questions}
              responses={scopedAkpdResponses}
              rplDocuments={scopedRplDocuments}
              academicYear={academicYear}
              prefillRpl={prefillRpl}
              onClearPrefill={() => setPrefillRpl(null)}
              onOpenCalendar={() => setActiveTab('kalender')}
              onOpenJournals={() => {
                setReportsSubTab('jurnal');
                setActiveTab('laporan');
              }}
              onOpenEvaluation={(rplId) => {
                setPrefillEvalRplId(rplId);
                setReportsSubTab('evaluasi');
                setActiveTab('laporan');
              }}
              activeCounselorId={activeCounselor?.id ?? null}
              onReload={reloadAll}
              notify={notify}
            />
          )}

          {activeTab === 'kalender' && (
            <CalendarPage
              db={db}
              settings={effectiveSettings ?? settings}
              rplDocuments={scopedRplDocuments}
              onNavigate={(t) => setActiveTab(t)}
              onReload={reloadAll}
              notify={notify}
              isDemoMode={Boolean(dbStatus?.isDemoMode)}
            />
          )}

          {activeTab === 'layanan' && (
            <ServicesCasesPage
              db={db}
              settings={effectiveSettings ?? settings}
              students={scopedStudents}
              counselingRecords={scopedCounselingRecords}
              studentInbox={scopedInbox}
              behaviorLogs={scopedBehaviorLogs}
              homeVisits={scopedHomeVisits}
              guestBook={scopedGuestBook}
              sensitiveUnlocked={sensitiveUnlocked}
              onSetSensitiveUnlocked={setSensitiveUnlocked}
              prefillCounseling={prefillCounseling}
              onClearPrefillCounseling={() => setPrefillCounseling(null)}
              onCreateCaseDoc={(req) => {
                setPrefillCaseDoc(req);
                setActiveTab('persuratan');
              }}
              onNavigate={setActiveTab}
              activeCounselorId={activeCounselor?.id ?? null}
              onReload={reloadAll}
              notify={notify}
            />
          )}

          {activeTab === 'persuratan' && (
            <LettersPage
              db={db}
              settings={effectiveSettings ?? settings}
              students={scopedStudents}
              generatedLetters={scopedLetters}
              caseDocuments={scopedCaseDocuments}
              prefillCaseDoc={prefillCaseDoc}
              onClearPrefillCaseDoc={() => setPrefillCaseDoc(null)}
              activeCounselorId={activeCounselor?.id ?? null}
              onReload={reloadAll}
              notify={notify}
            />
          )}

          {activeTab === 'laporan' && (
            <ReportsPage
              db={db}
              settings={effectiveSettings ?? settings}
              students={scopedStudents}
              rplDocuments={scopedRplDocuments}
              bkJournals={scopedBkJournals}
              bkEvaluations={scopedBkEvaluations}
              counselingRecords={scopedCounselingRecords}
              homeVisits={scopedHomeVisits}
              behaviorLogs={scopedBehaviorLogs}
              guestBook={scopedGuestBook}
              academicYear={academicYear}
              onChangeAcademicYear={handleChangeAcademicYear}
              initialSubTab={reportsSubTab}
              prefillEvalRplId={prefillEvalRplId}
              onClearPrefillEvalRplId={() => setPrefillEvalRplId(null)}
              activeCounselorId={activeCounselor?.id ?? null}
              onReload={reloadAll}
              notify={notify}
            />
          )}

          {activeTab === 'kepala_sekolah' && (
            <PrincipalDashboardPage
              db={db}
              settings={settings}
              academicYear={academicYear}
              availableAcademicYears={availableAcademicYears}
              notify={notify}
            />
          )}

          {activeTab === 'pengaturan' && (
            <SettingsPage
              db={db}
              dbStatus={dbStatus}
              settings={settings}
              academicYear={academicYear}
              bkCounselors={bkCounselors}
              assignmentMatrix={assignmentMatrix}
              theme={theme}
              onChangeTheme={handleChangeTheme}
              onNavigate={(t) => {
                setFocusDonation(false);
                setActiveTab(t);
              }}
              onSettingsChanged={reloadAll}
              onLockNow={() => void lockApp()}
              onEnterDemoMode={handleEnterDemoMode}
              onProSyncStatusChanged={setProSyncStatus}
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
              appAvailableUpdate={availableUpdate}
              onAppUpdateDetected={(found) => setAvailableUpdate(found)}
              onOpenAppUpdateDialog={() => setUpdateDialogOpen(true)}
            />
          )}
          </Suspense>
        </div>
      </main>

      <Modal
        open={updateDialogOpen && Boolean(availableUpdate)}
        onClose={() => {
          if (updateDownload.status !== 'downloading' && updateDownload.status !== 'relaunching') {
            setUpdateDialogOpen(false);
          }
        }}
        title={
          availableUpdate
            ? `Pembaruan Aplikasi v${availableUpdate.version}`
            : 'Pembaruan Aplikasi'
        }
        maxWidthClass="max-w-lg"
      >
        {availableUpdate && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-[#475569]">
                Versi terpasang: <strong className="text-[#0F172A]">v{dbStatus?.appVersion || '0.3.0'}</strong>
              </span>
              <span className="rounded-full border border-[#99F6E4] bg-[#F0FDFA] px-2.5 py-0.5 text-xs font-semibold text-[#0F766E]">
                Versi baru: v{availableUpdate.version}
              </span>
            </div>

            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
              <p className="text-[11px] font-semibold tracking-wide text-[#475569] uppercase">
                Catatan Rilis
              </p>
              <p className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-line text-xs leading-relaxed text-[#334155]">
                {availableUpdate.body}
              </p>
            </div>

            {(updateDownload.status === 'downloading' || updateDownload.status === 'relaunching') && (
              <div className="space-y-2 rounded-xl border border-[#E2E8F0] bg-white p-3.5">
                <div className="flex items-center justify-between gap-2 text-xs font-medium text-[#0F172A]">
                  <span className="flex items-center gap-2">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0F766E]" aria-hidden="true" />
                    <span>
                      {updateDownload.status === 'relaunching'
                        ? 'Memasang & memulai ulang aplikasi...'
                        : 'Mengunduh pembaruan...'}
                    </span>
                  </span>
                  <span className="tabular-nums text-[#0F766E]">
                    {updateDownload.percent !== null ? `${updateDownload.percent}%` : '...'}
                    {' • '}
                    {formatUpdateBytes(updateDownload.downloadedBytes)}
                    {updateDownload.totalBytes
                      ? ` / ${formatUpdateBytes(updateDownload.totalBytes)}`
                      : ''}
                  </span>
                </div>
                <div
                  className="h-2.5 w-full overflow-hidden rounded-full bg-[#E2E8F0]"
                  role="progressbar"
                  aria-label="Progres unduhan pembaruan"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={updateDownload.percent ?? undefined}
                >
                  <div
                    className={`h-full rounded-full bg-[#0F766E] transition-all duration-200 ${
                      updateDownload.percent === null ? 'w-full animate-pulse opacity-80' : ''
                    }`}
                    style={
                      updateDownload.percent !== null
                        ? { width: `${updateDownload.percent}%` }
                        : undefined
                    }
                  />
                </div>
              </div>
            )}

            {updateDownload.status === 'error' && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-3 text-xs text-[#B91C1C]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="leading-relaxed">{updateDownload.errorText}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              {updateDownload.status === 'error' ? (
                <>
                  <button
                    type="button"
                    onClick={() => setUpdateDialogOpen(false)}
                    className={btnSecondary}
                  >
                    Tutup
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleInstallAvailableUpdate()}
                    className={btnPrimary}
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    <span>Coba Lagi</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={
                      updateDownload.status === 'downloading' ||
                      updateDownload.status === 'relaunching'
                    }
                    onClick={() => setUpdateDialogOpen(false)}
                    className={btnSecondary}
                  >
                    Tutup
                  </button>
                  <button
                    type="button"
                    disabled={
                      updateDownload.status === 'downloading' ||
                      updateDownload.status === 'relaunching'
                    }
                    onClick={() => void handleInstallAvailableUpdate()}
                    className={btnPrimary}
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {updateDownload.status === 'downloading'
                        ? 'Mengunduh...'
                        : updateDownload.status === 'relaunching'
                          ? 'Memulai Ulang...'
                          : 'Unduh & Pasang Sekarang'}
                    </span>
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </Modal>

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
