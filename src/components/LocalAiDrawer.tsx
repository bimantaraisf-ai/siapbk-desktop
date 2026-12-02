import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import {
  AlertCircle,
  Bot,
  CalendarPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Download,
  FileCheck2,
  FolderOpen,
  HardDrive,
  Loader2,
  Plus,
  Power,
  PowerOff,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { formatInvokeError, isTauriRuntime } from '../lib/db';
import { Modal, btnDanger, btnSecondary, btnPrimary, inputCls, labelCls } from './ui';

type ProviderPresetId = 'ollama' | 'lm_studio' | 'llama_server' | 'custom';

export interface DetectedLocalProvider {
  id: string;
  name: string;
  baseUrl: string;
  models: string[];
}

export interface LocalConnectionStatus {
  baseUrl: string;
  reachable: boolean;
  models: string[];
}

export interface AiPresetStatus {
  id: string;
  label: string;
  filename: string;
  minRamGb: number;
  approxSizeMb: number;
  installed: boolean;
  hasIncompleteDownload: boolean;
  sizeBytes: number;
  isActive: boolean;
}

export interface AiCustomModelStatus {
  filename: string;
  label: string;
  sizeBytes: number;
  isActive: boolean;
}

export interface AiManagedStatus {
  installed: boolean;
  binaryInstalled: boolean;
  running: boolean;
  baseUrl: string | null;
  modelName: string | null;
  activeModelFilename: string | null;
  activeModelLabel: string | null;
  diskUsageBytes: number;
  hasIncompleteDownload: boolean;
  installing: boolean;
  installingModelId: string | null;
  lastProgress: AiRuntimeProgress | null;
  lastInstallError: string | null;
  presets: AiPresetStatus[];
  customModels: AiCustomModelStatus[];
}

const FALLBACK_PRESETS: AiPresetStatus[] = [
  {
    id: 'qwen2.5-1.5b',
    label: 'Qwen2.5 1.5B (Ringan)',
    filename: 'qwen2.5-1.5b-instruct-q4_k_m.gguf',
    minRamGb: 4,
    approxSizeMb: 1120,
    installed: false,
    hasIncompleteDownload: false,
    sizeBytes: 0,
    isActive: false,
  },
  {
    id: 'qwen2.5-3b',
    label: 'Qwen2.5 3B (Lebih Cerdas)',
    filename: 'qwen2.5-3b-instruct-q4_k_m.gguf',
    minRamGb: 8,
    approxSizeMb: 2048,
    installed: false,
    hasIncompleteDownload: false,
    sizeBytes: 0,
    isActive: false,
  },
  {
    id: 'llama3.2-3b',
    label: 'Llama 3.2 3B (Alternatif)',
    filename: 'Llama-3.2-3B-Instruct-Q4_K_M.gguf',
    minRamGb: 8,
    approxSizeMb: 2048,
    installed: false,
    hasIncompleteDownload: false,
    sizeBytes: 0,
    isActive: false,
  },
];

function formatApproxSizeGb(approxSizeMb: number): string {
  return `~${(approxSizeMb / 1024).toFixed(1).replace('.', ',')} GB`;
}

interface AiRuntimeProgress {
  stage: string;
  percent: number | null;
  downloadedBytes: number;
  totalBytes: number | null;
  message: string;
}

interface AiManagedUninstallResult {
  freedBytes: number;
  status: AiManagedStatus;
}

export interface AiChatMessageInput {
  role: 'user' | 'assistant';
  content: string;
}

export type AiProposedAction =
  | {
      actionId: string;
      summary: string;
      actionType: 'create_calendar_event';
      payload: {
        title: string;
        description?: string | null;
        category?: string | null;
        startAt: string;
        endAt?: string | null;
        allDay?: boolean | null;
        location?: string | null;
        status?: string | null;
      };
    }
  | {
      actionId: string;
      summary: string;
      actionType: 'update_calendar_event';
      payload: {
        id: number;
        title?: string | null;
        description?: string | null;
        category?: string | null;
        startAt?: string | null;
        endAt?: string | null;
        allDay?: boolean | null;
        location?: string | null;
        status?: string | null;
      };
    }
  | {
      actionId: string;
      summary: string;
      actionType: 'update_rpl_status';
      payload: {
        id: number;
        status: string;
        tanggalRencana?: string | null;
        waktuMulai?: string | null;
        waktuSelesai?: string | null;
        tanggalRealisasi?: string | null;
        catatanEvaluasi?: string | null;
      };
    };

interface AiChatResponse {
  reply: string;
  proposedActions: AiProposedAction[];
}

interface AiApplyActionResult {
  actionId: string;
  actionType: string;
  message: string;
}

interface ActionCardState {
  action: AiProposedAction;
  status: 'pending' | 'applying' | 'applied' | 'cancelled';
  resultMessage?: string;
}

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  actions?: ActionCardState[];
}

interface ProviderPresetMeta {
  id: ProviderPresetId;
  label: string;
  badge: string;
  defaultUrl: string;
  ramDisclaimer: string;
  setupGuide: string;
}

const PROVIDER_PRESETS: ProviderPresetMeta[] = [
  {
    id: 'ollama',
    label: 'Ollama',
    badge: 'Port 11434',
    defaultUrl: 'http://127.0.0.1:11434/v1',
    ramDisclaimer:
      'Minimal RAM 4–6 GB (4 GB untuk model 1.5B, disarankan 8 GB untuk model 3B). Berjalan ringan di latar belakang.',
    setupGuide:
      'Jalankan `ollama pull qwen2.5:1.5b` di terminal dan pastikan layanan Ollama aktif pada 127.0.0.1:11434.',
  },
  {
    id: 'lm_studio',
    label: 'LM Studio',
    badge: 'GUI • 1234',
    defaultUrl: 'http://127.0.0.1:1234/v1',
    ramDisclaimer:
      'Minimal RAM 8 GB. Praktis dengan tampilan visual (GUI), namun memerlukan memori ekstra selain model.',
    setupGuide:
      'Buka LM Studio, muat model ringan (mis. Qwen2.5 1.5B/3B), lalu buka tab Local Server dan klik Start Server (port 1234).',
  },
  {
    id: 'llama_server',
    label: 'llama-server manual',
    badge: 'Paling Ringan',
    defaultUrl: 'http://127.0.0.1:8080/v1',
    ramDisclaimer:
      'Minimal RAM 4 GB. Opsi paling ringan dan hemat memori tanpa antarmuka grafis, ideal untuk laptop spesifikasi terbatas.',
    setupGuide:
      'Jalankan `llama-server -m model-anda.gguf --host 127.0.0.1 --port 8080` pada terminal lokal.',
  },
  {
    id: 'custom',
    label: 'Server Kustom (localhost)',
    badge: 'Loopback',
    defaultUrl: 'http://127.0.0.1:11434/v1',
    ramDisclaimer:
      'Minimal RAM bergantung aplikasi & bobot model (1.5B ≥ 4 GB, 3B ≥ 8 GB, 7B+ ≥ 16 GB).',
    setupGuide:
      'Pastikan server OpenAI-compatible berjalan di alamat loopback (127.0.0.1, localhost, atau [::1]) lalu klik Cek.',
  },
];

const QUICK_PROMPTS: Array<{ label: string; prompt: string }> = [
  {
    label: 'Cek jadwal minggu ini',
    prompt: 'Cek jadwal agenda BK minggu ini dan tampilkan yang belum terlaksana.',
  },
  {
    label: 'Ringkas progres RPL',
    prompt: 'Ringkas progres Program & RPL saat ini beserta dokumen yang masih draft atau tertunda.',
  },
  {
    label: 'Cari data siswa',
    prompt: 'Cari ringkasan data siswa yang memiliki tanda risiko atau intervensi aktif.',
  },
  {
    label: 'Usulkan jadwal konseling',
    prompt: 'Usulkan agenda konseling tindak lanjut besok pukul 09:00 di Ruang BK.',
  },
];

