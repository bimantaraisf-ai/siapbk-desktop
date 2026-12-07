import { useCallback, useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import {
  Cloud,
  CloudUpload,
  Download,
  HardDrive,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Unlink,
  Upload,
} from 'lucide-react';
import { isTauriRuntime, type SqlExecutor } from '../db/client';
import { formatInvokeError } from '../lib/db';
import { exportAllTables, restoreAllTables, type BackupSnapshot } from '../db/queries';
import {
  EMPTY_GDRIVE_STATUS,
  backupToGdriveNow,
  connectGdrive,
  disconnectGdrive,
  exportLocalBackup,
  getGdriveStatus,
  inspectBackupArchive,
  listGdriveBackups,
  prepareDriveRestore,
  restoreBackupArchive,
  setGdriveAutoBackup,
  type BackupManifest,
  type DriveBackupItem,
  type GdriveStatus,
} from '../lib/backup';
import { pickAndReadTextFile, saveTextFile } from '../lib/files';
import { decryptBackupPayload, encryptBackupPayload } from '../lib/security';
import {
  Card,
  Modal,
  StatusBadge,
  btnDanger,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from './ui';

interface PendingArchiveRestore {
  kind: 'local' | 'drive';
  path: string;
  fileName: string;
  manifest: BackupManifest;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTimeId(iso: string): string {
  if (!iso) return 'Belum pernah';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function BackupRestoreCard({
  db,
  isDemoMode = false,
  onRestored,
  notify,
}: {
  db: SqlExecutor;
  isDemoMode?: boolean;
  onRestored: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const tauriMode = isTauriRuntime();
  const [localBusy, setLocalBusy] = useState(false);

  // State Google Drive (Desktop)
  const [driveStatus, setDriveStatus] = useState<GdriveStatus>(EMPTY_GDRIVE_STATUS);
  const [driveHistory, setDriveHistory] = useState<DriveBackupItem[]>([]);
  const [driveBusy, setDriveBusy] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [restoringDriveId, setRestoringDriveId] = useState<string | null>(null);

  // Modal verifikasi PIN untuk restore .sigurubk native (lokal atau Drive)
  const [pendingArchive, setPendingArchive] = useState<PendingArchiveRestore | null>(null);
  const [restorePin, setRestorePin] = useState('');
  const [restorePinErr, setRestorePinErr] = useState('');

  // Modal fallback mode browser
  const [browserBackupMode, setBrowserBackupMode] = useState<'export' | 'restore' | null>(null);
  const [browserPassword, setBrowserPassword] = useState('');
  const [browserRestoreText, setBrowserRestoreText] = useState('');
  const [browserRestoreFile, setBrowserRestoreFile] = useState('');

  const refreshDriveState = useCallback(async (withHistory = true) => {
    if (!tauriMode || isDemoMode) return;
    try {
      const status = await getGdriveStatus();
      setDriveStatus(status);
      if (withHistory && status.connected) {
        setHistoryLoading(true);
        try {
          const items = await listGdriveBackups();
          setDriveHistory(items);
        } finally {
          setHistoryLoading(false);
        }
      } else if (!status.connected) {
        setDriveHistory([]);
      }
    } catch {
      // Abaikan kegagalan penyegaran latar saat offline.
    }
  }, [tauriMode]);

  useEffect(() => {
    void refreshDriveState(true);
    if (!tauriMode || isDemoMode) return;
    let active = true;
    const unlistenPromise = listen('gdrive-backup-updated', () => {
      if (active) void refreshDriveState(true);
    });
    return () => {
      active = false;
      void unlistenPromise.then((fn) => fn());
    };
  }, [tauriMode, isDemoMode, refreshDriveState]);

  async function handleExportLocal() {
    if (!tauriMode) {
      setBrowserPassword('');
      setBrowserBackupMode('export');
      return;
    }
    const dateTag = new Date().toISOString().slice(0, 10);
    const targetPath = await save({
      defaultPath: `sigurubk-backup-${dateTag}.sigurubk`,
      filters: [{ name: 'Cadangan Terenkripsi SI Guru BK', extensions: ['sigurubk'] }],
    });
    if (!targetPath) return;

    setLocalBusy(true);
    try {
      const manifest = await exportLocalBackup(targetPath);
      notify(
        'success',
        `Cadangan terenkripsi (${formatBytes(manifest.dbSize)}) berhasil disimpan.`,
      );
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal mengekspor cadangan .sigurubk.'));
    } finally {
      setLocalBusy(false);
    }
  }

  async function handlePickLocalRestore() {
    if (!tauriMode) {
      const picked = await pickAndReadTextFile({ name: 'Cadangan SI Guru BK', extensions: ['sigurubk'] });
      if (!picked) return;
      setBrowserRestoreFile(picked.name);
      setBrowserRestoreText(picked.text);
      setBrowserPassword('');
      setBrowserBackupMode('restore');
      return;
    }

    const selected = await open({
      multiple: false,
      filters: [{ name: 'Cadangan Terenkripsi SI Guru BK', extensions: ['sigurubk'] }],
    });
    if (!selected || Array.isArray(selected)) return;

    setLocalBusy(true);
    try {
      const manifest = await inspectBackupArchive(selected);
      const fileName = selected.split(/[/\\]/).pop() ?? selected;
      setRestorePin('');
      setRestorePinErr('');
      setPendingArchive({ kind: 'local', path: selected, fileName, manifest });
    } catch (err) {
      notify('error', formatInvokeError(err, 'Berkas .sigurubk rusak atau tidak valid.'));
    } finally {
      setLocalBusy(false);
    }
  }

  async function handlePrepareDriveRestore(item: DriveBackupItem) {
    setRestoringDriveId(item.id);
    try {
      const prepared = await prepareDriveRestore(item.id, item.name);
      setRestorePin('');
      setRestorePinErr('');
      setPendingArchive({
        kind: 'drive',
        path: prepared.stagingPath,
        fileName: prepared.fileName,
        manifest: prepared.manifest,
      });
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal mengunduh cadangan dari Google Drive.'));
    } finally {
      setRestoringDriveId(null);
    }
  }

  async function handleConfirmArchiveRestore(e: React.FormEvent) {
    e.preventDefault();
    if (!pendingArchive) return;
    if (restorePin.trim().length < 4) {
      setRestorePinErr('Masukkan PIN brankas cadangan (minimal 4 karakter).');
      return;
    }

    setLocalBusy(true);
    setRestorePinErr('');
    try {
      await restoreBackupArchive(
        pendingArchive.path,
        restorePin.trim(),
        pendingArchive.kind === 'drive',
      );
      await onRestored();
      notify('success', `Data aplikasi berhasil dipulihkan dari ${pendingArchive.fileName}.`);
      setPendingArchive(null);
      setRestorePin('');
      void refreshDriveState(true);
    } catch (err) {
      setRestorePinErr(
        formatInvokeError(err, 'PIN salah atau pemulihan data gagal.'),
      );
    } finally {
      setLocalBusy(false);
    }
  }

  async function handleConnectDrive() {
    setDriveBusy(true);
    notify('info', 'Membuka browser untuk otorisasi Google Drive...');
    try {
      const status = await connectGdrive();
      setDriveStatus(status);
      notify('success', `Google Drive berhasil terhubung (${status.accountEmail || 'Akun Google'}).`);
      await refreshDriveState(true);
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menghubungkan Google Drive.'));
    } finally {
      setDriveBusy(false);
    }
  }

  async function handleDisconnectDrive() {
    setDriveBusy(true);
    try {
      const status = await disconnectGdrive();
      setDriveStatus(status);
      setDriveHistory([]);
      notify('info', 'Koneksi Google Drive telah diputuskan.');
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal memutuskan akun Google Drive.'));
    } finally {
      setDriveBusy(false);
    }
  }

  async function handleToggleAutoBackup(enabled: boolean) {
    try {
      const status = await setGdriveAutoBackup(enabled);
      setDriveStatus(status);
      notify(
        'info',
        enabled
          ? 'Auto-Backup latar belakang diaktifkan (harian & setelah perubahan data).'
          : 'Auto-Backup latar belakang dinonaktifkan.',
      );
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal mengubah pengaturan Auto-Backup.'));
    }
  }

  async function handleBackupDriveNow() {
    setDriveBusy(true);
    try {
      const status = await backupToGdriveNow();
      setDriveStatus(status);
      notify('success', 'Cadangan terenkripsi berhasil diunggah ke folder "SI Guru BK Backup" di Google Drive.');
      await refreshDriveState(true);
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal mengunggah cadangan ke Google Drive.'));
    } finally {
      setDriveBusy(false);
    }
  }

  async function handleBrowserBackupSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLocalBusy(true);
    try {
      if (browserBackupMode === 'export') {
        const snapshot = await exportAllTables(db);
        const encrypted = await encryptBackupPayload(snapshot, browserPassword);
        const dateTag = new Date().toISOString().slice(0, 10);
        const saved = await saveTextFile(`sigurubk-backup-${dateTag}.sigurubk`, encrypted, {
          name: 'Cadangan Terenkripsi SI Guru BK',
          extensions: ['sigurubk'],
        });
        if (saved) {
          notify('success', `Cadangan terenkripsi berhasil disimpan (${saved}).`);
          setBrowserBackupMode(null);
          setBrowserPassword('');
        }
      } else if (browserBackupMode === 'restore') {
        const snapshot = await decryptBackupPayload<BackupSnapshot>(
          browserRestoreText,
          browserPassword,
        );
        await restoreAllTables(db, snapshot);
        await onRestored();
        notify('success', 'Data aplikasi berhasil dipulihkan dari berkas cadangan (.sigurubk).');
        setBrowserBackupMode(null);
        setBrowserPassword('');
        setBrowserRestoreText('');
      }
    } catch (err) {
      notify('error', formatInvokeError(err, 'Proses cadangan gagal.'));
    } finally {
      setLocalBusy(false);
    }
  }

  return (
    <>
      <Card className="p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] pb-4">
          <div className="flex items-center gap-2.5">
            <HardDrive className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold text-[#0F172A]">
                1.3 Cadangan & Pemulihan (Lokal & Google Drive)
              </h2>
              <p className="text-xs text-[#475569]">
                Paket <code className="font-mono">.sigurubk</code> mengemas berkas data utama,{' '}
                <code className="font-mono">sigurubk.salt</code>, dan segel pemeriksa keaslian berkas secara utuh.
              </p>
            </div>
          </div>
          {tauriMode ? (
            <StatusBadge tone={driveStatus.connected ? 'success' : 'neutral'}>
              {driveStatus.connected ? 'Google Drive Terhubung' : 'Siap Tanpa Internet'}
            </StatusBadge>
          ) : (
            <StatusBadge tone="neutral">Mode Peramban Web</StatusBadge>
          )}
        </div>

        {isDemoMode && (
          <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
            <strong>Mode Demo Aktif:</strong> Cadangan Google Drive dan pemulihan brankas dinonaktifkan agar data asli Anda tetap terisolasi dan aman.
          </div>
        )}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Kolom Kiri: Cadangan Lokal */}
          <div className="flex flex-col justify-between rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
            <div>
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-[#0F172A]">
                  Cadangan Lokal Tanpa Internet (.sigurubk)
                </h3>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#475569]">
                {tauriMode
                  ? 'Ekspor langsung salinan data aman beserta berkas kunci pengamannya ke flashdisk/folder lokal tanpa internet. Saat pemulihan, keaslian berkas dan PIN brankas diperiksa terlebih dahulu sebelum mengganti data aktif.'
                  : 'Mode peramban web memakai cadangan berkunci kata sandi pengaman. Jalankan aplikasi desktop Windows untuk paket cadangan penuh & Google Drive.'}
              </p>
            </div>

            <div className="mt-4 flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={() => void handleExportLocal()}
                disabled={localBusy || isDemoMode}
                className={btnPrimary}
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>{localBusy ? 'Memproses...' : 'Ekspor .sigurubk'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handlePickLocalRestore()}
                disabled={localBusy || isDemoMode}
                className={btnSecondary}
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                <span>Impor / Pulihkan .sigurubk</span>
              </button>
            </div>
          </div>

          {/* Kolom Kanan: Auto-Backup Google Drive */}
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <Cloud className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-[#0F172A]">
                  Auto-Backup Google Drive
                </h3>
              </div>
              {tauriMode && !isDemoMode && driveStatus.connected && (
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#334155]">
                  <input
                    type="checkbox"
                    checked={driveStatus.autoBackupEnabled}
                    onChange={(e) => void handleToggleAutoBackup(e.target.checked)}
                    className="h-4 w-4 rounded border-[#CBD5E1] text-[#0F766E] focus:ring-[#0F766E]"
                  />
                  <span>Auto-Backup Latar</span>
                </label>
              )}
            </div>

            {!tauriMode ? (
              <p className="mt-2 text-xs leading-relaxed text-[#64748B]">
                Sinkronisasi Google Drive Desktop OAuth (PKCE + Windows DPAPI) tersedia saat
                aplikasi dijalankan sebagai aplikasi desktop SI Guru BK.
              </p>
            ) : (
              <div className="mt-3 space-y-3">
                {!driveStatus.clientConfigured && (
                  <div className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]">
                    <code className="font-mono font-semibold">GOOGLE_CLIENT_ID</code> belum diatur.
                    Salin <code className="font-mono">.env.example</code> menjadi{' '}
                    <code className="font-mono">.env</code> dan isi Client ID OAuth Desktop Google
                    untuk mengaktifkan sinkronisasi Drive.
                  </div>
                )}

                <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2.5 text-xs text-[#475569]">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-medium text-[#0F172A]">
                      {driveStatus.connected
                        ? driveStatus.accountEmail || driveStatus.accountName || 'Akun Google Terhubung'
                        : 'Belum terhubung ke Google Drive'}
                    </span>
                    <span className="text-[11px] text-[#64748B]">Folder: SI Guru BK Backup</span>
                  </div>
                  <p className="mt-1">
                    Backup terakhir:{' '}
                    <span className="font-medium text-[#0F172A]">
                      {formatDateTimeId(driveStatus.lastBackupAt)}
                    </span>
                    {driveStatus.lastBackupName ? ` (${driveStatus.lastBackupName})` : ''}
                  </p>
                  {driveStatus.lastStatus && (
                    <p className="mt-0.5 text-[11px] text-[#64748B]">{driveStatus.lastStatus}</p>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  {!driveStatus.connected ? (
                    <button
                      type="button"
                      onClick={() => void handleConnectDrive()}
                      disabled={driveBusy || !driveStatus.clientConfigured || isDemoMode}
                      className={btnPrimary}
                    >
                      <Cloud className="h-4 w-4" aria-hidden="true" />
                      <span>{driveBusy ? 'Menghubungkan...' : 'Hubungkan Google Drive'}</span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleBackupDriveNow()}
                        disabled={driveBusy || driveStatus.backupInProgress || isDemoMode}
                        className={btnPrimary}
                      >
                        <CloudUpload className="h-4 w-4" aria-hidden="true" />
                        <span>
                          {driveBusy || driveStatus.backupInProgress
                            ? 'Mengunggah...'
                            : 'Backup Sekarang'}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void refreshDriveState(true)}
                        disabled={historyLoading || driveBusy}
                        className={btnSecondary}
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${historyLoading ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>Segarkan</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDisconnectDrive()}
                        disabled={driveBusy}
                        className={btnDanger}
                      >
                        <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Putuskan</span>
                      </button>
                    </>
                  )}
                </div>

                {driveStatus.connected && (
                  <div className="border-t border-[#E2E8F0] pt-3">
                    <p className="mb-2 text-xs font-semibold text-[#334155]">
                      Riwayat Cadangan (Maks. 5 Terbaru)
                    </p>
                    {historyLoading ? (
                      <p className="text-xs text-[#64748B]">Memuat riwayat Google Drive...</p>
                    ) : driveHistory.length === 0 ? (
                      <p className="text-xs text-[#64748B]">
                        Belum ada cadangan di folder SI Guru BK Backup.
                      </p>
                    ) : (
                      <ul className="space-y-1.5">
                        {driveHistory.map((item) => (
                          <li
                            key={item.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-xs font-medium text-[#0F172A]">
                                {item.name}
                              </p>
                              <p className="text-[11px] text-[#64748B]">
                                {formatDateTimeId(item.createdTime || item.modifiedTime)} •{' '}
                                {formatBytes(item.sizeBytes)}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handlePrepareDriveRestore(item)}
                              disabled={restoringDriveId !== null || localBusy}
                              className={`${btnSecondary} px-2.5 py-1 text-xs`}
                            >
                              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>
                                {restoringDriveId === item.id ? 'Mengunduh...' : 'Pulihkan'}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </Card>

      {/* Modal Verifikasi PIN Sebelum Menimpa DB Aktif (Mode Desktop .sigurubk) */}
      <Modal
        open={pendingArchive !== null}
        onClose={() => {
          if (!localBusy) {
            setPendingArchive(null);
            setRestorePin('');
            setRestorePinErr('');
          }
        }}
        title={`Verifikasi PIN Cadangan (${pendingArchive?.fileName ?? ''})`}
        maxWidthClass="max-w-md"
      >
        {pendingArchive && (
          <form onSubmit={handleConfirmArchiveRestore} className="space-y-4">
            <div className="rounded-lg border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2.5 text-xs text-[#065F46]">
              <p className="font-semibold">Keaslian Berkas Terverifikasi</p>
              <p className="mt-0.5">
                Sekolah: {pendingArchive.manifest.schoolName || 'SI Guru BK'} • Dibuat:{' '}
                {formatDateTimeId(pendingArchive.manifest.createdAt)} • Ukuran:{' '}
                {formatBytes(pendingArchive.manifest.dbSize)}
              </p>
            </div>
            <p className="text-xs leading-relaxed text-[#475569]">
              Masukkan PIN brankas yang aktif saat cadangan ini dibuat. Jika PIN benar, data saat ini akan diamankan sementara untuk pencegahan kegagalan lalu diganti dengan aman.
            </p>
            <div>
              <label htmlFor="archive-restore-pin" className={labelCls}>
                PIN Brankas Cadangan
              </label>
              <input
                id="archive-restore-pin"
                type="password"
                inputMode="numeric"
                required
                minLength={4}
                className={`${inputCls} tabular-nums`}
                value={restorePin}
                onChange={(e) => {
                  setRestorePin(e.target.value);
                  if (restorePinErr) setRestorePinErr('');
                }}
                placeholder="Masukkan PIN pembuka cadangan..."
              />
            </div>
            {restorePinErr && (
              <p role="alert" className="text-xs font-medium text-[#DC2626]">
                {restorePinErr}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={localBusy}
                onClick={() => setPendingArchive(null)}
                className={btnSecondary}
              >
                Batal
              </button>
              <button type="submit" disabled={localBusy} className={btnPrimary}>
                {localBusy ? 'Memverifikasi & Memulihkan...' : 'Verifikasi PIN & Pulihkan'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Modal Cadangan Fallback Mode Browser */}
      <Modal
        open={browserBackupMode !== null}
        onClose={() => setBrowserBackupMode(null)}
        title={
          browserBackupMode === 'export'
            ? 'Buat Kata Sandi Cadangan (.sigurubk)'
            : `Pulihkan Cadangan (${browserRestoreFile})`
        }
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleBrowserBackupSubmit} className="space-y-4">
          <p className="text-xs leading-relaxed text-[#475569]">
            {browserBackupMode === 'export'
              ? 'Berkas cadangan akan dikunci dengan kata sandi pengaman. Simpan kata sandi ini dengan baik.'
              : 'Memulihkan cadangan akan mengganti seluruh data mode peramban web saat ini.'}
          </p>
          <div>
            <label htmlFor="backup-pass" className={labelCls}>
              Kata Sandi Pengaman (min. 4 karakter)
            </label>
            <input
              id="backup-pass"
              type="password"
              required
              minLength={4}
              className={inputCls}
              value={browserPassword}
              onChange={(e) => setBrowserPassword(e.target.value)}
              placeholder="Masukkan kata sandi cadangan..."
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setBrowserBackupMode(null)}
              className={btnSecondary}
            >
              Batal
            </button>
            <button type="submit" disabled={localBusy} className={btnPrimary}>
              {localBusy
                ? 'Memproses...'
                : browserBackupMode === 'export'
                  ? 'Kunci & Simpan'
                  : 'Buka & Pulihkan'}
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
