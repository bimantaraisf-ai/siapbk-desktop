import { useEffect, useRef, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FolderLock,
  Heart,
  Info,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  SunMoon,
} from 'lucide-react';
import {
  Card,
  SectionHeader,
  StatusBadge,
  btnPrimary,
  btnSecondary,
} from '../components/ui';
import { isTauriRuntime, type DbStatus, type SqlExecutor } from '../db/client';
import { formatInvokeError } from '../lib/db';
import { updateHideDonationPref } from '../db/queries';
import { exportLocalBackup } from '../lib/backup';
import { openExternalUrl } from '../lib/files';
import {
  calcDownloadProgressPercent,
  formatReleaseSummary,
  formatUpdaterErrorMessage,
  type AvailableAppUpdate,
} from '../lib/updater';
import type { AppTheme } from '../lib/theme';
import type { NavKey, SchoolSettings } from '../types/models';

const SAWERIA_URL = 'https://saweria.co/bimantaraisf';

export function AboutPage({
  db,
  dbStatus,
  settings,
  theme,
  onChangeTheme,
  onSettingsChanged,
  onNavigate,
  notify,
  focusDonation = false,
  appAvailableUpdate = null,
  onAppUpdateDetected,
  onOpenAppUpdateDialog,
}: {
  db: SqlExecutor;
  dbStatus: DbStatus | null;
  settings: SchoolSettings;
  theme: AppTheme;
  onChangeTheme: (next: AppTheme) => void;
  onSettingsChanged: () => Promise<void>;
  onNavigate: (tab: NavKey) => void;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
  focusDonation?: boolean;
  appAvailableUpdate?: AvailableAppUpdate | null;
  onAppUpdateDetected?: (update: AvailableAppUpdate) => void;
  onOpenAppUpdateDialog?: () => void;
}) {
  const tauriMode = isTauriRuntime();
  const appVersion = dbStatus?.appVersion || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.2.1');
  const schemaVersion = dbStatus?.schemaVersion || 7;
  const dbDir = dbStatus?.dbDir || 'Folder Data Aplikasi Pengguna';
  const hideSidebarDonation = (settings.hide_sidebar_donation ?? 0) === 1;

  const [backingUp, setBackingUp] = useState(false);
  const [copiedNote, setCopiedNote] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [togglingHide, setTogglingHide] = useState(false);

  const pendingUpdateRef = useRef<Update | null>(null);
  const donationSectionRef = useRef<HTMLDivElement | null>(null);
  const [updateStage, setUpdateStage] = useState<
    'idle' | 'checking' | 'up_to_date' | 'available' | 'downloading' | 'relaunching' | 'notice'
  >('idle');
  const [availableUpdateInfo, setAvailableUpdateInfo] = useState<{
    version: string;
    date?: string;
    body: string;
  } | null>(null);
  const [updateNotice, setUpdateNotice] = useState('');
  const [downloadPercent, setDownloadPercent] = useState<number | null>(null);
  const [downloadPhaseText, setDownloadPhaseText] = useState('');

  async function releasePendingUpdate() {
    const prev = pendingUpdateRef.current;
    pendingUpdateRef.current = null;
    if (prev) {
      await prev.close().catch(() => {});
    }
  }

  useEffect(() => {
    if (focusDonation && donationSectionRef.current) {
      donationSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [focusDonation]);

  useEffect(() => {
    if (appAvailableUpdate && updateStage === 'idle') {
      pendingUpdateRef.current = appAvailableUpdate.update;
      setAvailableUpdateInfo({
        version: appAvailableUpdate.version,
        date: appAvailableUpdate.date,
        body: appAvailableUpdate.body,
      });
      setUpdateStage('available');
    }
  }, [appAvailableUpdate, updateStage]);

  useEffect(() => {
    return () => {
      if (pendingUpdateRef.current && pendingUpdateRef.current !== appAvailableUpdate?.update) {
        void releasePendingUpdate();
      } else {
        pendingUpdateRef.current = null;
      }
    };
  }, [appAvailableUpdate]);

  async function handleCheckForUpdate() {
    if (!tauriMode) {
      setUpdateStage('notice');
      setUpdateNotice(
        'Pemeriksaan pembaruan otomatis tersedia saat menggunakan aplikasi desktop SI Guru BK.',
      );
      notify('info', 'Pembaruan otomatis hanya tersedia pada aplikasi desktop terpasang.');
      return;
    }

    setUpdateStage('checking');
    setUpdateNotice('');
    setAvailableUpdateInfo(null);
    setDownloadPercent(null);
    setDownloadPhaseText('');
    await releasePendingUpdate();

    try {
      const update = await check();
      if (!update) {
        setUpdateStage('up_to_date');
        notify('success', `Aplikasi sudah menggunakan versi terbaru (v${appVersion}).`);
        return;
      }
      pendingUpdateRef.current = update;
      const detectedInfo = {
        version: update.version,
        date: update.date,
        body: formatReleaseSummary(update.body),
      };
      setAvailableUpdateInfo(detectedInfo);
      setUpdateStage('available');
      onAppUpdateDetected?.({ ...detectedInfo, update });
      notify('info', `Versi baru v${update.version} tersedia untuk dipasang.`);
    } catch (err) {
      const friendly = formatUpdaterErrorMessage(err);
      setUpdateStage('notice');
      setUpdateNotice(friendly);
      notify('info', friendly);
    }
  }

  async function handleDownloadAndInstallUpdate() {
    const update = pendingUpdateRef.current;
    if (!update) return;

    setUpdateStage('downloading');
    setUpdateNotice('');
    setDownloadPercent(0);
    setDownloadPhaseText('Menghubungkan dan mengunduh berkas pembaruan...');

    let totalBytes: number | null = null;
    let downloadedBytes = 0;

    try {
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          totalBytes = event.data.contentLength ?? null;
          downloadedBytes = 0;
          setDownloadPercent(totalBytes ? 0 : null);
          setDownloadPhaseText('Mengunduh pembaruan aplikasi...');
        } else if (event.event === 'Progress') {
          downloadedBytes += event.data.chunkLength;
          setDownloadPercent(calcDownloadProgressPercent(downloadedBytes, totalBytes));
        } else if (event.event === 'Finished') {
          setDownloadPercent(100);
          setDownloadPhaseText('Memasang pembaruan aplikasi...');
        }
      });

      pendingUpdateRef.current = null;
      setUpdateStage('relaunching');
      setDownloadPhaseText('Pembaruan selesai dipasang. Memulai ulang aplikasi...');
      notify('success', 'Pembaruan berhasil dipasang. Aplikasi sedang dimulai ulang.');
      await relaunch();
    } catch (err) {
      const friendly = formatUpdaterErrorMessage(err);
      setUpdateStage('available');
      setUpdateNotice(friendly);
      setDownloadPhaseText('');
      notify('error', friendly);
    }
  }

  function formatPublishDate(rawDate?: string): string | null {
    if (!rawDate) return null;
    const parsed = new Date(rawDate);
    if (Number.isNaN(parsed.getTime())) return null;
    return parsed.toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  }

  async function handleQuickBackupBeforeUpdate() {
    if (!tauriMode) {
      onNavigate('pengaturan');
      notify('info', 'Pada mode peramban web, silakan ekspor berkas cadangan aman melalui menu Pengaturan.');
      return;
    }
    const dateTag = new Date().toISOString().slice(0, 10);
    const targetPath = await save({
      defaultPath: `sigurubk-backup-praupdate-${dateTag}.sigurubk`,
      filters: [{ name: 'Cadangan Terenkripsi SI Guru BK', extensions: ['sigurubk'] }],
    });
    if (!targetPath) return;
    setBackingUp(true);
    try {
      await exportLocalBackup(targetPath);
      notify('success', 'Cadangan pra-update (.sigurubk) berhasil dibuat. Aplikasi siap diperbarui dengan aman.');
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal membuat cadangan pra-update.'));
    } finally {
      setBackingUp(false);
    }
  }

  async function handleToggleHideDonation(hidden: boolean) {
    setTogglingHide(true);
    try {
      await updateHideDonationPref(db, hidden);
      await onSettingsChanged();
      notify(
        'info',
        hidden
          ? 'Tombol Donasi di sisi kiri disembunyikan. Bagian Donasi tetap tersedia di halaman Tentang Aplikasi.'
          : 'Tombol Donasi di sisi kiri ditampilkan kembali.',
      );
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menyimpan preferensi tampilan.'));
    } finally {
      setTogglingHide(false);
    }
  }

  function handleCopySupportNote() {
    const text = `Dukungan Pengembangan SI Guru BK v${appVersion} — ${settings.school_name}`;
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedNote(true);
      notify('success', 'Informasi referensi dukungan berhasil disalin.');
      setTimeout(() => setCopiedNote(false), 1800);
    });
  }

  function handleCopySaweriaLink() {
    void navigator.clipboard.writeText(SAWERIA_URL).then(() => {
      setCopiedLink(true);
      notify('success', 'Tautan Saweria berhasil disalin.');
      setTimeout(() => setCopiedLink(false), 1800);
    });
  }

  async function handleOpenSaweria() {
    try {
      await openExternalUrl(SAWERIA_URL);
    } catch {
      notify('error', 'Tidak dapat membuka halaman Saweria secara otomatis. Silakan salin tautan lalu buka di peramban.');
    }
  }

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Tentang Aplikasi, Pembaruan Aman & Donasi"
        subtitle="Informasi versi resmi SI Guru BK, pemisahan penyimpanan data saat update, serta informasi pengembang dan dukungan sukarela."
        actions={
          <button
            type="button"
            onClick={() => onChangeTheme(theme === 'dark' ? 'light' : 'dark')}
            className={btnSecondary}
          >
            <SunMoon className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
            <span>Tema: {theme === 'dark' ? 'Gelap' : 'Terang'}</span>
          </button>
        }
      />

      {/* Pembaruan Aplikasi Otomatis */}
      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#CCFBF1] text-[#0F766E] dark:bg-[#0F766E]/20 dark:text-[#5EEAD4]">
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-base font-bold text-[#0F172A]">Pembaruan Aplikasi</h2>
              <p className="text-xs text-[#475569]">
                Periksa dan pasang pembaruan resmi SI Guru BK langsung dari aplikasi tanpa menghapus data siswa.
              </p>
            </div>
          </div>

          {updateStage === 'checking' && <StatusBadge tone="teal">Memeriksa Pembaruan...</StatusBadge>}
          {updateStage === 'up_to_date' && <StatusBadge tone="success">Sudah Terbaru</StatusBadge>}
          {updateStage === 'available' && availableUpdateInfo && (
            <button
              type="button"
              onClick={() => onOpenAppUpdateDialog?.()}
              className="rounded-full transition hover:opacity-85 focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none"
            >
              <StatusBadge tone="teal">Tersedia v{availableUpdateInfo.version}</StatusBadge>
            </button>
          )}
          {updateStage === 'downloading' && <StatusBadge tone="teal">Mengunduh Pembaruan...</StatusBadge>}
          {updateStage === 'relaunching' && <StatusBadge tone="success">Memulai Ulang...</StatusBadge>}
          {(updateStage === 'idle' || updateStage === 'notice') && (
            <StatusBadge tone="neutral">Versi Terpasang v{appVersion}</StatusBadge>
          )}
        </div>

        <div className="mt-4 space-y-3">
          {updateStage === 'idle' && (
            <p className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3 text-xs leading-relaxed text-[#475569]">
              Saat tersedia internet, Anda dapat memeriksa pembaruan resmi melalui tombol di bawah. Seluruh data siswa, hasil asesmen, dan catatan layanan tetap tersimpan aman.
            </p>
          )}

          {updateStage === 'up_to_date' && (
            <div className="flex items-start gap-2.5 rounded-xl border border-[#059669]/25 bg-[#ECFDF5] px-4 py-3 text-xs text-[#065F46] dark:bg-[#059669]/15 dark:text-[#6EE7B7]">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-semibold">Aplikasi sudah menggunakan versi terbaru (v{appVersion}).</p>
                <p className="mt-0.5 opacity-90">Tidak ada pembaruan tambahan yang perlu dipasang saat ini.</p>
              </div>
            </div>
          )}

          {updateNotice && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3 text-xs text-[#334155]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706]" aria-hidden="true" />
              <div className="leading-relaxed">
                <p className="font-medium text-[#0F172A]">{updateNotice}</p>
              </div>
            </div>
          )}

          {(updateStage === 'available' || updateStage === 'downloading' || updateStage === 'relaunching') &&
            availableUpdateInfo && (
              <div className="rounded-xl border border-[#0F766E]/25 bg-[#F8FAFC] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-bold text-[#0F172A]">
                      Versi Baru Tersedia: v{availableUpdateInfo.version}
                    </p>
                    {formatPublishDate(availableUpdateInfo.date) && (
                      <p className="text-[11px] text-[#64748B]">
                        Dirilis pada {formatPublishDate(availableUpdateInfo.date)}
                      </p>
                    )}
                  </div>
                  <span className="rounded-full bg-[#CCFBF1] px-2.5 py-0.5 text-[11px] font-semibold text-[#0F766E] dark:bg-[#0F766E]/25 dark:text-[#5EEAD4]">
                    Versi saat ini: v{appVersion}
                  </span>
                </div>

                <div className="mt-3 rounded-lg border border-[#E2E8F0] bg-white p-3">
                  <p className="text-[11px] font-semibold tracking-wide text-[#475569] uppercase">
                    Ringkasan Pembaruan
                  </p>
                  <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-[#334155]">
                    {availableUpdateInfo.body}
                  </p>
                </div>

                {(updateStage === 'downloading' || updateStage === 'relaunching') && (
                  <div className="mt-3 space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-medium text-[#0F172A]">
                      <span>{downloadPhaseText || 'Memproses pembaruan...'}</span>
                      <span className="tabular-nums text-[#0F766E]">
                        {downloadPercent !== null ? `${downloadPercent}%` : 'Mengunduh...'}
                      </span>
                    </div>
                    <div
                      className="h-2.5 w-full overflow-hidden rounded-full bg-[#E2E8F0] dark:bg-slate-700"
                      role="progressbar"
                      aria-label="Progres unduhan pembaruan aplikasi"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={downloadPercent ?? undefined}
                    >
                      <div
                        className={`h-full rounded-full bg-[#0F766E] transition-all duration-200 ${
                          downloadPercent === null ? 'w-full animate-pulse opacity-80' : ''
                        }`}
                        style={downloadPercent !== null ? { width: `${downloadPercent}%` } : undefined}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            {(updateStage === 'available' || updateStage === 'downloading' || updateStage === 'relaunching') &&
              availableUpdateInfo && (
                <button
                  type="button"
                  disabled={updateStage === 'downloading' || updateStage === 'relaunching'}
                  onClick={() => void handleDownloadAndInstallUpdate()}
                  className={btnPrimary}
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {updateStage === 'downloading'
                      ? 'Mengunduh & Memasang...'
                      : updateStage === 'relaunching'
                        ? 'Memulai Ulang Aplikasi...'
                        : 'Unduh & Pasang Pembaruan'}
                  </span>
                </button>
              )}

            <button
              type="button"
              disabled={
                updateStage === 'checking' ||
                updateStage === 'downloading' ||
                updateStage === 'relaunching'
              }
              onClick={() => void handleCheckForUpdate()}
              className={
                updateStage === 'available' || updateStage === 'downloading' || updateStage === 'relaunching'
                  ? btnSecondary
                  : btnPrimary
              }
            >
              <RefreshCw
                className={`h-4 w-4 ${updateStage === 'checking' ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{updateStage === 'checking' ? 'Memeriksa Pembaruan...' : 'Periksa Pembaruan'}</span>
            </button>
          </div>
        </div>
      </Card>

      {/* Info Aplikasi & Pengembang */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#0F766E] text-white">
                <Info className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-base font-bold text-[#0F172A]">SI Guru BK</h2>
                <p className="text-xs text-[#475569]">Sistem Informasi Guru Bimbingan & Konseling</p>
              </div>
            </div>
            <StatusBadge tone="teal">Versi Resmi v{appVersion}</StatusBadge>
          </div>

          <dl className="mt-4 space-y-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs">
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-[#64748B]">Nomor Versi Aplikasi:</dt>
              <dd className="font-semibold text-[#0F172A] tabular-nums">v{appVersion}</dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-[#64748B]">Versi Struktur Data:</dt>
              <dd className="font-semibold text-[#0F172A] tabular-nums">Struktur v{schemaVersion} (Terkunci Aman)</dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-[#64748B]">Pengembang:</dt>
              <dd className="font-semibold text-[#0F172A]">bimantaraisf</dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-[#64748B]">Sistem Keamanan:</dt>
              <dd className="font-semibold text-[#0F766E]">Bekerja Tanpa Internet • Kunci Keamanan Ganda</dd>
            </div>
            <div className="pt-1">
              <dt className="text-[#64748B]">Lokasi Data Pengguna (Terpisah dari Installer):</dt>
              <dd className="mt-1 break-all rounded border border-[#E2E8F0] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#0F172A]">
                {dbDir}
              </dd>
            </div>
          </dl>
        </Card>

        {/* Panduan Update Aman Tanpa Menghapus Data */}
        <Card className="p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <FolderLock className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
              <h2 className="text-base font-bold text-[#0F172A]">Update Aplikasi Tanpa Hapus Data</h2>
            </div>
            <StatusBadge tone="success">Data Aman</StatusBadge>
          </div>

          <p className="mt-2.5 text-xs leading-relaxed text-[#475569]">
            Berkas data terlindungi (<code className="font-mono">sigurubk.db</code> &{' '}
            <code className="font-mono">sigurubk.salt</code>) disimpan di folder data pengguna terpisah dari folder instalasi program. Memasang versi baru tidak menghapus data siswa, asesmen, konseling, kotak masalah, atau pengaturan.
          </p>

          <ol className="mt-3 space-y-1.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs text-[#334155]">
            <li>1. Klik <strong>Cadangkan Sebelum Pembaruan</strong> di bawah untuk menyimpan salinan aman <code className="font-mono">.sigurubk</code>.</li>
            <li>2. Tutup jendela aplikasi SI Guru BK sepenuhnya sebelum menjalankan pemasang versi terbaru.</li>
            <li>3. Jalankan pemasang pembaruan seperti biasa — folder data pengguna tetap utuh.</li>
            <li>4. Buka aplikasi baru dan masukkan PIN 6 digit; penyesuaian struktur tabel terbaru berjalan otomatis dan aman.</li>
          </ol>

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={backingUp}
              onClick={() => void handleQuickBackupBeforeUpdate()}
              className={btnPrimary}
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>{backingUp ? 'Membuat Cadangan...' : 'Cadangkan Sebelum Pembaruan'}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('pengaturan')}
              className={btnSecondary}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Buka Cadangan & Google Drive</span>
            </button>
          </div>
        </Card>
      </div>

      {/* Bagian Donasi Developer */}
      <div ref={donationSectionRef}>
        <Card
          className={`p-5 ${focusDonation ? 'ring-2 ring-[#0F766E]/40' : ''}`}
        >
          <div className="flex flex-col gap-5 md:flex-row md:items-start md:justify-between">
            <div className="min-w-0 flex-1 space-y-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#FEF2F2] text-[#DC2626]">
                  <Heart className="h-4 w-4" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-[#0F172A]">Donasi Developer & Dukungan Sukarela</h2>
                  <p className="text-xs text-[#475569]">
                    Gratis digunakan oleh seluruh Guru BK tanpa iklan, tanpa langganan wajib, dan seluruh fitur tetap terbuka penuh.
                  </p>
                </div>
              </div>

              <p className="text-xs leading-relaxed text-[#334155]">
                <strong>SI Guru BK</strong> dikembangkan untuk membantu administrasi layanan BK, asesmen AKPD/Sosiometri, dan pelaporan siswa di sekolah secara aman tanpa bergantung pada internet. Dukungan Anda bersifat <strong>sepenuhnya sukarela</strong> melalui Saweria dan digunakan untuk biaya pengembangan serta pemeliharaan pembaruan aplikasi ke depannya — tidak ada fitur yang dikunci atau dibatasi apabila Anda memilih untuk tidak berdonasi.
              </p>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button type="button" onClick={handleCopySupportNote} className={btnSecondary}>
                  {copiedNote ? (
                    <Check className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                  ) : (
                    <Copy className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>{copiedNote ? 'Info Disalin' : 'Salin Info Versi & Dukungan'}</span>
                </button>
              </div>
            </div>

            <div className="flex shrink-0 flex-col items-center rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4 md:w-72">
              <div className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] dark:!bg-[#FFFFFF] p-3 shadow-xs">
                <img
                  src="/qr-saweria.jpg"
                  alt="Kode QR Saweria untuk dukungan sukarela pengembangan SI Guru BK"
                  className="h-44 w-44 rounded-lg object-contain"
                />
              </div>
              <p className="mt-2.5 text-center text-[11px] font-semibold text-[#0F172A]">
                QR Saweria (Dukungan Sukarela)
              </p>
              <p className="mt-0.5 text-center text-[11px] leading-snug text-[#64748B]">
                Pindai dengan aplikasi pembayaran atau kamera ponsel Anda.
              </p>

              <div className="mt-2.5 w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-center">
                <span className="select-all break-all text-[11px] font-medium text-[#0F766E]">
                  {SAWERIA_URL}
                </span>
              </div>

              <div className="mt-2.5 flex w-full flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={handleCopySaweriaLink}
                  className={`${btnSecondary} flex-1 justify-center px-2.5 py-1.5 text-xs`}
                >
                  {copiedLink ? (
                    <Check className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{copiedLink ? 'Tautan disalin' : 'Salin Tautan'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenSaweria()}
                  className={`${btnPrimary} flex-1 justify-center px-2.5 py-1.5 text-xs`}
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Buka di Peramban</span>
                </button>
              </div>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
            <div className="flex items-center gap-2.5 text-xs text-[#334155]">
              <ShieldCheck className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              <span>
                Preferensi tombol cepat <strong>Donasi</strong> di sidebar kiri (halaman Tentang Aplikasi ini tetap selalu memiliki bagian Donasi):
              </span>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#0F172A]">
              <input
                type="checkbox"
                disabled={togglingHide}
                checked={hideSidebarDonation}
                onChange={(e) => void handleToggleHideDonation(e.target.checked)}
                className="h-4 w-4 accent-[#0F766E]"
              />
              <span>Sembunyikan tombol Donasi di sisi kiri</span>
            </label>
          </div>

          <div className="mt-3 flex justify-end">
            <button
              type="button"
              onClick={() => onNavigate('pengaturan')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#0F766E] hover:underline"
            >
              <span>Kelola keamanan, tema, dan cadangan selengkapnya di Pengaturan</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </Card>
      </div>
    </div>
  );
}