function formatModelDisplayName(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  const base = trimmed.split(/[\\/]/).pop()?.trim() ?? trimmed;
  const withoutGguf = base.toLowerCase().endsWith('.gguf') ? base.slice(0, -5) : base;
  if (withoutGguf.toLowerCase() === 'qwen2.5-1.5b-instruct-q4_k_m') {
    return 'Qwen2.5 1.5B (Ringan)';
  }
  return withoutGguf;
}

function formatBytesId(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${Math.round(mb)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(1).replace('.', ',')} GB`;
}

function actionDetailRows(action: AiProposedAction): Array<{ label: string; value: string }> {
  if (action.actionType === 'create_calendar_event') {
    const p = action.payload;
    return [
      { label: 'Judul Agenda', value: p.title },
      { label: 'Mulai', value: p.startAt },
      ...(p.endAt ? [{ label: 'Selesai', value: p.endAt }] : []),
      { label: 'Kategori', value: p.category || 'umum' },
      { label: 'Status', value: p.status || 'terjadwal' },
      ...(p.location ? [{ label: 'Lokasi', value: p.location }] : []),
      ...(p.description ? [{ label: 'Catatan', value: p.description }] : []),
    ];
  }
  if (action.actionType === 'update_calendar_event') {
    const p = action.payload;
    return [
      { label: 'ID Agenda', value: `#${p.id}` },
      ...(p.title ? [{ label: 'Judul Baru', value: p.title }] : []),
      ...(p.startAt ? [{ label: 'Mulai', value: p.startAt }] : []),
      ...(p.endAt ? [{ label: 'Selesai', value: p.endAt }] : []),
      ...(p.category ? [{ label: 'Kategori', value: p.category }] : []),
      ...(p.status ? [{ label: 'Status Baru', value: p.status }] : []),
      ...(p.location ? [{ label: 'Lokasi', value: p.location }] : []),
      ...(p.description ? [{ label: 'Catatan', value: p.description }] : []),
    ];
  }
  const p = action.payload;
  return [
    { label: 'ID Dokumen RPL', value: `#${p.id}` },
    { label: 'Status Baru', value: p.status },
    ...(p.tanggalRencana ? [{ label: 'Tanggal Rencana', value: p.tanggalRencana }] : []),
    ...(p.waktuMulai || p.waktuSelesai
      ? [{ label: 'Jam Layanan', value: `${p.waktuMulai || '--:--'} – ${p.waktuSelesai || '--:--'}` }]
      : []),
    ...(p.tanggalRealisasi ? [{ label: 'Tanggal Realisasi', value: p.tanggalRealisasi }] : []),
    ...(p.catatanEvaluasi ? [{ label: 'Catatan Evaluasi', value: p.catatanEvaluasi }] : []),
  ];
}

function actionHeading(actionType: AiProposedAction['actionType']): string {
  if (actionType === 'create_calendar_event') return 'Tambah Agenda Kalender';
  if (actionType === 'update_calendar_event') return 'Perbarui Agenda Kalender';
  return 'Perbarui Status RPL';
}

