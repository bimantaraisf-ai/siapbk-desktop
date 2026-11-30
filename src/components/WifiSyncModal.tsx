import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  Check,
  Copy,
  KeyRound,
  Laptop,
  Power,
  Radar,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wifi,
} from 'lucide-react';
import type { SqlExecutor } from '../db/client';
import { isTauriRuntime } from '../db/client';
import {
  clearWifiSyncLogs,
  connectWifiSyncByCode,
  discoverWifiSyncHosts,
  loadWifiSyncState,
  runWifiSyncExchange,
  SYNC_LOG_MAX_ENTRIES,
  type DiscoveredWifiHost,
  type SyncExchangeSummary,
  type WifiSyncLocalState,
} from '../lib/sync';
import type { LanSessionStatus } from './LanQrModal';
import { stopLanServer } from './LanQrModal';
import { Modal, StatusBadge, btnDanger, btnPrimary, btnSecondary, inputCls, labelCls } from './ui';

export function WifiSyncModal({
  open,
  onClose,
  db,
  schoolName,
  academicYear,
  lanStatus,
  onLanStatusChange,
  onReload,
  notify,
}: {
  open: boolean;
  onClose: () => void;
  db: SqlExecutor;
  schoolName: string;
  academicYear: string;
  lanStatus: LanSessionStatus;
  onLanStatusChange: (status: LanSessionStatus) => void;
  onReload: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [tab, setTab] = useState<'host' | 'peer' | 'logs'>('host');
  const [copiedCode, setCopiedCode] = useState(false);
  const [startingHost, setStartingHost] = useState(false);
  const [hostError, setHostError] = useState('');
  const manualStopRef = useRef(false);

  const [scanningHosts, setScanningHosts] = useState(false);
  const [discoveredHosts, setDiscoveredHosts] = useState<DiscoveredWifiHost[]>([]);
  const [selectedHost, setSelectedHost] = useState<DiscoveredWifiHost | null>(null);
  const [scanDoneOnce, setScanDoneOnce] = useState(false);
  const [pairingCodeInput, setPairingCodeInput] = useState('');
  const pairingInputRef = useRef<HTMLInputElement>(null);
  const [syncingPeer, setSyncingPeer] = useState(false);
  const [lastSummary, setLastSummary] = useState<SyncExchangeSummary | null>(null);
  const [syncState, setSyncState] = useState<WifiSyncLocalState>(() => loadWifiSyncState());

  const hostRunningSync = lanStatus.running && lanStatus.assessmentType === 'SYNC';
  const activePairingCode = lanStatus.pairingCode || '';
  const activeDeviceLabel = lanStatus.deviceName || 'Perangkat Ini';

  const startHostSession = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setStartingHost(true);
    setHostError('');
    try {
      const next = await invoke<LanSessionStatus>('lan_start_server', {
        input: {
          assessmentType: 'SYNC',
          academicYear,
          title: 'Sinkronisasi Wi-Fi Antar-Perangkat SI Guru BK',
          targetClass: '',
          schoolName,
        },
      });
      onLanStatusChange(next);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setHostError(msg);
      notify('error', 'Layanan berbagi Wi-Fi belum dapat dinyalakan saat ini.');
    } finally {
      setStartingHost(false);
    }
  }, [academicYear, notify, onLanStatusChange, schoolName]);

  useEffect(() => {
    if (!open) {
      manualStopRef.current = false;
      setHostError('');
      setSelectedHost(null);
      return;
    }
    setSyncState(loadWifiSyncState());
    if (!isTauriRuntime()) return;
    let active = true;
    const unlistenPromise = listen('lan-server-stopped', () => {
      if (!active) return;
      manualStopRef.current = true;
      setHostError('Mode berbagi dihentikan otomatis setelah 5 kali percobaan kode pasangan salah.');
    });
    return () => {
      active = false;
      void unlistenPromise.then((fn) => fn());
    };
  }, [open]);

  useEffect(() => {
    if (!open || tab !== 'host') return;
    if (!isTauriRuntime() || hostRunningSync || startingHost || manualStopRef.current) return;
    void startHostSession();
  }, [open, tab, hostRunningSync, startingHost, startHostSession]);

  async function handleStopHost() {
    manualStopRef.current = true;
    try {
      await stopLanServer();
      onLanStatusChange({
        ...lanStatus,
        running: false,
        serverPk: '',
        port: 0,
        pairingCode: '',
        submissionCount: 0,
      });
      notify('info', 'Mode berbagi Wi-Fi dihentikan.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    }
  }

  async function handleScanWifiHosts() {
    if (!isTauriRuntime()) {
      notify('error', 'Pemindaian perangkat Wi-Fi hanya tersedia di aplikasi desktop SI Guru BK.');
      return;
    }
    setScanningHosts(true);
    setScanDoneOnce(false);
    try {
      const list = await discoverWifiSyncHosts();
      setDiscoveredHosts(list);
      setSelectedHost((prev) => (prev ? list.find((h) => h.peerUrl === prev.peerUrl) ?? null : null));
      setScanDoneOnce(true);
      if (list.length === 0) {
        notify('info', 'Belum ada perangkat lain yang aktif berbagi di Wi-Fi yang sama.');
      } else {
        notify('success', `Ditemukan ${list.length} perangkat SI Guru BK di jaringan Wi-Fi.`);
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setScanningHosts(false);
    }
  }

  async function handleSyncWithDiscoveredHost(host: DiscoveredWifiHost) {
    setSelectedHost(host);
    const digits = pairingCodeInput.replace(/\D/g, '');
    if (digits.length !== 6) {
      pairingInputRef.current?.focus();
      notify(
        'info',
        `Perangkat ${host.deviceName} dipilih. Masukkan kode 6 digit dari layar perangkat tersebut di bawah ini.`,
      );
      return;
    }
    setSyncingPeer(true);
    try {
      const label = host.schoolName
        ? `${host.deviceName} (${host.schoolName})`
        : host.deviceName;
      const { summary, nextState } = await runWifiSyncExchange(
        db,
        host.peerUrl,
        digits,
        syncState,
        label,
      );
      setSyncState(nextState);
      setLastSummary(summary);
      setPairingCodeInput('');
      await onReload();
      notify(
        'success',
        `Sinkronisasi selesai: ${summary.pushedCount} data dikirim, +${summary.pulledInserted} baru & ${summary.pulledUpdated} diperbarui.`,
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingPeer(false);
    }
  }

  async function handleSyncByPairingCode(e: React.FormEvent) {
    e.preventDefault();
    const digits = pairingCodeInput.replace(/\D/g, '');
    if (digits.length !== 6) {
      notify('error', 'Masukkan tepat 6 angka kode pasangan dari perangkat utama.');
      return;
    }
    setSyncingPeer(true);
    try {
      const { summary, nextState } = await connectWifiSyncByCode(
        db,
        digits,
        syncState,
        selectedHost,
      );
      setSyncState(nextState);
      setLastSummary(summary);
      setPairingCodeInput('');
      await onReload();
      notify(
        'success',
        `Sinkronisasi selesai: ${summary.pushedCount} data dikirim, +${summary.pulledInserted} baru & ${summary.pulledUpdated} diperbarui.`,
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingPeer(false);
    }
  }

  function handleCopyPairingCode() {
    if (!activePairingCode) return;
    void navigator.clipboard.writeText(activePairingCode).then(() => {
      setCopiedCode(true);
      notify('success', 'Kode 6 digit berhasil disalin.');
      setTimeout(() => setCopiedCode(false), 1800);
    });
  }

  return (
    <Modal open={open} onClose={onClose} title="Sinkronisasi Antar-Perangkat via Wi-Fi" maxWidthClass="max-w-3xl">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50/70 px-3.5 py-2.5 text-xs text-[#0F172A]">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
            <span>
              Pastikan kedua laptop terhubung pada jaringan Wi-Fi yang sama. Data baru atau berubah bertukar otomatis tanpa menggandakan baris. (Dokumen RPL &amp; jadwal kalender belum termasuk sinkronisasi Wi-Fi.)
            </span>
          </div>
          <StatusBadge tone="teal">Riwayat: {syncState.logs.length}/{SYNC_LOG_MAX_ENTRIES}</StatusBadge>
        </div>

        <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2.5">
          <button
            type="button"
            onClick={() => setTab('host')}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
              tab === 'host' ? 'bg-[#0F766E] text-white' : 'bg-slate-100 text-[#475569] hover:bg-slate-200'
            }`}
          >
            Bagikan / Host Sinkronisasi
          </button>
          <button
            type="button"
            onClick={() => setTab('peer')}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
              tab === 'peer' ? 'bg-[#0F766E] text-white' : 'bg-slate-100 text-[#475569] hover:bg-slate-200'
            }`}
          >
            Gabung / Terima Sinkronisasi
          </button>
          <button
            type="button"
            onClick={() => setTab('logs')}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
              tab === 'logs' ? 'bg-[#0F766E] text-white' : 'bg-slate-100 text-[#475569] hover:bg-slate-200'
            }`}
          >
            Riwayat ({syncState.logs.length})
          </button>
        </div>

        {tab === 'host' && (
          <div className="space-y-4">
            {!isTauriRuntime() ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-[#475569]">
                Mode berbagi Wi-Fi hanya berjalan pada aplikasi desktop SI Guru BK terpasang.
              </div>
            ) : startingHost && !hostRunningSync ? (
              <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-5 text-sm text-[#334155]">
                <RefreshCw className="h-4 w-4 animate-spin text-[#0F766E]" aria-hidden="true" />
                <span>Menyiapkan sambungan Wi-Fi otomatis dan membuat kode 6 digit...</span>
              </div>
            ) : !hostRunningSync ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-[#475569]">
                <p>
                  {hostError
                    ? hostError
                    : 'Mode berbagi sedang dihentikan. Aktifkan kembali agar perangkat Guru BK rekan di Wi-Fi yang sama dapat terhubung dengan verifikasi kode 6 digit.'}
                </p>
                <div className="mt-3">
                  <button
                    type="button"
                    onClick={() => {
                      manualStopRef.current = false;
                      void startHostSession();
                    }}
                    className={btnPrimary}
                  >
                    <Wifi className="h-4 w-4" aria-hidden="true" />
                    <span>Aktifkan Mode Berbagi</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4 rounded-xl border border-slate-200 bg-[#F8FAFC] p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#CCFBF1] text-[#0F766E]">
                      <Laptop className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-[#0F172A]">{activeDeviceLabel}</p>
                      <p className="text-xs text-[#475569]">{schoolName}</p>
                    </div>
                  </div>
                  <StatusBadge tone="success">Aktif • Siap Terhubung</StatusBadge>
                </div>

                <div className="rounded-xl border border-[#0F766E]/25 bg-white p-4 text-center">
                  <p className="text-xs font-semibold text-[#475569]">
                    Kode Pasangan 6 Digit (Sesi Sementara)
                  </p>
                  <p
                    aria-label="Kode pasangan 6 digit"
                    className="mt-2 font-mono text-3xl font-extrabold tracking-[0.28em] text-[#0F766E] tabular-nums select-all"
                  >
                    {activePairingCode || '------'}
                  </p>
                  <p className="mt-2 text-xs text-[#64748B]">
                    Perangkat penerima wajib memasukkan kode 6 digit ini untuk memverifikasi enkripsi dan bertukar data (maks. 5 percobaan salah).
                  </p>
                  <div className="mt-3 flex flex-wrap justify-center gap-2">
                    <button type="button" onClick={handleCopyPairingCode} className={btnSecondary}>
                      {copiedCode ? (
                        <Check className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                      ) : (
                        <Copy className="h-4 w-4" aria-hidden="true" />
                      )}
                      <span>{copiedCode ? 'Kode Disalin' : 'Salin Kode 6 Digit'}</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#475569]">
                  <span>
                    Pertukaran diterima pada sesi ini: <strong>{lanStatus.submissionCount} sesi</strong>
                  </span>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => void onReload()} className={btnSecondary}>
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Muat Ulang Data</span>
                    </button>
                    <button type="button" onClick={() => void handleStopHost()} className={btnDanger}>
                      <Power className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Hentikan Berbagi</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'peer' && (
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-[#F8FAFC] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-[#0F172A]">
                    1. Pilih Perangkat Terdeteksi di Wi-Fi
                  </h3>
                  <p className="text-xs text-[#475569]">
                    Tekan pindai untuk menemukan perangkat utama SI Guru BK yang sedang berbagi.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={scanningHosts || syncingPeer}
                  onClick={() => void handleScanWifiHosts()}
                  className={btnPrimary}
                >
                  <Radar className={`h-4 w-4 ${scanningHosts ? 'animate-spin' : ''}`} aria-hidden="true" />
                  <span>{scanningHosts ? 'Memindai Wi-Fi...' : 'Pindai Perangkat di Wi-Fi'}</span>
                </button>
              </div>

              {discoveredHosts.length > 0 ? (
                <ul className="space-y-2">
                  {discoveredHosts.map((host) => {
                    const isSelected = selectedHost?.peerUrl === host.peerUrl;
                    return (
                      <li
                        key={host.peerUrl}
                        className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 ${
                          isSelected
                            ? 'border-[#0F766E] bg-teal-50/50'
                            : 'border-slate-200 bg-white'
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          <Laptop className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                          <div>
                            <p className="text-xs font-bold text-[#0F172A]">{host.deviceName}</p>
                            <p className="text-[11px] text-[#475569]">
                              {host.schoolName || 'SI Guru BK Aktif'}
                              {isSelected ? ' • Dipilih' : ''}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={syncingPeer}
                          onClick={() => void handleSyncWithDiscoveredHost(host)}
                          className={btnPrimary}
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${syncingPeer ? 'animate-spin' : ''}`} aria-hidden="true" />
                          <span>
                            {syncingPeer
                              ? 'Menyinkronkan...'
                              : pairingCodeInput.length === 6
                                ? 'Hubungkan & Sinkronkan'
                                : isSelected
                                  ? 'Masukkan Kode 6 Digit'
                                  : 'Pilih & Sinkronkan'}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : scanDoneOnce ? (
                <p className="rounded-lg border border-dashed border-slate-300 bg-white px-3 py-2.5 text-xs text-[#64748B]">
                  Belum ditemukan perangkat berbagi di Wi-Fi ini. Pastikan tab <strong>Bagikan / Host Sinkronisasi</strong> sudah terbuka di perangkat utama.
                </p>
              ) : null}
            </div>

            <form
              onSubmit={(e) => void handleSyncByPairingCode(e)}
              className="rounded-xl border border-slate-200 bg-[#F8FAFC] p-4 space-y-2.5"
            >
              <label htmlFor="wifi-sync-pairing-code" className={labelCls}>
                2. Masukkan Kode 6 Digit dari Perangkat Utama
                {selectedHost ? ` (${selectedHost.deviceName})` : ''}
              </label>
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="relative min-w-[180px] flex-1">
                  <KeyRound
                    className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#64748B]"
                    aria-hidden="true"
                  />
                  <input
                    ref={pairingInputRef}
                    id="wifi-sync-pairing-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={pairingCodeInput}
                    onChange={(e) => setPairingCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Contoh: 482913"
                    className={`${inputCls} pl-9 font-mono text-base tracking-[0.2em] tabular-nums`}
                  />
                </div>
                <button
                  type="submit"
                  disabled={syncingPeer || pairingCodeInput.length !== 6}
                  className={btnPrimary}
                >
                  <RefreshCw className={`h-4 w-4 ${syncingPeer ? 'animate-spin' : ''}`} aria-hidden="true" />
                  <span>{syncingPeer ? 'Menyinkronkan...' : 'Hubungkan dengan Kode'}</span>
                </button>
              </div>
              <p className="text-[11px] text-[#64748B]">
                Sinkronisasi terakhir: <strong>{syncState.lastSyncAt || 'Belum pernah'}</strong>
              </p>
            </form>

            {lastSummary && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                Sinkronisasi selesai ({lastSummary.syncedAt}): <strong>{lastSummary.pushedCount}</strong> data dikirim,{' '}
                <strong>+{lastSummary.pulledInserted}</strong> data baru, <strong>{lastSummary.pulledUpdated}</strong> diperbarui,{' '}
                <strong>{lastSummary.pulledSkipped}</strong> sama dilewati. Item baru ditandai lencana <strong>Baru</strong> selama 1 jam.
              </div>
            )}
          </div>
        )}

        {tab === 'logs' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-[#475569]">
                Riwayat menyimpan maksimal <strong>{SYNC_LOG_MAX_ENTRIES} catatan terbaru</strong> secara lokal.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSyncState(clearWifiSyncLogs(syncState, false));
                    notify('info', 'Riwayat sinkronisasi lokal dibersihkan.');
                  }}
                  className={btnSecondary}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Bersihkan Riwayat</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSyncState(clearWifiSyncLogs(syncState, true));
                    notify('info', 'Penanda sinkronisasi diatur ulang untuk sinkron penuh berikutnya.');
                  }}
                  className={btnSecondary}
                >
                  <span>Sinkron Penuh Ulang</span>
                </button>
              </div>
            </div>

            {syncState.logs.length === 0 ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-[#64748B]">
                Belum ada riwayat sinkronisasi Wi-Fi.
              </div>
            ) : (
              <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[#475569]">
                    <tr>
                      <th className="px-3 py-2">Waktu</th>
                      <th className="px-3 py-2">Perangkat Rekan</th>
                      <th className="px-3 py-2">Ringkasan</th>
                      <th className="px-3 py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {syncState.logs.map((l) => (
                      <tr key={l.id}>
                        <td className="px-3 py-2 font-mono text-[11px]">{l.timestamp}</td>
                        <td className="px-3 py-2">{l.peerLabel}</td>
                        <td className="px-3 py-2">
                          +{l.pulledInserted} baru, {l.pulledUpdated} ubah, {l.skipped} sama (kirim {l.pushed})
                        </td>
                        <td className="px-3 py-2">
                          <StatusBadge tone={l.status === 'Sukses' ? 'success' : 'danger'}>{l.status}</StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
