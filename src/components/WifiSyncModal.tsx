import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { invoke } from '@tauri-apps/api/core';
import { Check, Copy, Power, RefreshCw, ShieldCheck, Trash2, Wifi } from 'lucide-react';
import type { SqlExecutor } from '../db/client';
import { isTauriRuntime } from '../db/client';
import {
  clearWifiSyncLogs,
  loadWifiSyncState,
  runWifiSyncExchange,
  SYNC_LOG_MAX_ENTRIES,
  type SyncExchangeSummary,
  type WifiSyncLocalState,
} from '../lib/sync';
import type { LanSessionStatus } from './LanQrModal';
import { listLanIps, stopLanServer } from './LanQrModal';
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
  const [selectedIp, setSelectedIp] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [startingHost, setStartingHost] = useState(false);
  const [peerUrl, setPeerUrl] = useState('');
  const [syncingPeer, setSyncingPeer] = useState(false);
  const [lastSummary, setLastSummary] = useState<SyncExchangeSummary | null>(null);
  const [syncState, setSyncState] = useState<WifiSyncLocalState>(() => loadWifiSyncState());

  const hostRunningSync = lanStatus.running && lanStatus.assessmentType === 'SYNC';
  const ipOptions = lanStatus.ips;

  useEffect(() => {
    if (!open) return;
    setSyncState(loadWifiSyncState());
    if (isTauriRuntime()) {
      void listLanIps().then((ips) => {
        if (!selectedIp && ips.length > 0) {
          const rec = ips.find((x) => x.recommended) ?? ips[0];
          setSelectedIp(rec.ip);
        }
      });
    }
  }, [open, selectedIp]);

  const activeIp = useMemo(() => {
    if (selectedIp && ipOptions.some((o) => o.ip === selectedIp)) return selectedIp;
    const rec = ipOptions.find((o) => o.recommended) ?? ipOptions[0];
    return rec?.ip ?? '';
  }, [selectedIp, ipOptions]);

  const hostShareUrl = useMemo(() => {
    if (!hostRunningSync || !activeIp || !lanStatus.port || !lanStatus.serverPk) return '';
    return `http://${activeIp}:${lanStatus.port}/#pk=${lanStatus.serverPk}&mode=sync`;
  }, [hostRunningSync, activeIp, lanStatus.port, lanStatus.serverPk]);

  useEffect(() => {
    if (!hostShareUrl) {
      setQrDataUrl('');
      return;
    }
    void QRCode.toDataURL(hostShareUrl, { width: 220, margin: 1 })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [hostShareUrl]);

  async function handleStartHost() {
    if (!isTauriRuntime()) {
      notify('error', 'Host Sinkronisasi Wi-Fi hanya aktif pada aplikasi desktop SI Guru BK.');
      return;
    }
    setStartingHost(true);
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
      const rec = next.ips.find((x) => x.recommended) ?? next.ips[0];
      if (rec) setSelectedIp(rec.ip);
      notify('success', 'Layanan Utama Sinkronisasi Wi-Fi aktif dengan jalur pengamanan.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setStartingHost(false);
    }
  }

  async function handleStopHost() {
    try {
      await stopLanServer();
      onLanStatusChange({ ...lanStatus, running: false, serverPk: '', port: 0, submissionCount: 0 });
      notify('info', 'Server Host Sinkronisasi Wi-Fi dimatikan.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    }
  }

  async function handlePeerSync() {
    if (!peerUrl.trim()) {
      notify('error', 'Tempel tautan Host Wi-Fi (http://.../#pk=...) terlebih dahulu.');
      return;
    }
    setSyncingPeer(true);
    try {
      const { summary, nextState } = await runWifiSyncExchange(db, peerUrl.trim(), syncState);
      setSyncState(nextState);
      setLastSummary(summary);
      await onReload();
      notify(
        'success',
        `Sinkronisasi selesai: ${summary.pushedCount} data dikirim, +${summary.pulledInserted} baru & ${summary.pulledUpdated} diperbarui (data sementara dibersihkan).`,
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingPeer(false);
    }
  }

  function handleCopyLink() {
    if (!hostShareUrl) return;
    void navigator.clipboard.writeText(hostShareUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  }

  return (
    <Modal open={open} onClose={onClose} title="Sinkronisasi Antar-Perangkat via Wi-Fi" maxWidthClass="max-w-3xl">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50/70 px-3.5 py-2.5 text-xs text-[#0F172A]">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#0F766E]" />
            <span>
              Mode <strong>Pertukaran Data Bertahap & Aman</strong> — hanya data baru atau yang berubah yang dikirim, lalu salinan sementara otomatis dibersihkan.
            </span>
          </div>
          <StatusBadge tone="teal">Log: {syncState.logs.length}/{SYNC_LOG_MAX_ENTRIES}</StatusBadge>
        </div>

        <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2.5">
          <button
            type="button"
            onClick={() => setTab('host')}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
              tab === 'host' ? 'bg-[#0F766E] text-white' : 'bg-slate-100 text-[#475569] hover:bg-slate-200'
            }`}
          >
            1. Jadikan Perangkat Host
          </button>
          <button
            type="button"
            onClick={() => setTab('peer')}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
              tab === 'peer' ? 'bg-[#0F766E] text-white' : 'bg-slate-100 text-[#475569] hover:bg-slate-200'
            }`}
          >
            2. Hubungkan ke Laptop Utama (Host)
          </button>
          <button
            type="button"
            onClick={() => setTab('logs')}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
              tab === 'logs' ? 'bg-[#0F766E] text-white' : 'bg-slate-100 text-[#475569] hover:bg-slate-200'
            }`}
          >
            3. Riwayat & Pembersihan Memori ({syncState.logs.length})
          </button>
        </div>

        {tab === 'host' && (
          <div className="space-y-4">
            {!hostRunningSync ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-[#475569]">
                <p>
                  Nyalakan Server Host agar laptop Guru BK lain di jaringan Wi-Fi yang sama dapat bertukar data siswa, asesmen, konseling, dan persuratan secara dua arah tanpa duplikasi.
                </p>
                <div className="mt-3">
                  <button type="button" onClick={handleStartHost} disabled={startingHost} className={btnPrimary}>
                    <Wifi className="h-4 w-4" />
                    <span>{startingHost ? 'Menyalakan Server...' : 'Nyalakan Server Host Sinkronisasi'}</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-[230px_1fr]">
                <div className="flex flex-col items-center rounded-xl border border-slate-200 bg-white p-3">
                  {qrDataUrl ? (
                    <img src={qrDataUrl} alt="QR Sinkronisasi Wi-Fi" className="h-48 w-48 rounded" />
                  ) : (
                    <div className="flex h-48 w-48 items-center justify-center rounded bg-slate-100 text-xs text-slate-500">
                      Memuat QR...
                    </div>
                  )}
                  <span className="mt-2 text-[11px] font-medium text-[#0F766E]">
                    Pertukaran diterima: {lanStatus.submissionCount} sesi
                  </span>
                </div>

                <div className="space-y-3">
                  <div>
                    <label className={labelCls}>Pilih Adaptor Wi-Fi LAN</label>
                    <select
                      className={inputCls}
                      value={activeIp}
                      onChange={(e) => setSelectedIp(e.target.value)}
                    >
                      {ipOptions.map((opt) => (
                        <option key={opt.ip} value={opt.ip}>
                          {opt.ip} — {opt.name} {opt.recommended ? '(Disarankan)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className={labelCls}>Tautan Host Terenkripsi (Salin ke Laptop Rekan)</label>
                    <div className="flex gap-2">
                      <input readOnly className={`${inputCls} font-mono text-xs`} value={hostShareUrl} />
                      <button type="button" onClick={handleCopyLink} className={btnSecondary}>
                        {copied ? <Check className="h-4 w-4 text-[#0F766E]" /> : <Copy className="h-4 w-4" />}
                        <span>{copied ? 'Disalin' : 'Salin'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void onReload()}
                      className={btnSecondary}
                    >
                      <RefreshCw className="h-4 w-4" />
                      <span>Muat Ulang Data Lokal</span>
                    </button>
                    <button type="button" onClick={handleStopHost} className={btnDanger}>
                      <Power className="h-4 w-4" />
                      <span>Matikan Server Host</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'peer' && (
          <div className="space-y-3">
            <div>
              <label htmlFor="wifi-sync-peer-url" className={labelCls}>
                Tautan Host Wi-Fi Tujuan (contoh: http://192.168.1.10:43780/#pk=...)
              </label>
              <input
                id="wifi-sync-peer-url"
                className={`${inputCls} font-mono text-xs`}
                value={peerUrl}
                onChange={(e) => setPeerUrl(e.target.value)}
                placeholder="Tempel tautan dari Mode Host perangkat rekan..."
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-[#475569]">
              <span>
                Waktu Sinkronisasi Terakhir: <strong>{syncState.lastSyncAt || 'Belum pernah (sinkron penuh pertama)'}</strong>
              </span>
              <span>ID Perangkat: <code className="font-mono">{syncState.deviceId}</code></span>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handlePeerSync}
                disabled={syncingPeer}
                className={btnPrimary}
              >
                <RefreshCw className={`h-4 w-4 ${syncingPeer ? 'animate-spin' : ''}`} />
                <span>{syncingPeer ? 'Menyinkronkan...' : 'Sinkronkan Data Sekarang'}</span>
              </button>
            </div>

            {lastSummary && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                Sinkronisasi berhasil pada <strong>{lastSummary.syncedAt}</strong>: {lastSummary.pushedCount} data dikirim,{' '}
                +{lastSummary.pulledInserted} entri baru, {lastSummary.pulledUpdated} diperbarui, {lastSummary.pulledSkipped} duplikat dilewati. Data sementara telah dibersihkan.
              </div>
            )}
          </div>
        )}

        {tab === 'logs' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-[#475569]">
                Riwayat dibatasi maksimal <strong>{SYNC_LOG_MAX_ENTRIES} entri terbaru</strong> dan data sementara di memori selalu dihapus setelah pertukaran.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSyncState(clearWifiSyncLogs(syncState, false));
                    notify('info', 'Riwayat sinkronisasi dan data sementara lokal dibersihkan.');
                  }}
                  className={btnSecondary}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Bersihkan Riwayat</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSyncState(clearWifiSyncLogs(syncState, true));
                    notify('info', 'Riwayat waktu sinkron diatur ulang untuk sinkronisasi penuh berikutnya.');
                  }}
                  className={btnSecondary}
                >
                  <span>Atur Ulang Riwayat Sinkron</span>
                </button>
              </div>
            </div>

            {syncState.logs.length === 0 ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-[#64748B]">
                Belum ada riwayat sinkronisasi Wi-Fi.
              </div>
            ) : (
              <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] uppercase text-[#64748B]">
                    <tr>
                      <th className="px-3 py-2">Waktu</th>
                      <th className="px-3 py-2">Peran</th>
                      <th className="px-3 py-2">Perubahan</th>
                      <th className="px-3 py-2">Catatan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {syncState.logs.map((log) => (
                      <tr key={log.id} className="bg-white">
                        <td className="px-3 py-2 font-mono text-[11px] text-[#475569]">{log.timestamp}</td>
                        <td className="px-3 py-2">
                          <StatusBadge tone={log.status === 'Sukses' ? 'success' : 'danger'}>
                            {log.direction}
                          </StatusBadge>
                        </td>
                        <td className="px-3 py-2 text-[#0F172A]">
                          +{log.pulledInserted} baru • {log.pulledUpdated} ubah • {log.pushed} kirim
                        </td>
                        <td className="px-3 py-2 text-[#475569]">{log.note}</td>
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