export function LocalAiDrawer({
  open,
  onClose,
  onReload,
  notify,
}: {
  open: boolean;
  onClose: () => void;
  onReload: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [managedStatus, setManagedStatus] = useState<AiManagedStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [cancellingInstall, setCancellingInstall] = useState(false);
  const [installProgress, setInstallProgress] = useState<AiRuntimeProgress | null>(null);
  const [installError, setInstallError] = useState('');
  const [startingRuntime, setStartingRuntime] = useState(false);
  const [stoppingRuntime, setStoppingRuntime] = useState(false);
  const [uninstallConfirmOpen, setUninstallConfirmOpen] = useState(false);
  const [uninstalling, setUninstalling] = useState(false);

  const [selectedInstallPresetId, setSelectedInstallPresetId] = useState('qwen2.5-1.5b');
  const [switchingModel, setSwitchingModel] = useState(false);
  const [importingModel, setImportingModel] = useState(false);
  const [addModelsExpanded, setAddModelsExpanded] = useState(false);
  const [deleteModelTarget, setDeleteModelTarget] = useState<{
    filename: string;
    label: string;
    sizeBytes: number;
  } | null>(null);
  const [deletingModel, setDeletingModel] = useState(false);

  const [advancedExpanded, setAdvancedExpanded] = useState(false);
  const [selectedPreset, setSelectedPreset] = useState<ProviderPresetId>('ollama');
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:11434/v1');
  const [detectedProviders, setDetectedProviders] = useState<DetectedLocalProvider[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [connectedUrl, setConnectedUrl] = useState('');
  const [setupExpanded, setSetupExpanded] = useState(true);

  const [detecting, setDetecting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [inputText, setInputText] = useState('');
  const [turns, setTurns] = useState<ChatTurn[]>([]);

  const chatEndRef = useRef<HTMLDivElement>(null);
  const autoStartOnReadyRef = useRef(false);
  const lastInstallModelIdRef = useRef<string | null>(null);

  const activePresetMeta = useMemo(
    () => PROVIDER_PRESETS.find((p) => p.id === selectedPreset) ?? PROVIDER_PRESETS[0],
    [selectedPreset],
  );

  const detectedById = useMemo(() => {
    const map = new Map<string, DetectedLocalProvider>();
    for (const p of detectedProviders) map.set(p.id, p);
    return map;
  }, [detectedProviders]);

  const connectManagedEndpoint = useCallback(
    async (status: AiManagedStatus) => {
      if (!status.running || !status.baseUrl) return;
      setBaseUrl(status.baseUrl);
      setConnectedUrl(status.baseUrl);
      try {
        const conn = await invoke<LocalConnectionStatus>('ai_check_connection', {
          baseUrl: status.baseUrl,
        });
        const list =
          conn.models.length > 0
            ? conn.models
            : status.modelName
              ? [status.modelName]
              : [];
        setModels(list);
        setSelectedModel(list[0] ?? status.modelName ?? '');
      } catch {
        if (status.modelName) {
          setModels([status.modelName]);
          setSelectedModel(status.modelName);
        }
      }
      setSetupExpanded(false);
    },
    [],
  );

  const syncManagedStatus = useCallback(
    async (status: AiManagedStatus) => {
      setManagedStatus(status);
      setInstalling(status.installing);
      if (status.installing) {
        setInstallProgress((prev) => {
          if (
            prev &&
            status.lastProgress &&
            prev.downloadedBytes > status.lastProgress.downloadedBytes
          ) {
            return prev;
          }
          return (
            status.lastProgress ?? {
              stage: 'resolving',
              percent: null,
              downloadedBytes: 0,
              totalBytes: null,
              message: 'Pengunduhan AI lokal sedang berjalan di latar belakang...',
            }
          );
        });
        setInstallError('');
      } else {
        setInstallProgress(null);
        setInstallError(status.lastInstallError ?? '');
      }
      if (status.running && status.baseUrl) {
        await connectManagedEndpoint(status);
      }
    },
    [connectManagedEndpoint],
  );

  const refreshManagedStatus = useCallback(async () => {
    if (!isTauriRuntime()) return null;
    setLoadingStatus(true);
    try {
      const status = await invoke<AiManagedStatus>('ai_managed_status');
      await syncManagedStatus(status);
      return status;
    } catch (err) {
      setErrorMsg(formatInvokeError(err, 'Gagal memeriksa status runtime AI lokal.'));
      return null;
    } finally {
      setLoadingStatus(false);
    }
  }, [syncManagedStatus]);

  useEffect(() => {
    if (!open) return;
    setAdvancedExpanded(false);
    void refreshManagedStatus();
  }, [open, refreshManagedStatus]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !uninstallConfirmOpen && !deleteModelTarget) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, uninstallConfirmOpen, deleteModelTarget]);

  useEffect(() => {
    if (open) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [open, turns, sending]);

  const handleStartManaged = useCallback(async () => {
    if (!isTauriRuntime()) {
      setErrorMsg('Asisten AI Lokal memerlukan aplikasi desktop SI Guru BK (runtime Tauri).');
      return;
    }
    setStartingRuntime(true);
    setErrorMsg('');
    try {
      const status = await invoke<AiManagedStatus>('ai_managed_start');
      await syncManagedStatus(status);
      notify('success', 'AI lokal aktif dan siap digunakan.');
    } catch (err) {
      setErrorMsg(formatInvokeError(err, 'Gagal menyalakan mesin AI lokal.'));
    } finally {
      setStartingRuntime(false);
    }
  }, [notify, syncManagedStatus]);

  useEffect(() => {
    if (!open || !isTauriRuntime()) return;
    let active = true;
    const unlistenPromise = listen<AiRuntimeProgress>('ai-runtime-progress', (event) => {
      if (!active) return;
      const payload = event.payload;
      if (payload.stage === 'ready') {
        setInstalling(false);
        setInstallError('');
        setInstallProgress(payload);
        const shouldAutoStart = autoStartOnReadyRef.current;
        autoStartOnReadyRef.current = false;
        void refreshManagedStatus().then((status) => {
          if (shouldAutoStart && active && status?.installed && !status.running) {
            void handleStartManaged();
          } else if (!shouldAutoStart && active && status?.running) {
            notify('success', 'Model baru selesai diunduh. Pilih di daftar Model Aktif untuk menggunakannya.');
          }
        });
        return;
      }
      if (payload.stage === 'error' || payload.stage === 'cancelled') {
        autoStartOnReadyRef.current = false;
        setInstalling(false);
        setInstallProgress(null);
        setInstallError(payload.message || 'Pengunduhan runtime AI lokal gagal.');
        void refreshManagedStatus();
        return;
      }
      setInstalling(true);
      setInstallError('');
      setInstallProgress(payload);
    });
    return () => {
      active = false;
      void unlistenPromise.then((fn) => fn());
    };
  }, [open, refreshManagedStatus, handleStartManaged]);

  const handleStopManaged = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setStoppingRuntime(true);
    setErrorMsg('');
    try {
      const prevUrl = managedStatus?.baseUrl;
      const status = await invoke<AiManagedStatus>('ai_managed_stop');
      await syncManagedStatus(status);
      if (prevUrl && connectedUrl === prevUrl) {
        setConnectedUrl('');
        setModels([]);
        setSelectedModel('');
      }
      notify('info', 'AI lokal dimatikan untuk menghemat RAM.');
    } catch (err) {
      setErrorMsg(formatInvokeError(err, 'Gagal mematikan mesin AI lokal.'));
    } finally {
      setStoppingRuntime(false);
    }
  }, [connectedUrl, managedStatus?.baseUrl, notify, syncManagedStatus]);

  const handleManagedInstall = useCallback(
    async (modelIdOverride?: string) => {
      if (!isTauriRuntime()) {
        setErrorMsg('Asisten AI Lokal memerlukan aplikasi desktop SI Guru BK (runtime Tauri).');
        return;
      }
      const targetId = modelIdOverride ?? selectedInstallPresetId;
      lastInstallModelIdRef.current = targetId;
      autoStartOnReadyRef.current = !managedStatus?.running;
      setInstalling(true);
      setCancellingInstall(false);
      setInstallError('');
      setErrorMsg('');
      setInstallProgress((prev) =>
        prev && prev.downloadedBytes > 0
          ? prev
          : {
              stage: 'resolving',
              percent: null,
              downloadedBytes: 0,
              totalBytes: null,
              message:
                targetId === 'binary-only'
                  ? 'Menyiapkan pengunduhan mesin llama-server...'
                  : 'Menyiapkan pengunduhan runtime & model AI lokal...',
            },
      );

      try {
        const status = await invoke<AiManagedStatus>('ai_managed_install', {
          modelId: targetId,
        });
        await syncManagedStatus(status);
        if (!status.installing && status.installed && !status.running) {
          const shouldAutoStart = autoStartOnReadyRef.current;
          autoStartOnReadyRef.current = false;
          if (shouldAutoStart) {
            await handleStartManaged();
          }
        }
      } catch (err) {
        autoStartOnReadyRef.current = false;
        setInstalling(false);
        setInstallProgress(null);
        setInstallError(formatInvokeError(err, 'Pengunduhan runtime AI lokal gagal.'));
        void refreshManagedStatus();
      }
    },
    [
      handleStartManaged,
      managedStatus?.running,
      refreshManagedStatus,
      selectedInstallPresetId,
      syncManagedStatus,
    ],
  );

  const handleImportLocalModel = useCallback(async () => {
    if (!isTauriRuntime()) {
      setErrorMsg('Asisten AI Lokal memerlukan aplikasi desktop SI Guru BK (runtime Tauri).');
      return;
    }
    setErrorMsg('');
    try {
      const selected = await openFileDialog({
        multiple: false,
        filters: [{ name: 'Model GGUF Lokal', extensions: ['gguf'] }],
      });
      if (!selected || Array.isArray(selected)) return;

      setImportingModel(true);
      const status = await invoke<AiManagedStatus>('ai_managed_import_local_model', {
        sourcePath: selected,
      });
      await syncManagedStatus(status);

      if (!status.binaryInstalled) {
        notify('info', 'Model .gguf berhasil diimpor. Mengunduh mesin llama-server (~24 MB)...');
        await handleManagedInstall('binary-only');
        return;
      }

      if (!status.running) {
        await handleStartManaged();
      } else {
        notify('success', 'Model .gguf lokal berhasil diimpor dan diaktifkan.');
      }
    } catch (err) {
      setErrorMsg(formatInvokeError(err, 'Gagal mengimpor berkas .gguf lokal.'));
    } finally {
      setImportingModel(false);
    }
  }, [handleManagedInstall, handleStartManaged, notify, syncManagedStatus]);

  const handleSelectActiveModel = useCallback(
    async (modelFilename: string) => {
      if (!isTauriRuntime() || !modelFilename) return;
      setSwitchingModel(true);
      setErrorMsg('');
      try {
        const status = await invoke<AiManagedStatus>('ai_managed_select_model', {
          modelFilename,
        });
        await syncManagedStatus(status);
        notify(
          'success',
          `Model aktif diganti ke ${status.activeModelLabel || formatModelDisplayName(modelFilename)}.`,
        );
      } catch (err) {
        setErrorMsg(formatInvokeError(err, 'Gagal mengganti model AI aktif.'));
      } finally {
        setSwitchingModel(false);
      }
    },
    [notify, syncManagedStatus],
  );

  const handleConfirmDeleteModel = useCallback(async () => {
    if (!isTauriRuntime() || !deleteModelTarget) return;
    setDeletingModel(true);
    setErrorMsg('');
    try {
      const prevUrl = managedStatus?.baseUrl;
      const targetLabel = deleteModelTarget.label;
      const res = await invoke<AiManagedUninstallResult>('ai_managed_delete_model', {
        modelFilename: deleteModelTarget.filename,
      });
      await syncManagedStatus(res.status);
      if (prevUrl && connectedUrl === prevUrl && !res.status.running) {
        setConnectedUrl('');
        setModels([]);
        setSelectedModel('');
      }
      setDeleteModelTarget(null);
      notify(
        'success',
        `Model "${targetLabel}" dihapus. Ruang penyimpanan dibebaskan: ${formatBytesId(res.freedBytes)}.`,
      );
    } catch (err) {
      setErrorMsg(formatInvokeError(err, 'Gagal menghapus berkas model AI.'));
    } finally {
      setDeletingModel(false);
    }
  }, [connectedUrl, deleteModelTarget, managedStatus?.baseUrl, notify, syncManagedStatus]);

  const handleCancelInstall = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setCancellingInstall(true);
    try {
      await invoke('ai_managed_cancel_install');
    } catch (err) {
      setErrorMsg(formatInvokeError(err, 'Gagal membatalkan pengunduhan AI lokal.'));
    } finally {
      setCancellingInstall(false);
    }
  }, []);

  const handleConfirmUninstall = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setUninstalling(true);
    setErrorMsg('');
    try {
      const prevUrl = managedStatus?.baseUrl;
      const res = await invoke<AiManagedUninstallResult>('ai_managed_uninstall');
      await syncManagedStatus(res.status);
      if (prevUrl && connectedUrl === prevUrl) {
        setConnectedUrl('');
        setModels([]);
        setSelectedModel('');
      }
      setUninstallConfirmOpen(false);
      notify(
        'success',
        `File AI berhasil dihapus. Ruang penyimpanan dibebaskan: ${formatBytesId(res.freedBytes)}.`,
      );
    } catch (err) {
      setErrorMsg(formatInvokeError(err, 'Gagal menghapus berkas AI lokal.'));
    } finally {
      setUninstalling(false);
    }
  }, [connectedUrl, managedStatus?.baseUrl, notify, syncManagedStatus]);

  const applyDetectedProvider = useCallback((provider: DetectedLocalProvider) => {
    const presetId: ProviderPresetId =
      provider.id === 'ollama' || provider.id === 'lm_studio' || provider.id === 'llama_server'
        ? provider.id
        : 'custom';
    setSelectedPreset(presetId);
    setBaseUrl(provider.baseUrl);
    setConnectedUrl(provider.baseUrl);
    setModels(provider.models);
    setSelectedModel((prev) =>
      prev && provider.models.includes(prev) ? prev : (provider.models[0] ?? ''),
    );
  }, []);

  const handleDetectServers = useCallback(async () => {
    if (!isTauriRuntime()) {
      setErrorMsg('Asisten AI Lokal memerlukan aplikasi desktop SI Guru BK (runtime Tauri).');
      return;
    }
    setDetecting(true);
    setErrorMsg('');
    try {
      const found = await invoke<DetectedLocalProvider[]>('ai_detect_local_servers');
      setDetectedProviders(found);
      if (found.length > 0) {
        applyDetectedProvider(found[0]);
        setSetupExpanded(false);
        notify('success', `${found.length} server AI lokal terdeteksi (${found[0].name}).`);
      } else {
        setConnectedUrl('');
        setModels([]);
        setSelectedModel('');
        notify('info', 'Belum ada server AI lokal eksternal aktif pada port standar.');
      }
    } catch (err) {
      setErrorMsg(formatInvokeError(err, 'Gagal memindai server AI lokal.'));
    } finally {
      setDetecting(false);
    }
  }, [applyDetectedProvider, notify]);

  const handleCheckConnection = useCallback(async () => {
    if (!isTauriRuntime()) {
      setErrorMsg('Asisten AI Lokal memerlukan aplikasi desktop SI Guru BK (runtime Tauri).');
      return;
    }
    setChecking(true);
    setErrorMsg('');
    try {
      const status = await invoke<LocalConnectionStatus>('ai_check_connection', { baseUrl });
      setBaseUrl(status.baseUrl);
      setConnectedUrl(status.baseUrl);
      setModels(status.models);
      setSelectedModel((prev) =>
        prev && status.models.includes(prev) ? prev : (status.models[0] ?? ''),
      );
      if (status.models.length > 0) {
        setSetupExpanded(false);
        notify('success', `Terhubung ke ${status.baseUrl} (${status.models.length} model).`);
      } else {
        notify('info', 'Server terjangkau, tetapi belum ada model yang terpasang.');
      }
    } catch (err) {
      setConnectedUrl('');
      setModels([]);
      setSelectedModel('');
      setErrorMsg(formatInvokeError(err, 'Gagal terhubung ke server AI lokal.'));
    } finally {
      setChecking(false);
    }
  }, [baseUrl, notify]);

  const handleSelectPreset = (preset: ProviderPresetMeta) => {
    setSelectedPreset(preset.id);
    setErrorMsg('');
    const detected = detectedById.get(preset.id);
    if (detected) {
      applyDetectedProvider(detected);
    } else if (preset.id !== 'custom') {
      setBaseUrl(preset.defaultUrl);
      if (connectedUrl !== preset.defaultUrl) {
        setConnectedUrl('');
        setModels([]);
        setSelectedModel('');
      }
    }
  };

  const handleSendMessage = async (rawPrompt?: string) => {
    const text = (rawPrompt ?? inputText).trim();
    if (!text || sending) return;

    if (!isTauriRuntime()) {
      setErrorMsg('Asisten AI Lokal memerlukan aplikasi desktop SI Guru BK (runtime Tauri).');
      return;
    }
    if (!connectedUrl || !selectedModel.trim()) {
      setErrorMsg(
        managedStatus?.installed
          ? 'Nyalakan AI lokal terlebih dahulu atau pilih server eksternal.'
          : 'Klik "Unduh & Aktifkan AI Lokal" atau hubungkan server eksternal terlebih dahulu.',
      );
      setSetupExpanded(true);
      return;
    }

    const userTurn: ChatTurn = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: text,
    };
    const nextTurns = [...turns, userTurn];
    setTurns(nextTurns);
    if (!rawPrompt) setInputText('');
    setErrorMsg('');
    setSending(true);

    try {
      const historyPayload: AiChatMessageInput[] = nextTurns.slice(-6).map((t) => ({
        role: t.role,
        content: t.content,
      }));
      const res = await invoke<AiChatResponse>('ai_chat', {
        request: {
          baseUrl: connectedUrl,
          model: selectedModel,
          messages: historyPayload,
        },
      });
      const assistantTurn: ChatTurn = {
        id: `a_${Date.now()}`,
        role: 'assistant',
        content: res.reply || 'Tidak ada teks balasan dari model.',
        actions: (res.proposedActions ?? []).map((action) => ({
          action,
          status: 'pending',
        })),
      };
      setTurns((prev) => [...prev, assistantTurn]);
    } catch (err) {
      setErrorMsg(formatInvokeError(err, 'Gagal memproses permintaan ke AI lokal.'));
    } finally {
      setSending(false);
    }
  };

  const updateActionState = (
    turnId: string,
    actionId: string,
    patch: Partial<ActionCardState>,
  ) => {
    setTurns((prev) =>
      prev.map((turn) =>
        turn.id !== turnId || !turn.actions
          ? turn
          : {
              ...turn,
              actions: turn.actions.map((item) =>
                item.action.actionId === actionId ? { ...item, ...patch } : item,
              ),
            },
      ),
    );
  };

  const handleApplyAction = async (turnId: string, action: AiProposedAction) => {
    updateActionState(turnId, action.actionId, { status: 'applying' });
    setErrorMsg('');
    try {
      const res = await invoke<AiApplyActionResult>('ai_apply_action', { action });
      updateActionState(turnId, action.actionId, {
        status: 'applied',
        resultMessage: res.message,
      });
      await onReload();
      notify('success', res.message);
    } catch (err) {
      updateActionState(turnId, action.actionId, { status: 'pending' });
      const msg = formatInvokeError(err, 'Gagal menerapkan perubahan ke database.');
      setErrorMsg(msg);
      notify('error', msg);
    }
  };

  const handleCancelAction = (turnId: string, actionId: string) => {
    updateActionState(turnId, actionId, {
      status: 'cancelled',
      resultMessage: 'Dibatalkan oleh pengguna.',
    });
  };

  const handleResetChat = () => {
    if (sending) return;
    setTurns([]);
    setInputText('');
    setErrorMsg('');
  };

  if (!open) return null;

  const isManagedRunning = Boolean(managedStatus?.running);
  const isManagedInstalled = Boolean(managedStatus?.installed);
  const isBinaryInstalled = Boolean(managedStatus?.binaryInstalled);
  const hasIncompleteDownload = Boolean(managedStatus?.hasIncompleteDownload);
  const isIntegrityOrCancelError =
    /sha-256|integritas|korup|dibatalkan|zip/i.test(installError) || !hasIncompleteDownload;
  const diskUsageLabel = formatBytesId(managedStatus?.diskUsageBytes ?? 0);
  const displayModelLabel = formatModelDisplayName(selectedModel);
  const managedModelLabel =
    managedStatus?.activeModelLabel ||
    formatModelDisplayName(managedStatus?.modelName) ||
    'Qwen2.5 1.5B (Ringan)';
  const presetCatalog = managedStatus?.presets?.length ? managedStatus.presets : FALLBACK_PRESETS;
  const selectedInstallPreset =
    presetCatalog.find((p) => p.id === selectedInstallPresetId) ?? presetCatalog[0];
  const installedModels = [
    ...presetCatalog
      .filter((p) => p.installed)
      .map((p) => ({
        filename: p.filename,
        label: p.label,
        sizeBytes: p.sizeBytes,
        isActive: p.isActive,
      })),
    ...(managedStatus?.customModels ?? []).map((c) => ({
      filename: c.filename,
      label: c.label,
      sizeBytes: c.sizeBytes,
      isActive: c.isActive,
    })),
  ];
  const uninstalledPresets = presetCatalog.filter((p) => !p.installed);
  const activeModelFilename =
    managedStatus?.activeModelFilename ??
    installedModels.find((m) => m.isActive)?.filename ??
    installedModels[0]?.filename ??
    '';

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/25 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget && !uninstallConfirmOpen && !deleteModelTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="local-ai-drawer-title"
        className="flex h-full w-full max-w-[540px] flex-col border-l border-[#E2E8F0] bg-white text-[#0F172A] shadow-2xl"
      >
        {/* Header */}
        <header className="flex items-center justify-between gap-3 border-b border-[#E2E8F0] bg-white px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#99F6E4] bg-[#F0FDFA] text-[#0F766E]">
              <Sparkles className="h-4.5 w-4.5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2
                  id="local-ai-drawer-title"
                  className="truncate text-sm font-semibold text-[#0F172A]"
                >
                  Asisten AI Lokal
                </h2>
                <span className="inline-flex items-center gap-1 rounded-full border border-[#99F6E4] bg-[#F0FDFA] px-2 py-0.5 text-[10px] font-semibold text-[#0F766E]">
                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                  100% Offline
                </span>
              </div>
              <p className="truncate text-xs text-[#475569]">
                {connectedUrl && (displayModelLabel || managedStatus?.activeModelLabel)
                  ? isManagedRunning && connectedUrl === managedStatus?.baseUrl
                    ? `AI Instan Aktif • ${managedStatus?.activeModelLabel || displayModelLabel}`
                    : `${activePresetMeta.label} • ${displayModelLabel}`
                  : 'Opsional • Berjalan di perangkat lokal'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleResetChat}
              disabled={sending || (turns.length === 0 && !errorMsg)}
              aria-label="Mulai chat baru"
              title="Mulai percakapan baru"
              className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-xs font-medium text-[#334155] transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Chat Baru</span>
            </button>
            <button
              type="button"
              onClick={() => setSetupExpanded((v) => !v)}
              aria-expanded={setupExpanded}
              className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-xs font-medium text-[#334155] transition hover:bg-slate-100"
            >
              <span>Kelola AI</span>
              {setupExpanded ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup Asisten AI Lokal"
              className="rounded-lg p-2 text-[#475569] transition hover:bg-slate-100 hover:text-[#0F172A] focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Panel Mode Instan & Pengaturan Lanjutan */}
        {setupExpanded && (
          <div className="max-h-[58vh] space-y-3 overflow-y-auto border-b border-[#E2E8F0] bg-[#F8FAFC] px-5 py-4">
            {loadingStatus && !managedStatus ? (
              <div className="flex items-center gap-2 rounded-xl border border-[#E2E8F0] bg-white px-4 py-3 text-xs text-[#475569]">
                <Loader2 className="h-4 w-4 animate-spin text-[#0F766E]" aria-hidden="true" />
                <span>Memeriksa kesiapan AI lokal di perangkat...</span>
              </div>
            ) : installing ? (
              /* Progress Unduhan */
              <div className="space-y-3 rounded-xl border border-[#99F6E4] bg-white p-4 shadow-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#0F172A]">
                    Menyiapkan AI Lokal Otomatis
                  </span>
                  <span className="text-xs font-semibold tabular-nums text-[#0F766E]">
                    {installProgress?.percent !== null && installProgress?.percent !== undefined
                      ? `${installProgress.percent}%`
                      : '...'}
                  </span>
                </div>

                <div
                  role="progressbar"
                  aria-label="Progres pengunduhan AI lokal"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={installProgress?.percent ?? undefined}
                  className="h-2.5 w-full overflow-hidden rounded-full bg-[#E2E8F0]"
                >
                  <div
                    className={`h-full rounded-full bg-[#0F766E] transition-all duration-200 ${
                      installProgress?.percent === null || installProgress?.percent === undefined
                        ? 'w-full animate-pulse opacity-80'
                        : ''
                    }`}
                    style={
                      installProgress?.percent !== null && installProgress?.percent !== undefined
                        ? { width: `${installProgress.percent}%` }
                        : undefined
                    }
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#475569]">
                  <span>{installProgress?.message || 'Mengunduh berkas AI...'}</span>
                  {installProgress && installProgress.downloadedBytes > 0 && (
                    <span className="font-medium tabular-nums text-[#0F172A]">
                      {formatBytesId(installProgress.downloadedBytes)}
                      {installProgress.totalBytes
                        ? ` / ${formatBytesId(installProgress.totalBytes)}`
                        : ''}
                    </span>
                  )}
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={cancellingInstall}
                    onClick={() => void handleCancelInstall()}
                    className={`${btnSecondary} px-3 py-1.5 text-xs`}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{cancellingInstall ? 'Membatalkan...' : 'Batalkan Unduhan'}</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                {installError && (
                  <div
                    role="alert"
                    className="space-y-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-3.5 text-xs text-[#B91C1C]"
                  >
                    <div className="flex items-start gap-2">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="font-medium">{installError}</p>
                        <p className="text-[11px] text-[#991B1B]">
                          {isIntegrityOrCancelError
                            ? 'Berkas sementara dibersihkan demi keamanan.'
                            : 'Progres unduhan tersimpan sementara dan dapat dilanjutkan tanpa mengulang dari awal.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setInstallError('')}
                        aria-label="Tutup galat unduhan"
                        className="rounded p-0.5 hover:bg-black/5"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() =>
                          void handleManagedInstall(lastInstallModelIdRef.current ?? undefined)
                        }
                        className={`${btnPrimary} px-3 py-1.5 text-xs`}
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {(presetCatalog.find(
                            (p) =>
                              p.id === (lastInstallModelIdRef.current ?? selectedInstallPreset.id),
                          )?.hasIncompleteDownload ?? false) && !isIntegrityOrCancelError
                            ? 'Lanjutkan Unduhan'
                            : 'Coba Unduh Ulang'}
                        </span>
                      </button>
                    </div>
                  </div>
                )}

                {!isManagedInstalled ? (
              /* Mode Instan — Belum Terpasang */
              <div className="space-y-3 rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-xs">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A]">
                      Asisten AI Lokal Siap Pakai
                    </h3>
                    <p className="mt-0.5 text-xs text-[#475569]">
                      Pilih model AI untuk dipasang otomatis atau impor berkas{' '}
                      <code className="font-mono text-[#0F172A]">.gguf</code> dari komputer.
                    </p>
                  </div>
                </div>

                {!isBinaryInstalled && installedModels.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#99F6E4] bg-[#F0FDFA] p-3 text-xs text-[#0F766E]">
                    <span>
                      Model <strong className="font-semibold">{managedModelLabel}</strong> siap,
                      tinggal unduh mesin <code className="font-mono">llama-server</code> (~24 MB).
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleManagedInstall('binary-only')}
                      className={`${btnPrimary} px-3 py-1.5 text-xs`}
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Unduh Mesin (~24 MB)</span>
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2">
                  {presetCatalog.map((preset) => {
                    const isSelected = selectedInstallPreset.id === preset.id;
                    const isDefault = preset.id === 'qwen2.5-1.5b';
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setSelectedInstallPresetId(preset.id)}
                        className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none ${
                          isSelected
                            ? 'border-[#0F766E] bg-[#F0FDFA]/50 ring-1 ring-[#0F766E]/25'
                            : 'border-[#E2E8F0] bg-white hover:border-[#CBD5E1]'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-semibold text-[#0F172A]">
                              {preset.label}
                            </span>
                            {isDefault && (
                              <span className="rounded-full border border-[#99F6E4] bg-[#F0FDFA] px-2 py-0.5 text-[10px] font-semibold text-[#0F766E]">
                                Direkomendasikan
                              </span>
                            )}
                            {preset.hasIncompleteDownload && (
                              <span className="rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-2 py-0.5 text-[10px] font-semibold text-[#92400E]">
                                Unduhan Tertunda
                              </span>
                            )}
                          </div>
                        </div>
                        <span className="shrink-0 rounded-full border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-0.5 text-[10px] font-medium text-[#334155]">
                          {preset.minRamGb} GB RAM • {formatApproxSizeGb(preset.approxSizeMb)}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <button
                    type="button"
                    disabled={startingRuntime || importingModel}
                    onClick={() => void handleManagedInstall()}
                    className={`${btnPrimary} px-4 py-2 text-xs`}
                  >
                    {startingRuntime ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Download className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>
                      {startingRuntime
                        ? 'Menyalakan AI...'
                        : selectedInstallPreset.hasIncompleteDownload
                          ? 'Lanjutkan Unduhan'
                          : 'Unduh & Aktifkan Model Terpilih'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={importingModel || startingRuntime}
                    onClick={() => void handleImportLocalModel()}
                    className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-[#0F766E] transition hover:bg-[#F0FDFA] disabled:opacity-50"
                  >
                    {importingModel ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>
                      {importingModel
                        ? 'Mengimpor .gguf...'
                        : 'Impor file .gguf dari komputer'}
                    </span>
                  </button>
                </div>
              </div>
            ) : (
              /* Status Terpasang & Manajemen Multi-Model */
              <div className="space-y-3 rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                        isManagedRunning
                          ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]'
                          : 'border-[#99F6E4] bg-[#F0FDFA] text-[#0F766E]'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          isManagedRunning ? 'bg-[#059669]' : 'bg-[#0F766E]'
                        }`}
                      />
                      {isManagedRunning ? 'Aktif' : 'Siap Dipakai'}
                    </span>
                    <span className="truncate text-xs font-medium text-[#0F172A]">
                      {managedModelLabel}
                    </span>
                  </div>

                  <span className="inline-flex items-center gap-1 text-[11px] text-[#475569]">
                    <HardDrive className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                    <span>Terpakai: {diskUsageLabel}</span>
                  </span>
                </div>

                {/* Kontrol Nyala/Mati & Pilihan Model Aktif */}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-12 sm:items-end">
                  <div className="sm:col-span-8">
                    <label htmlFor="managed-active-model" className={labelCls}>
                      Model Aktif
                    </label>
                    <div className="flex items-center gap-2">
                      <select
                        id="managed-active-model"
                        value={activeModelFilename}
                        disabled={switchingModel || installedModels.length === 0}
                        onChange={(e) => void handleSelectActiveModel(e.target.value)}
                        className={`${inputCls} py-1.5 text-xs disabled:bg-slate-100`}
                      >
                        {installedModels.map((m) => (
                          <option key={m.filename} value={m.filename}>
                            {m.label} ({formatBytesId(m.sizeBytes)})
                          </option>
                        ))}
                      </select>
                      {switchingModel && (
                        <Loader2
                          className="h-4 w-4 shrink-0 animate-spin text-[#0F766E]"
                          aria-label="Mengganti model aktif"
                        />
                      )}
                    </div>
                  </div>

                  <div className="sm:col-span-4 sm:flex sm:justify-end">
                    {isManagedRunning ? (
                      <button
                        type="button"
                        disabled={stoppingRuntime || switchingModel}
                        onClick={() => void handleStopManaged()}
                        className={`${btnSecondary} w-full justify-center px-3 py-1.5 text-xs sm:w-auto`}
                      >
                        {stoppingRuntime ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <PowerOff className="h-3.5 w-3.5 text-[#475569]" aria-hidden="true" />
                        )}
                        <span>{stoppingRuntime ? 'Mematikan...' : 'Matikan AI'}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={startingRuntime || switchingModel}
                        onClick={() => void handleStartManaged()}
                        className={`${btnPrimary} w-full justify-center px-3 py-1.5 text-xs sm:w-auto`}
                      >
                        {startingRuntime ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Power className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{startingRuntime ? 'Menyalakan...' : 'Nyalakan AI'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Kelola Penyimpanan Per Model */}
                {installedModels.length > 0 && (
                  <div className="space-y-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                    <p className="text-[11px] font-semibold text-[#475569]">
                      Model Terpasang di Perangkat ({installedModels.length})
                    </p>
                    <div className="divide-y divide-[#E2E8F0]">
                      {installedModels.map((m) => (
                        <div
                          key={m.filename}
                          className="flex items-center justify-between gap-2 py-1.5 first:pt-0.5 last:pb-0.5"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-medium text-[#0F172A]">
                                {m.label}
                              </span>
                              {m.isActive && (
                                <span className="rounded-full border border-[#99F6E4] bg-[#F0FDFA] px-1.5 py-0.5 text-[10px] font-semibold text-[#0F766E]">
                                  Aktif
                                </span>
                              )}
                            </div>
                            <p className="text-[10px] text-[#64748B]">
                              Ukuran: {formatBytesId(m.sizeBytes)}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={deletingModel || switchingModel || uninstalling}
                            onClick={() => setDeleteModelTarget(m)}
                            aria-label={`Hapus model ${m.label}`}
                            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#FECACA] bg-white px-2 py-1 text-[11px] font-medium text-[#B91C1C] transition hover:bg-[#FEF2F2] disabled:opacity-50"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                            <span>Hapus</span>
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Tambah Model Lain (Terlipat Ringkas) */}
                <div className="rounded-lg border border-[#E2E8F0] bg-white">
                  <button
                    type="button"
                    aria-expanded={addModelsExpanded}
                    onClick={() => setAddModelsExpanded((v) => !v)}
                    className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-semibold text-[#334155] transition hover:bg-[#F8FAFC]"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Plus className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                      <span>Tambah Model Lain</span>
                    </span>
                    {addModelsExpanded ? (
                      <ChevronUp className="h-3.5 w-3.5 text-[#64748B]" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 text-[#64748B]" aria-hidden="true" />
                    )}
                  </button>

                  {addModelsExpanded && (
                    <div className="space-y-2 border-t border-[#E2E8F0] p-3">
                      {uninstalledPresets.length === 0 ? (
                        <p className="text-[11px] text-[#475569]">
                          Semua model preset sudah terpasang di perangkat.
                        </p>
                      ) : (
                        <div className="space-y-1.5">
                          {uninstalledPresets.map((preset) => (
                            <div
                              key={preset.id}
                              className="flex items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-2"
                            >
                              <div className="min-w-0">
                                <p className="truncate text-xs font-medium text-[#0F172A]">
                                  {preset.label}
                                </p>
                                <p className="text-[10px] text-[#64748B]">
                                  {preset.minRamGb} GB RAM • {formatApproxSizeGb(preset.approxSizeMb)}
                                </p>
                              </div>
                              <button
                                type="button"
                                disabled={installing || importingModel}
                                onClick={() => void handleManagedInstall(preset.id)}
                                className={`${btnSecondary} shrink-0 px-2.5 py-1 text-[11px]`}
                              >
                                <Download className="h-3 w-3 text-[#0F766E]" aria-hidden="true" />
                                <span>
                                  {preset.hasIncompleteDownload ? 'Lanjutkan' : 'Unduh'}
                                </span>
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="pt-1">
                        <button
                          type="button"
                          disabled={importingModel || installing}
                          onClick={() => void handleImportLocalModel()}
                          className={`${btnSecondary} w-full justify-center px-3 py-1.5 text-xs`}
                        >
                          {importingModel ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <FolderOpen className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                          )}
                          <span>
                            {importingModel ? 'Mengimpor .gguf...' : 'Impor file .gguf Lokal'}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex justify-end pt-0.5">
                  <button
                    type="button"
                    disabled={uninstalling || startingRuntime || stoppingRuntime || switchingModel}
                    onClick={() => setUninstallConfirmOpen(true)}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#B91C1C] transition hover:bg-[#FEF2F2] disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                    <span>Hapus Semua File AI (~{diskUsageLabel})</span>
                  </button>
                </div>
              </div>
            )}
              </>
            )}

            {/* Mode Lanjutan (Terlipat) */}
            <div className="rounded-xl border border-[#E2E8F0] bg-white">
              <button
                type="button"
                aria-expanded={advancedExpanded}
                onClick={() => setAdvancedExpanded((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs font-semibold text-[#334155] transition hover:bg-[#F8FAFC]"
              >
                <span>Pengaturan Server Eksternal (Lanjutan)</span>
                {advancedExpanded ? (
                  <ChevronUp className="h-4 w-4 text-[#64748B]" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-[#64748B]" aria-hidden="true" />
                )}
              </button>

              {advancedExpanded && (
                <div className="space-y-3 border-t border-[#E2E8F0] px-4 py-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-[#475569]">
                      Pilih Provider Manual / Eksternal
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleDetectServers()}
                      disabled={detecting || checking}
                      className={`${btnSecondary} px-2.5 py-1 text-[11px]`}
                    >
                      {detecting ? (
                        <Loader2
                          className="h-3 w-3 animate-spin text-[#0F766E]"
                          aria-hidden="true"
                        />
                      ) : (
                        <RefreshCw className="h-3 w-3 text-[#0F766E]" aria-hidden="true" />
                      )}
                      <span>{detecting ? 'Memindai...' : 'Deteksi Server Otomatis'}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {PROVIDER_PRESETS.map((preset) => {
                      const isSelected = selectedPreset === preset.id;
                      const activeProvider = detectedById.get(preset.id);
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => handleSelectPreset(preset)}
                          className={`flex flex-col items-start rounded-xl border p-2.5 text-left transition focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none ${
                            isSelected
                              ? 'border-[#0F766E] bg-[#F0FDFA]/40 ring-1 ring-[#0F766E]/25'
                              : 'border-[#E2E8F0] bg-white hover:border-[#CBD5E1]'
                          }`}
                        >
                          <div className="flex w-full items-center justify-between gap-1.5">
                            <span className="text-xs font-semibold text-[#0F172A]">
                              {preset.label}
                            </span>
                            {activeProvider ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-[#A7F3D0] bg-[#ECFDF5] px-2 py-0.5 text-[10px] font-semibold text-[#047857]">
                                <span className="h-1.5 w-1.5 rounded-full bg-[#059669]" />
                                Aktif
                              </span>
                            ) : (
                              <span className="rounded-full border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 text-[10px] font-medium text-[#475569]">
                                {preset.badge}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-[11px] leading-relaxed text-[#475569]">
                            {preset.ramDisclaimer}
                          </p>
                        </button>
                      );
                    })}
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                    <div className="sm:col-span-7">
                      <label htmlFor="local-ai-url" className={labelCls}>
                        URL Endpoint Loopback
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          id="local-ai-url"
                          type="url"
                          value={baseUrl}
                          onChange={(e) => setBaseUrl(e.target.value)}
                          placeholder="http://127.0.0.1:11434/v1"
                          className={`${inputCls} py-1.5 text-xs`}
                        />
                        <button
                          type="button"
                          onClick={() => void handleCheckConnection()}
                          disabled={checking || detecting}
                          className={`${btnSecondary} shrink-0 px-2.5 py-1.5 text-xs`}
                        >
                          {checking ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            'Cek'
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="sm:col-span-5">
                      <label htmlFor="local-ai-model" className={labelCls}>
                        Model Terpasang
                      </label>
                      <select
                        id="local-ai-model"
                        value={selectedModel}
                        onChange={(e) => setSelectedModel(e.target.value)}
                        disabled={models.length === 0}
                        className={`${inputCls} py-1.5 text-xs disabled:bg-slate-100`}
                      >
                        {models.length === 0 ? (
                          <option value="">Belum ada model</option>
                        ) : (
                          models.map((m) => (
                            <option key={m} value={m}>
                              {formatModelDisplayName(m)}
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                  </div>

                  <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-[11px] leading-relaxed text-[#475569]">
                    <p className="flex items-start gap-1.5">
                      <Cpu className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
                      <span>
                        <strong className="text-[#0F172A]">Patokan RAM model:</strong>{' '}
                        <code className="font-mono text-[#0F172A]">qwen2.5:1.5b</code> — min. 4 GB
                        RAM; <code className="font-mono text-[#0F172A]">qwen2.5:3b</code> — min. 8
                        GB RAM.
                      </span>
                    </p>
                  </div>

                  {!connectedUrl && (
                    <div className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[11px] leading-relaxed text-[#92400E]">
                      <strong className="font-semibold">Panduan {activePresetMeta.label}:</strong>{' '}
                      {activePresetMeta.setupGuide}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Banner Error */}
        {errorMsg && (
          <div
            role="alert"
            className="flex items-start gap-2 border-b border-[#FECACA] bg-[#FEF2F2] px-5 py-2.5 text-xs text-[#B91C1C]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="flex-1">{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg('')}
              aria-label="Tutup pesan galat"
              className="rounded p-0.5 hover:bg-black/5"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Area Percakapan */}
        <div className="flex-1 space-y-4 overflow-y-auto bg-white px-5 py-4">
          {turns.length === 0 ? (
            <div className="space-y-4 py-4">
              <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#0F172A]">
                  <Bot className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                  <span>Mulai Tanya Asisten BK Lokal</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-[#475569]">
                  Tanyakan ringkasan siswa, progres RPL, jadwal minggu ini, atau minta draf agenda
                  baru. Setiap perubahan data selalu meminta konfirmasi Anda terlebih dahulu.
                </p>
              </div>

              <div>
                <p className="mb-2 text-[11px] font-semibold tracking-wide text-[#475569] uppercase">
                  Contoh Pertanyaan Cepat
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {QUICK_PROMPTS.map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      disabled={sending}
                      onClick={() => void handleSendMessage(item.prompt)}
                      className="rounded-xl border border-[#E2E8F0] bg-white px-3 py-2.5 text-left transition hover:border-[#0F766E] hover:bg-[#F0FDFA]/40 focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none disabled:opacity-50"
                    >
                      <p className="text-xs font-semibold text-[#0F172A]">{item.label}</p>
                      <p className="mt-0.5 line-clamp-2 text-[11px] text-[#475569]">
                        {item.prompt}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            turns.map((turn) => (
              <div
                key={turn.id}
                className={`flex flex-col ${turn.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                    turn.role === 'user'
                      ? 'bg-[#0F766E] text-white'
                      : 'border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A]'
                  }`}
                >
                  {turn.content}
                </div>

                {turn.actions && turn.actions.length > 0 && (
                  <div className="mt-2.5 w-full space-y-2.5">
                    {turn.actions.map((item) => {
                      const rows = actionDetailRows(item.action);
                      const isRpl = item.action.actionType === 'update_rpl_status';
                      return (
                        <div
                          key={item.action.actionId}
                          className="rounded-xl border border-[#CBD5E1] bg-white p-3.5 shadow-xs"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2">
                              {isRpl ? (
                                <FileCheck2
                                  className="h-4 w-4 shrink-0 text-[#0F766E]"
                                  aria-hidden="true"
                                />
                              ) : (
                                <CalendarPlus
                                  className="h-4 w-4 shrink-0 text-[#0F766E]"
                                  aria-hidden="true"
                                />
                              )}
                              <div>
                                <p className="text-xs font-semibold text-[#0F172A]">
                                  Konfirmasi: {actionHeading(item.action.actionType)}
                                </p>
                                <p className="text-[11px] text-[#475569]">{item.action.summary}</p>
                              </div>
                            </div>
                          </div>

                          <dl className="mt-2.5 divide-y divide-[#E2E8F0] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1">
                            {rows.map((row) => (
                              <div
                                key={`${row.label}-${row.value}`}
                                className="flex items-start justify-between gap-3 py-1.5 text-[11px]"
                              >
                                <dt className="shrink-0 font-medium text-[#475569]">{row.label}</dt>
                                <dd className="text-right font-semibold text-[#0F172A]">
                                  {row.value}
                                </dd>
                              </div>
                            ))}
                          </dl>

                          {item.status === 'applied' ? (
                            <div className="mt-3 flex items-center gap-1.5 rounded-lg border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2 text-xs font-medium text-[#047857]">
                              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                              <span>{item.resultMessage || 'Perubahan diterapkan.'}</span>
                            </div>
                          ) : item.status === 'cancelled' ? (
                            <div className="mt-3 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs text-[#475569]">
                              {item.resultMessage || 'Usulan dibatalkan.'}
                            </div>
                          ) : (
                            <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                              <button
                                type="button"
                                disabled={item.status === 'applying'}
                                onClick={() => handleCancelAction(turn.id, item.action.actionId)}
                                className={`${btnSecondary} px-3 py-1.5 text-xs`}
                              >
                                Batalkan
                              </button>
                              <button
                                type="button"
                                disabled={item.status === 'applying'}
                                onClick={() => void handleApplyAction(turn.id, item.action)}
                                className={`${btnPrimary} px-3 py-1.5 text-xs`}
                              >
                                {item.status === 'applying' ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                                <span>Terapkan Perubahan</span>
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ))
          )}

          {sending && (
            <div className="flex items-center gap-2 text-xs text-[#475569]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0F766E]" aria-hidden="true" />
              <span>Memproses secara lokal di perangkat...</span>
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        {/* Input Chat */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSendMessage();
          }}
          className="border-t border-[#E2E8F0] bg-white px-5 py-3.5"
        >
          {turns.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {QUICK_PROMPTS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  disabled={sending}
                  onClick={() => void handleSendMessage(item.prompt)}
                  className="rounded-full border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-[11px] font-medium text-[#334155] transition hover:border-[#0F766E] hover:text-[#0F766E] disabled:opacity-50"
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
          <div className="flex items-end gap-2">
            <label htmlFor="local-ai-prompt" className="sr-only">
              Tulis pesan untuk Asisten AI Lokal
            </label>
            <textarea
              id="local-ai-prompt"
              rows={2}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSendMessage();
                }
              }}
              placeholder={
                connectedUrl && selectedModel
                  ? 'Tulis pertanyaan atau minta draf agenda...'
                  : 'Aktifkan AI lokal di atas untuk mulai bertanya...'
              }
              className={`${inputCls} min-h-[44px] resize-none py-2 text-xs`}
            />
            <button
              type="submit"
              disabled={sending || !inputText.trim()}
              aria-label="Kirim pesan"
              className={`${btnPrimary} h-10 shrink-0 px-3.5`}
            >
              {sending ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </form>
      </section>

      {/* Dialog Konfirmasi Hapus Model Satuan */}
      <Modal
        open={deleteModelTarget !== null}
        onClose={() => {
          if (!deletingModel) setDeleteModelTarget(null);
        }}
        title="Hapus Model AI Ini?"
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-xs leading-relaxed text-[#334155]">
            Model <strong className="text-[#0F172A]">{deleteModelTarget?.label}</strong> akan
            dihapus dari perangkat untuk membebaskan sekitar{' '}
            <strong>~{formatBytesId(deleteModelTarget?.sizeBytes ?? 0)}</strong>. Mesin{' '}
            <code className="font-mono text-[#0F172A]">llama-server</code> dan model lain tetap
            tersimpan.
          </p>
          <div className="rounded-lg border border-[#A7F3D0] bg-[#ECFDF5] px-3.5 py-2.5 text-xs leading-relaxed text-[#065F46]">
            Data siswa, dokumen RPL, catatan konseling, asesmen, dan brankas keamanan BK Anda{' '}
            <strong>tidak akan terhapus</strong>.
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={deletingModel}
              onClick={() => setDeleteModelTarget(null)}
              className={btnSecondary}
            >
              Batal
            </button>
            <button
              type="button"
              disabled={deletingModel}
              onClick={() => void handleConfirmDeleteModel()}
              className={btnDanger}
            >
              {deletingModel ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{deletingModel ? 'Menghapus...' : 'Ya, Hapus Model'}</span>
            </button>
          </div>
        </div>
      </Modal>

      {/* Dialog Konfirmasi Hapus File AI */}
      <Modal
        open={uninstallConfirmOpen}
        onClose={() => {
          if (!uninstalling) setUninstallConfirmOpen(false);
        }}
        title="Hapus Semua File AI Lokal?"
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-xs leading-relaxed text-[#334155]">
            Tindakan ini akan menghentikan mesin AI lokal dan menghapus berkas{' '}
            <code className="font-mono text-[#0F172A]">llama-server</code> serta model{' '}
            <code className="font-mono text-[#0F172A]">.gguf</code> untuk membebaskan sekitar{' '}
            <strong>~{diskUsageLabel}</strong> ruang penyimpanan.
          </p>
          <div className="rounded-lg border border-[#A7F3D0] bg-[#ECFDF5] px-3.5 py-2.5 text-xs leading-relaxed text-[#065F46]">
            Data siswa, dokumen RPL, catatan konseling, asesmen, dan brankas keamanan BK Anda{' '}
            <strong>tidak akan terhapus</strong>. Anda dapat mengunduh ulang AI lokal kapan saja.
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={uninstalling}
              onClick={() => setUninstallConfirmOpen(false)}
              className={btnSecondary}
            >
              Batal
            </button>
            <button
              type="button"
              disabled={uninstalling}
              onClick={() => void handleConfirmUninstall()}
              className={btnDanger}
            >
              {uninstalling ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{uninstalling ? 'Menghapus...' : 'Ya, Hapus File AI'}</span>
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
