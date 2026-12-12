import { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudOff,
  Copy,
  KeyRound,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  Unplug,
} from 'lucide-react';
import {
  Card,
  StatusBadge,
  btnDanger,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from './ui';
import { isTauriRuntime } from '../db/client';
import {
  DEFAULT_PRO_SYNC_API_URL,
  EMPTY_PRO_SYNC_STATUS,
  formatProSyncLicenseSummary,
  proSyncActivateLicense,
  proSyncCreatePairingTicket,
  proSyncDisconnect,
  proSyncGetStatus,
  proSyncListCloudDevices,
  proSyncRevokeCloudDevice,
} from '../db/queries';
import { runProSyncGuarded } from '../lib/proAutoSync';
import { formatInvokeError } from '../lib/db';
import type {
  BkCounselor,
  CloudPairedDevice,
  CloudPairingTicket,
  ProSyncResult,
  ProSyncStatus,
} from '../types/models';

function formatDateTimeShort(iso?: string | null): string {
  if (!iso || !iso.trim()) return 'Belum pernah';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  try {
    return new Intl.DateTimeFormat('id-ID', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(ms));
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

function formatCountdown(msRemaining: number): string {
  if (msRemaining <= 0) return '00:00 (Kedaluwarsa)';
  const totalSec = Math.floor(msRemaining / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function ProSyncSettingsPanel({
  schoolNpsn,
  bkCounselors = [],
  isDemoMode = false,
  onStatusChanged,
  onOpenSpjTab,
  notify,
}: {
  schoolNpsn?: string;
  bkCounselors?: BkCounselor[];
  isDemoMode?: boolean;
  onStatusChanged?: (status: ProSyncStatus) => void;
  onOpenSpjTab?: () => void;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const tauriMode = isTauriRuntime();
  const [status, setStatus] = useState<ProSyncStatus>(EMPTY_PRO_SYNC_STATUS);
  const [loadingStatus, setLoadingStatus] = useState(false);

  // Form aktivasi lisensi
  const [npsnInput, setNpsnInput] = useState((schoolNpsn ?? '').trim());
  const [licenseKey, setLicenseKey] = useState('');
  const [deviceName, setDeviceName] = useState('Laptop Koordinator BK');
  const [apiBaseUrl, setApiBaseUrl] = useState(DEFAULT_PRO_SYNC_API_URL);
  const [showAdvancedServer, setShowAdvancedServer] = useState(false);
  const [activating, setActivating] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  // Sinkronisasi
  const [syncing, setSyncing] = useState(false);
  const [lastRunResult, setLastRunResult] = useState<ProSyncResult | null>(null);

  // Pairing cloud & daftar perangkat
  const [pairRole, setPairRole] = useState<'counselor' | 'piket'>('piket');
  const [selectedCounselorId, setSelectedCounselorId] = useState('');
  const [creatingTicket, setCreatingTicket] = useState(false);
  const [ticketResult, setTicketResult] = useState<CloudPairingTicket | null>(null);
  const [qrSvgDataUrl, setQrSvgDataUrl] = useState('');
  const [copiedTicket, setCopiedTicket] = useState(false);
  const [countdownMs, setCountdownMs] = useState(0);

  const [cloudDevices, setCloudDevices] = useState<CloudPairedDevice[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  const activeCounselors = useMemo(
    () => bkCounselors.filter((c) => c.isActive),
    [bkCounselors],
  );

  useEffect(() => {
    if (!selectedCounselorId && activeCounselors.length > 0) {
      setSelectedCounselorId(activeCounselors[0].id);
    }
  }, [activeCounselors, selectedCounselorId]);

  useEffect(() => {
    if ((schoolNpsn ?? '').trim() && !npsnInput.trim()) {
      setNpsnInput((schoolNpsn ?? '').trim());
    }
  }, [schoolNpsn, npsnInput]);

  const applyStatus = useCallback(
    (next: ProSyncStatus) => {
      setStatus(next);
      if (next.apiBaseUrl) setApiBaseUrl(next.apiBaseUrl);
      if (next.npsn) setNpsnInput(next.npsn);
      if (next.deviceName) setDeviceName(next.deviceName);
      if (next.lastSyncSummary) setLastRunResult(next.lastSyncSummary);
      onStatusChanged?.(next);
    },
    [onStatusChanged],
  );

  const refreshDevices = useCallback(async () => {
    if (!tauriMode || isDemoMode) return;
    setLoadingDevices(true);
    try {
      const list = await proSyncListCloudDevices();
      setCloudDevices(list);
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal memuat daftar perangkat cloud.'));
    } finally {
      setLoadingDevices(false);
    }
  }, [tauriMode, isDemoMode, notify]);

  const loadStatus = useCallback(
    async (refreshRemote: boolean) => {
      if (!tauriMode || isDemoMode) return;
      setLoadingStatus(true);
      try {
        const next = await proSyncGetStatus(refreshRemote);
        applyStatus(next);
        if (next.connected && (next.licenseStatus === 'active' || next.licenseStatus === 'grace')) {
          void refreshDevices();
        }
        if (refreshRemote && next.remoteError) {
          notify('info', next.remoteError);
        }
      } catch (err) {
        notify('error', formatInvokeError(err, 'Gagal membaca status Pro Sync.'));
      } finally {
        setLoadingStatus(false);
      }
    },
    [tauriMode, isDemoMode, applyStatus, refreshDevices, notify],
  );

  useEffect(() => {
    void loadStatus(false);
  }, [loadStatus]);

  useEffect(() => {
    let cancelled = false;
    if (!ticketResult?.qrPayloadJson) {
      setQrSvgDataUrl('');
      return;
    }
    QRCode.toString(ticketResult.qrPayloadJson, {
      type: 'svg',
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#0F172A', light: '#FFFFFF' },
    })
      .then((svg) => {
        if (!cancelled) {
          setQrSvgDataUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
        }
      })
      .catch(() => {
        if (!cancelled) setQrSvgDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [ticketResult?.qrPayloadJson]);

  useEffect(() => {
    if (!ticketResult?.expiresAt) {
      setCountdownMs(0);
      return;
    }
    const update = () => {
      const target = Date.parse(ticketResult.expiresAt);
      setCountdownMs(Number.isFinite(target) ? Math.max(0, target - Date.now()) : 0);
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [ticketResult?.expiresAt]);

  const summaryDisplay = useMemo(() => formatProSyncLicenseSummary(status), [status]);
  const isCloudOperational =
    status.connected && (status.licenseStatus === 'active' || status.licenseStatus === 'grace');
  const controlsDisabled = isDemoMode || !tauriMode;

  async function handleActivate(e: React.FormEvent) {
    e.preventDefault();
    if (controlsDisabled) return;
    const cleanNpsn = npsnInput.replace(/\D/g, '').slice(0, 8);
    if (cleanNpsn.length !== 8) {
      notify('error', 'NPSN harus tepat 8 digit angka.');
      return;
    }
    if (!licenseKey.trim()) {
      notify('error', 'Masukkan Kode Lisensi Pro Sync terlebih dahulu.');
      return;
    }
    if (!deviceName.trim()) {
      notify('error', 'Nama perangkat wajib diisi.');
      return;
    }
    setActivating(true);
    try {
      const next = await proSyncActivateLicense({
        apiBaseUrl,
        npsn: cleanNpsn,
        licenseKey: licenseKey.trim(),
        deviceName: deviceName.trim(),
      });
      applyStatus(next);
      setLicenseKey('');
      notify('success', 'Lisensi Pro Sync berhasil diaktifkan untuk sekolah ini.');
      if (next.connected && (next.licenseStatus === 'active' || next.licenseStatus === 'grace')) {
        void refreshDevices();
      }
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal mengaktifkan lisensi Pro Sync.'));
    } finally {
      setActivating(false);
    }
  }

  async function handleDisconnect() {
    if (controlsDisabled) return;
    setDisconnecting(true);
    try {
      const next = await proSyncDisconnect();
      applyStatus(next);
      setCloudDevices([]);
      setTicketResult(null);
      setConfirmDisconnect(false);
      notify('info', 'Koneksi Pro Sync Cloud diputuskan. Seluruh data siswa dan BK lokal tetap aman.');
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal memutuskan koneksi Pro Sync.'));
    } finally {
      setDisconnecting(false);
    }
  }

  async function handleSyncNow() {
    if (controlsDisabled || !isCloudOperational) return;
    setSyncing(true);
    try {
      const outcome = await runProSyncGuarded({ joinIfRunning: true });
      if (outcome.skipped) return;
      const res = outcome.result;
      setLastRunResult(res);
      const refreshed = await proSyncGetStatus(false);
      applyStatus(refreshed);
      notify(
        'success',
        `Sinkronisasi selesai (${res.pushedStudents} siswa, ${res.pushedAttendance + res.pulledAttendanceApplied} absensi, ${res.pushedE2eeBkDeltas + res.pulledE2eeApplied} delta E2EE).`,
      );
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menjalankan sinkronisasi Pro Sync.'));
      void loadStatus(false);
    } finally {
      setSyncing(false);
    }
  }

  async function handleCreateTicket() {
    if (controlsDisabled || !isCloudOperational) return;
    if (pairRole === 'counselor' && !selectedCounselorId) {
      notify('error', 'Pilih Guru BK Anggota terlebih dahulu.');
      return;
    }
    setCreatingTicket(true);
    try {
      const ticket = await proSyncCreatePairingTicket({
        role: pairRole,
        counselorId: pairRole === 'counselor' ? selectedCounselorId : null,
      });
      setTicketResult(ticket);
      setCopiedTicket(false);
      notify('success', 'QR Pairing Cloud berlaku 10 menit berhasil dibuat.');
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal membuat tiket pairing cloud.'));
    } finally {
      setCreatingTicket(false);
    }
  }

  async function handleCopyTicket() {
    if (!ticketResult?.ticketCode) return;
    try {
      await navigator.clipboard.writeText(ticketResult.ticketCode);
      setCopiedTicket(true);
      window.setTimeout(() => setCopiedTicket(false), 2000);
    } catch {
      notify('info', `Kode tiket: ${ticketResult.ticketCode}`);
    }
  }

  async function handleRevokeDevice(deviceId: string) {
    if (controlsDisabled) return;
    setRevokingDeviceId(deviceId);
    try {
      await proSyncRevokeCloudDevice(deviceId);
      setConfirmRevokeId(null);
      notify('success', 'Akses perangkat cloud berhasil dicabut.');
      await refreshDevices();
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal mencabut akses perangkat.'));
    } finally {
      setRevokingDeviceId(null);
    }
  }

  return (
    <Card className="p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          {isCloudOperational ? (
            <Cloud className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
          ) : (
            <CloudOff className="h-5 w-5 text-[#475569]" aria-hidden="true" />
          )}
          <div>
            <h2 className="text-base font-semibold text-[#0F172A]">
              1.4 Pro Sync Cloud, Lisensi Hybrid &amp; Pairing Perangkat
            </h2>
            <p className="text-xs text-[#475569]">
              Sinkronisasi hybrid terenkripsi E2EE &amp; Portal Wali Murid Cloud (opsional — aplikasi desktop tetap gratis offline selamanya).
            </p>
          </div>
        </div>
        <StatusBadge tone={summaryDisplay.tone}>{summaryDisplay.badgeLabel}</StatusBadge>
      </div>

      {isDemoMode && (
        <div
          role="alert"
          className="mb-4 flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
          <div>
            <p className="font-semibold">Pro Sync Cloud dikunci selama Mode Demo aktif.</p>
            <p className="mt-0.5 text-amber-900">
              Aktivasi lisensi, sinkronisasi cloud, pembuatan QR pairing, dan pencabutan perangkat dinonaktifkan untuk melindungi akun sekolah asli. Keluar dari Mode Demo untuk mengakses Pro Sync.
            </p>
          </div>
        </div>
      )}

      {!tauriMode && (
        <div className="mb-4 rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3 text-xs text-[#475569]">
          Mode pratinjau browser aktif — perintah Pro Sync Cloud memerlukan aplikasi desktop SI Guru BK.
        </div>
      )}

      {/* Banner Status Paket & Masa Tenggang */}
      <div
        className={`mb-5 rounded-xl border p-4 text-xs ${
          summaryDisplay.tone === 'warning'
            ? 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]'
            : summaryDisplay.tone === 'success'
              ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
              : summaryDisplay.tone === 'danger'
                ? 'border-[#E2E8F0] bg-[#F8FAFC] text-[#334155]'
                : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#334155]'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-semibold">
              {summaryDisplay.tone === 'warning' ? (
                <AlertTriangle className="h-4 w-4 text-[#B45309]" aria-hidden="true" />
              ) : summaryDisplay.tone === 'success' ? (
                <ShieldCheck className="h-4 w-4 text-[#047857]" aria-hidden="true" />
              ) : (
                <CloudOff className="h-4 w-4 text-[#475569]" aria-hidden="true" />
              )}
              <span>{summaryDisplay.headline}</span>
            </div>
            <p className="leading-relaxed">{summaryDisplay.detail}</p>
          </div>
          {summaryDisplay.tone === 'warning' && onOpenSpjTab && (
            <button
              type="button"
              onClick={onOpenSpjTab}
              className={`${btnSecondary} px-3 py-1.5 text-xs`}
            >
              Buka SPJ BOS
            </button>
          )}
        </div>

        {(status.licenseStatus === 'active' || status.licenseStatus === 'grace') && status.connected && (
          <div className="mt-3 grid grid-cols-1 gap-2 border-t border-black/10 pt-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <span className="text-[11px] opacity-80">Sekolah</span>
              <p className="font-semibold text-[#0F172A]">{status.schoolName || '-'}</p>
            </div>
            <div>
              <span className="text-[11px] opacity-80">Kode Sekolah / NPSN</span>
              <p className="font-mono font-semibold text-[#0F172A]">
                {status.schoolCode || '-'} • {status.npsn || '-'}
              </p>
            </div>
            <div>
              <span className="text-[11px] opacity-80">Paket &amp; Masa Berlaku</span>
              <p className="font-semibold text-[#0F172A]">
                {status.plan || 'Pro'} • {status.expiresAt ? status.expiresAt.slice(0, 10) : '-'}
              </p>
            </div>
            <div>
              <span className="text-[11px] opacity-80">Kuota Perangkat</span>
              <p className="font-semibold tabular-nums text-[#0F172A]">
                {status.devices
                  ? `Desktop ${status.devices.desktopActive}/${status.devices.maxDesktopDevices} • HP ${status.devices.mobileActive}/${status.devices.maxMobileDevices}`
                  : 'Tekan Cek Ulang Status'}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Form Aktivasi / Perbarui Lisensi */}
      <form onSubmit={handleActivate} className="space-y-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-[#0F172A]">
              {status.connected ? 'Perbarui / Hubungkan Ulang Lisensi' : 'Aktivasi Lisensi 1 Menit'}
            </h3>
          </div>
          {status.hasE2eeKey && (
            <StatusBadge tone="teal">Kunci E2EE Sekolah Tersimpan (DPAPI)</StatusBadge>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div>
            <label htmlFor="pro-sync-npsn" className={labelCls}>
              NPSN Sekolah (8 Digit)
            </label>
            <input
              id="pro-sync-npsn"
              type="text"
              inputMode="numeric"
              maxLength={8}
              disabled={controlsDisabled || activating}
              value={npsnInput}
              onChange={(e) => setNpsnInput(e.target.value.replace(/\D/g, '').slice(0, 8))}
              placeholder="Contoh: 20101234"
              className={`${inputCls} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="pro-sync-license-key" className={labelCls}>
              Kode Lisensi Pro Sync
            </label>
            <input
              id="pro-sync-license-key"
              type="text"
              disabled={controlsDisabled || activating}
              value={licenseKey}
              onChange={(e) => setLicenseKey(e.target.value.toUpperCase())}
              placeholder="SBK-2026-XXXX-XXXX"
              className={`${inputCls} font-mono`}
            />
          </div>
          <div>
            <label htmlFor="pro-sync-device-name" className={labelCls}>
              Nama Perangkat Desktop
            </label>
            <input
              id="pro-sync-device-name"
              type="text"
              maxLength={120}
              disabled={controlsDisabled || activating}
              value={deviceName}
              onChange={(e) => setDeviceName(e.target.value)}
              placeholder="Laptop Koordinator BK"
              className={inputCls}
            />
          </div>
        </div>

        <div>
          <button
            type="button"
            onClick={() => setShowAdvancedServer((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#475569] hover:text-[#0F172A]"
          >
            {showAdvancedServer ? (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Pengaturan Server (Lanjutan / Dev)</span>
          </button>
          {showAdvancedServer && (
            <div className="mt-2 rounded-lg border border-[#E2E8F0] bg-white p-3">
              <label htmlFor="pro-sync-api-url" className={labelCls}>
                API Base URL
              </label>
              <input
                id="pro-sync-api-url"
                type="url"
                disabled={controlsDisabled || activating}
                value={apiBaseUrl}
                onChange={(e) => setApiBaseUrl(e.target.value)}
                placeholder="https://sigurubk-api.bimantara-isf.workers.dev"
                className={`${inputCls} font-mono text-xs`}
              />
              <p className="mt-1 text-[11px] text-[#64748B]">
                Standar produksi: <code>https://sigurubk-api.bimantara-isf.workers.dev</code>. Pengujian lokal mengizinkan <code>http://127.0.0.1:8787</code> atau <code>http://localhost:8787</code>.
              </p>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={controlsDisabled || activating}
            className={btnPrimary}
          >
            {activating ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{activating ? 'Mengaktifkan...' : 'Aktifkan Lisensi Pro Sync'}</span>
          </button>

          <button
            type="button"
            disabled={controlsDisabled || loadingStatus}
            onClick={() => void loadStatus(true)}
            className={btnSecondary}
          >
            <RefreshCw
              className={`h-4 w-4 ${loadingStatus ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Cek Ulang Status</span>
          </button>

          {status.connected && !confirmDisconnect && (
            <button
              type="button"
              disabled={controlsDisabled || disconnecting}
              onClick={() => setConfirmDisconnect(true)}
              className={btnSecondary}
            >
              <Unplug className="h-4 w-4" aria-hidden="true" />
              <span>Putuskan Koneksi Cloud</span>
            </button>
          )}
        </div>

        {confirmDisconnect && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs text-[#991B1B]">
            <span>
              Putuskan koneksi Pro Sync? Data siswa, jurnal, dan konseling lokal di brankas <strong>tidak akan dihapus</strong>.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={disconnecting}
                onClick={() => void handleDisconnect()}
                className={btnDanger}
              >
                {disconnecting ? 'Memutuskan...' : 'Ya, Putuskan'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDisconnect(false)}
                className={btnSecondary}
              >
                Batal
              </button>
            </div>
          </div>
        )}
      </form>

      {/* Panel Sinkronisasi Cloud & Pairing Perangkat */}
      {isCloudOperational && (
        <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* Sinkronisasi Cloud */}
          <div className="space-y-4 rounded-xl border border-[#E2E8F0] bg-white p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#0F172A]">Sinkronisasi Data Cloud</h3>
              <button
                type="button"
                disabled={controlsDisabled || syncing}
                onClick={() => void handleSyncNow()}
                className={btnPrimary}
              >
                {syncing ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{syncing ? 'Menyinkronkan...' : 'Sinkron Sekarang'}</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs">
              <div>
                <span className="text-[11px] text-[#64748B]">Push Terakhir</span>
                <p className="font-medium text-[#0F172A]">
                  {formatDateTimeShort(status.lastPushAt)}
                </p>
              </div>
              <div>
                <span className="text-[11px] text-[#64748B]">Pull Terakhir</span>
                <p className="font-medium text-[#0F172A]">
                  {formatDateTimeShort(status.lastPullAt)}
                </p>
              </div>
            </div>

            {lastRunResult ? (
              <div className="space-y-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs">
                <p className="font-semibold text-[#0F172A]">
                  Ringkasan Sinkron Terakhir ({formatDateTimeShort(lastRunResult.syncedAt)})
                </p>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[#334155] tabular-nums">
                  <span>Siswa dikirim: {lastRunResult.pushedStudents}</span>
                  <span>Absensi (kirim/tarik): {lastRunResult.pushedAttendance}/{lastRunResult.pulledAttendanceApplied}</span>
                  <span>Poin perilaku: {lastRunResult.pushedBehaviorPoints}/{lastRunResult.pulledBehaviorApplied}</span>
                  <span>Delta E2EE BK: {lastRunResult.pushedE2eeBkDeltas}/{lastRunResult.pulledE2eeApplied}</span>
                  <span className="col-span-2">
                    Kartu Portal Wali Murid diperbarui: {lastRunResult.pushedParentPortalViews}
                  </span>
                </div>
              </div>
            ) : (
              <p className="text-xs text-[#64748B]">
                Belum ada riwayat sinkronisasi pada sesi ini. Tekan <strong>Sinkron Sekarang</strong> untuk mengirim direktori siswa, absensi, poin, delta E2EE BK, dan portal wali murid.
              </p>
            )}
          </div>

          {/* Pairing Perangkat Cloud */}
          <div className="space-y-4 rounded-xl border border-[#E2E8F0] bg-white p-4">
            <div className="flex items-center gap-2">
              <QrCode className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-[#0F172A]">Pairing Perangkat Mobile Cloud</h3>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                disabled={controlsDisabled}
                onClick={() => setPairRole('piket')}
                className={`rounded-lg border p-2.5 text-left text-xs transition ${
                  pairRole === 'piket'
                    ? 'border-[#0F766E] bg-[#F0FDFA] text-[#0F172A]'
                    : 'border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F8FAFC]'
                }`}
              >
                <p className="font-semibold">Guru Piket / Fasilitator</p>
                <p className="mt-1 text-[11px] font-medium text-[#0F766E]">
                  Hanya Scan Absensi &amp; Poin — Tanpa Kunci E2EE &amp; Tanpa Akses Konseling
                </p>
              </button>

              <button
                type="button"
                disabled={controlsDisabled}
                onClick={() => setPairRole('counselor')}
                className={`rounded-lg border p-2.5 text-left text-xs transition ${
                  pairRole === 'counselor'
                    ? 'border-[#0F766E] bg-[#F0FDFA] text-[#0F172A]'
                    : 'border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F8FAFC]'
                }`}
              >
                <p className="font-semibold">Guru BK Anggota</p>
                <p className="mt-1 text-[11px] text-[#475569]">
                  Akses data siswa, absensi, poin, &amp; jurnal BK terenkripsi E2EE miliknya.
                </p>
              </button>
            </div>

            {pairRole === 'counselor' && (
              <div>
                <label htmlFor="pro-sync-pair-counselor" className={labelCls}>
                  Pilih Guru BK Anggota
                </label>
                <select
                  id="pro-sync-pair-counselor"
                  disabled={controlsDisabled}
                  value={selectedCounselorId}
                  onChange={(e) => setSelectedCounselorId(e.target.value)}
                  className={inputCls}
                >
                  {activeCounselors.length === 0 ? (
                    <option value="">Belum ada Guru BK aktif — tambah di Manajemen Tim</option>
                  ) : (
                    activeCounselors.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.role === 'koordinator' ? 'Koordinator' : 'Guru BK'})
                      </option>
                    ))
                  )}
                </select>
              </div>
            )}

            <button
              type="button"
              disabled={controlsDisabled || creatingTicket || (pairRole === 'counselor' && !selectedCounselorId)}
              onClick={() => void handleCreateTicket()}
              className={btnPrimary}
            >
              {creatingTicket ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <QrCode className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{creatingTicket ? 'Membuat QR...' : 'Buat QR Pairing Cloud'}</span>
            </button>

            {ticketResult && (
              <div className="flex flex-col items-center gap-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4 sm:flex-row sm:items-start">
                {qrSvgDataUrl && (
                  <img
                    src={qrSvgDataUrl}
                    alt="QR Pairing Cloud SI Guru BK"
                    className="h-36 w-36 shrink-0 rounded-lg border border-[#CBD5E1] bg-white p-1.5"
                  />
                )}
                <div className="min-w-0 flex-1 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone={countdownMs > 0 ? 'teal' : 'danger'}>
                      Berlaku {formatCountdown(countdownMs)}
                    </StatusBadge>
                    <StatusBadge tone="neutral">
                      {ticketResult.role === 'piket' ? 'Guru Piket (Tanpa E2EE)' : 'Guru BK Anggota'}
                    </StatusBadge>
                  </div>
                  <div>
                    <span className="text-[11px] text-[#64748B]">Kode Tiket</span>
                    <div className="mt-1 flex items-center gap-2">
                      <code className="rounded border border-[#CBD5E1] bg-white px-2.5 py-1 font-mono text-sm font-bold tracking-wider text-[#0F172A]">
                        {ticketResult.ticketCode}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopyTicket()}
                        className={`${btnSecondary} px-2.5 py-1 text-xs`}
                      >
                        {copiedTicket ? (
                          <Check className="h-3.5 w-3.5 text-[#047857]" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{copiedTicket ? 'Tersalin' : 'Salin'}</span>
                      </button>
                    </div>
                  </div>
                  <p className="text-[11px] text-[#475569]">
                    Pindai QR ini dari aplikasi mobile pendamping Guru BK / Piket. Tiket hanya dapat dipakai 1 kali dalam 10 menit.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Tabel Perangkat Cloud Terdaftar */}
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-4 lg:col-span-2">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Smartphone className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-[#0F172A]">
                  Perangkat Cloud Terdaftar ({cloudDevices.length})
                </h3>
              </div>
              <button
                type="button"
                disabled={controlsDisabled || loadingDevices}
                onClick={() => void refreshDevices()}
                className={`${btnSecondary} px-3 py-1.5 text-xs`}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loadingDevices ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Segarkan</span>
              </button>
            </div>

            {cloudDevices.length === 0 ? (
              <p className="rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-4 text-center text-xs text-[#64748B]">
                Belum ada perangkat terdaftar atau tekan <strong>Segarkan</strong> untuk memuat daftar perangkat cloud.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E2E8F0] text-[11px] font-semibold text-[#475569]">
                      <th className="py-2 pr-3">Nama Perangkat</th>
                      <th className="py-2 pr-3">Tipe &amp; Peran</th>
                      <th className="py-2 pr-3">Terakhir Aktif</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {cloudDevices.map((dev) => (
                      <tr key={dev.deviceId}>
                        <td className="py-2.5 pr-3 font-medium text-[#0F172A]">
                          {dev.deviceName}
                          <div className="font-mono text-[10px] text-[#64748B]">{dev.deviceId}</div>
                        </td>
                        <td className="py-2.5 pr-3 text-[#334155]">
                          {dev.deviceType === 'desktop' ? 'Desktop' : 'Mobile'} •{' '}
                          {dev.role === 'coordinator'
                            ? 'Koordinator'
                            : dev.role === 'counselor'
                              ? 'Guru BK'
                              : 'Guru Piket'}
                        </td>
                        <td className="py-2.5 pr-3 text-[#475569]">
                          {formatDateTimeShort(dev.lastSeenAt)}
                        </td>
                        <td className="py-2.5 pr-3">
                          <StatusBadge tone={dev.isRevoked ? 'danger' : 'success'}>
                            {dev.isRevoked ? 'Dicabut' : 'Aktif'}
                          </StatusBadge>
                        </td>
                        <td className="py-2.5 text-right">
                          {dev.isRevoked || dev.deviceId === status.deviceId ? (
                            <span className="text-[11px] text-[#94A3B8]">
                              {dev.deviceId === status.deviceId ? 'Perangkat ini' : '—'}
                            </span>
                          ) : confirmRevokeId === dev.deviceId ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={controlsDisabled || revokingDeviceId === dev.deviceId}
                                onClick={() => void handleRevokeDevice(dev.deviceId)}
                                className={`${btnDanger} px-2.5 py-1 text-[11px]`}
                              >
                                {revokingDeviceId === dev.deviceId ? 'Mencabut...' : 'Konfirmasi'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRevokeId(null)}
                                className={`${btnSecondary} px-2 py-1 text-[11px]`}
                              >
                                Batal
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={controlsDisabled}
                              onClick={() => setConfirmRevokeId(dev.deviceId)}
                              className={`${btnSecondary} px-2.5 py-1 text-[11px] text-[#B91C1C]`}
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                              <span>Cabut Akses</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
