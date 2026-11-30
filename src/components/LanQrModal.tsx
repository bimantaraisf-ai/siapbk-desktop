import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Maximize2,
  Minimize2,
  Power,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Users,
  Wifi,
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { RIASEC_CAREER_MAP, VAK_RECOMMENDATIONS } from '../data/bkInstruments';
import { isTauriRuntime } from '../db/client';
import { formatInvokeError } from '../lib/db';
import type {
  AkpdQuestionRow,
  CustomInstrumentItemRow,
  CustomInstrumentRow,
  SociometrySession,
} from '../types/models';
import { Modal, StatusBadge, btnDanger, btnPrimary, btnSecondary, inputCls, labelCls } from './ui';

export type LanAssessmentType = 'AKPD' | 'SOSIOMETRI' | 'VAK' | 'RIASEC' | 'DCM' | 'AUM_PTSDL';

export interface LanIpOption {
  name: string;
  ip: string;
  isVirtual: boolean;
  recommended: boolean;
}

export interface LanSessionStatus {
  running: boolean;
  port: number;
  serverPk: string;
  assessmentType: string;
  title: string;
  academicYear: string;
  targetClass: string;
  ips: LanIpOption[];
  submissionCount: number;
  pairingCode?: string;
  sessionToken?: string;
  deviceName?: string;
}

export const EMPTY_LAN_STATUS: LanSessionStatus = {
  running: false,
  port: 0,
  serverPk: '',
  assessmentType: '',
  title: '',
  academicYear: '',
  targetClass: '',
  ips: [],
  submissionCount: 0,
  pairingCode: '',
  sessionToken: '',
  deviceName: '',
};

export async function getLanServerStatus(): Promise<LanSessionStatus> {
  if (!isTauriRuntime()) return EMPTY_LAN_STATUS;
  return invoke<LanSessionStatus>('lan_server_status');
}

export async function listLanIps(): Promise<LanIpOption[]> {
  if (!isTauriRuntime()) return [];
  return invoke<LanIpOption[]>('lan_list_ips');
}

export async function stopLanServer(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('lan_stop_server');
}

const INSTRUMENT_OPTIONS: Array<{ value: LanAssessmentType; label: string; title: string }> = [
  { value: 'AKPD', label: 'AKPD — Angket Kebutuhan Peserta Didik (50 Butir)', title: 'Asesmen Kebutuhan Siswa (AKPD)' },
  { value: 'SOSIOMETRI', label: 'Sosiometri — Pilihan Teman Sekelas', title: 'Asesmen Sosiometri Kelas' },
  { value: 'VAK', label: 'VAK — Gaya Belajar (Soal Sekolah / Lembar Jawab Cepat)', title: 'Asesmen Gaya Belajar (VAK)' },
  { value: 'RIASEC', label: 'RIASEC — Minat Karier Holland (Soal Sekolah / Lembar Jawab Cepat)', title: 'Asesmen Minat Karier (RIASEC)' },
  { value: 'DCM', label: 'DCM — Daftar Cek Masalah (Soal Sekolah / Lembar Jawab Cepat)', title: 'Daftar Cek Masalah (DCM)' },
  { value: 'AUM_PTSDL', label: 'AUM PTSDL — Masalah Belajar (Soal Sekolah / Lembar Jawab Cepat)', title: 'AUM PTSDL — Evaluasi Belajar' },
];

export function LanQrModal({
  open,
  onClose,
  defaultInstrument,
  schoolName,
  academicYear,
  classes,
  akpdQuestions,
  akpdPackageKey,
  akpdPackageLabel,
  activeSociometry,
  customInstruments,
  customItems,
  status,
  onStatusChange,
  notify,
}: {
  open: boolean;
  onClose: () => void;
  defaultInstrument: LanAssessmentType;
  schoolName: string;
  academicYear: string;
  classes: string[];
  akpdQuestions: AkpdQuestionRow[];
  akpdPackageKey?: string;
  akpdPackageLabel?: string;
  activeSociometry?: SociometrySession | null;
  customInstruments?: CustomInstrumentRow[];
  customItems?: CustomInstrumentItemRow[];
  status: LanSessionStatus;
  onStatusChange: (next: LanSessionStatus) => void;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const tauriReady = isTauriRuntime();
  const [instrument, setInstrument] = useState<LanAssessmentType>(defaultInstrument);
  const [targetClass, setTargetClass] = useState<string>('');
  const [ips, setIps] = useState<LanIpOption[]>(status.ips);
  const [selectedIp, setSelectedIp] = useState<string>('');
  const [qrSvgDataUrl, setQrSvgDataUrl] = useState<string>('');
  const [largeQr, setLargeQr] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!status.running) {
      setInstrument(defaultInstrument);
    }
  }, [defaultInstrument, status.running, open]);

  useEffect(() => {
    if (instrument === 'SOSIOMETRI' && activeSociometry) {
      setTargetClass(activeSociometry.class_name);
    }
  }, [instrument, activeSociometry]);

  useEffect(() => {
    if (open && tauriReady) {
      void (async () => {
        const freshIps = await listLanIps().catch(() => []);
        setIps(freshIps);
        setSelectedIp((prev) => {
          if (prev && freshIps.some((x) => x.ip === prev)) return prev;
          return freshIps.find((x) => !x.isVirtual)?.ip ?? freshIps[0]?.ip ?? '';
        });
      })();
    }
  }, [open, tauriReady]);

  useEffect(() => {
    if (status.ips.length > 0) {
      setIps(status.ips);
      setSelectedIp((prev) => {
        if (prev && status.ips.some((x) => x.ip === prev)) return prev;
        return status.ips.find((x) => !x.isVirtual)?.ip ?? status.ips[0]?.ip ?? '';
      });
    }
  }, [status.ips]);

  const activeByoiConfig = useMemo(() => {
    if (instrument === 'AKPD' || instrument === 'SOSIOMETRI') return null;
    const list = (customInstruments ?? []).filter((c) => c.instrument_type === instrument);
    return list.find((c) => c.is_active === 1) ?? list[0] ?? null;
  }, [instrument, customInstruments]);

  const activeByoiItems = useMemo(() => {
    if (!activeByoiConfig) return [];
    return (customItems ?? [])
      .filter((it) => it.instrument_id === activeByoiConfig.id)
      .slice()
      .sort((a, b) => a.item_number - b.item_number);
  }, [activeByoiConfig, customItems]);

  const activeUrl = useMemo(() => {
    if (!status.running || !status.port || !status.serverPk || !selectedIp) return '';
    const tokenPart = status.sessionToken ? `&t=${encodeURIComponent(status.sessionToken)}` : '';
    return `http://${selectedIp}:${status.port}/#pk=${status.serverPk}${tokenPart}`;
  }, [status.running, status.port, status.serverPk, status.sessionToken, selectedIp]);

  useEffect(() => {
    let cancelled = false;
    if (!activeUrl) {
      setQrSvgDataUrl('');
      return;
    }
    QRCode.toString(activeUrl, {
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
  }, [activeUrl]);

  async function handleRefreshIps() {
    if (!tauriReady) return;
    const list = await listLanIps().catch(() => []);
    setIps(list);
    setSelectedIp((prev) => {
      if (prev && list.some((x) => x.ip === prev)) return prev;
      return list.find((x) => !x.isVirtual)?.ip ?? list[0]?.ip ?? '';
    });
  }

  function buildSessionPayload() {
    const opt = INSTRUMENT_OPTIONS.find((o) => o.value === instrument) ?? INSTRUMENT_OPTIONS[0];
    if (instrument === 'AKPD') {
      return {
        assessmentType: 'AKPD',
        academicYear,
        title: akpdPackageLabel ? `AKPD (${akpdPackageLabel})` : opt.title,
        targetClass,
        schoolName,
        packageKey: akpdPackageKey || akpdQuestions[0]?.package_key || '',
        instrumentMode: 'FULL',
        questions: akpdQuestions.map((q) => ({
          id: q.id,
          domain: `Bidang ${q.domain}`,
          number: q.item_number,
          statement: q.statement,
          categoryTag: q.domain,
        })),
      };
    }

    if (instrument === 'SOSIOMETRI') {
      if (!activeSociometry) {
        throw new Error('Buat atau pilih Sesi Sosiometri di Tab 3.2 terlebih dahulu.');
      }
      return {
        assessmentType: 'SOSIOMETRI',
        academicYear: activeSociometry.academic_year,
        title: `Sosiometri Kelas ${activeSociometry.class_name}`,
        targetClass: activeSociometry.class_name,
        schoolName,
        instrumentMode: 'FULL',
        sociometry: {
          sessionId: activeSociometry.id,
          criteriaQuestion: activeSociometry.criteria_question,
          maxChoices: activeSociometry.max_choices,
          negativeEnabled: activeSociometry.negative_enabled === 1,
          negativeCriteria: activeSociometry.negative_criteria ?? '',
          maxNegative: activeSociometry.max_negative ?? 1,
        },
        questions: [],
      };
    }

    if (!activeByoiConfig || activeByoiItems.length === 0) {
      throw new Error(
        `Belum ada paket soal atau lembar jawab cepat aktif untuk ${instrument}. Atur atau buat di tab ${instrument} terlebih dahulu.`,
      );
    }

    let openQuestions: string[] = [];
    try {
      openQuestions = JSON.parse(activeByoiConfig.open_questions_json || '[]') as string[];
    } catch {
      openQuestions = [];
    }

    return {
      assessmentType: instrument,
      academicYear,
      title: activeByoiConfig.title || opt.title,
      targetClass,
      schoolName,
      instrumentMode: activeByoiConfig.mode,
      scaleMode: activeByoiConfig.scale_mode,
      openQuestions,
      questions: activeByoiItems.map((it) => ({
        id: it.id,
        domain: it.domain_label || it.domain_code,
        number: it.item_number,
        statement: activeByoiConfig.mode === 'LJD' ? '' : it.statement,
        categoryTag: it.domain_code,
        scoringDirection: it.scoring_direction || 'positif',
        optionA: it.option_a_label || '',
        optionB: it.option_b_label || '',
        optionC: it.option_c_label || '',
      })),
      ...(instrument === 'VAK' ? { vakRecommendations: VAK_RECOMMENDATIONS } : {}),
      ...(instrument === 'RIASEC' ? { riasecCareerMap: RIASEC_CAREER_MAP } : {}),
    };
  }

  async function handleStartServer() {
    setErrorMsg('');
    setBusy(true);
    try {
      const payload = buildSessionPayload();
      const next = await invoke<LanSessionStatus>('lan_start_server', { input: payload });
      onStatusChange(next);
      notify('success', `Layanan asesmen Wi-Fi lokal aktif pada jalur ${next.port} dengan jalur pengamanan.`);
    } catch (err) {
      setErrorMsg(formatInvokeError(err, 'Gagal menyalakan layanan asesmen lokal.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleStopServer() {
    setBusy(true);
    setErrorMsg('');
    try {
      await stopLanServer();
      const fresh = await getLanServerStatus();
      onStatusChange(fresh);
      setLargeQr(false);
      notify('info', 'Layanan asesmen lokal dihentikan dan kunci sesi dihapus dari memori.');
    } catch (err) {
      setErrorMsg(formatInvokeError(err, 'Gagal menghentikan layanan.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyUrl() {
    if (!activeUrl) return;
    try {
      await navigator.clipboard.writeText(activeUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      notify('error', 'Gagal menyalin tautan ke papan klip.');
    }
  }

  const hasPhysicalLan = ips.some((ip) => !ip.isVirtual);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Bagikan Asesmen Kelas via Wi-Fi Lokal & QR Code Tanpa Internet"
      maxWidthClass={status.running ? 'max-w-5xl' : 'max-w-2xl'}
    >
      {!tauriReady ? (
        <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-4 text-sm text-[#92400E]">
          Layanan asesmen Wi-Fi lokal hanya tersedia saat aplikasi dijalankan sebagai aplikasi desktop Windows (<code className="font-mono text-xs">SI Guru BK</code>).
        </div>
      ) : !status.running ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-4 py-3 text-xs text-[#065F46]">
            <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              <strong>Pengamanan Jawaban Aktif:</strong> Identitas dan jawaban siswa otomatis dikunci aman di HP siswa sebelum dikirim melalui jaringan Wi-Fi lokal agar terjaga kerahasiaannya.
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="lan-instrument" className={labelCls}>Instrumen Asesmen</label>
              <select
                id="lan-instrument"
                className={inputCls}
                value={instrument}
                onChange={(e) => setInstrument(e.target.value as LanAssessmentType)}
              >
                {INSTRUMENT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="lan-target-class" className={labelCls}>Sasaran Kelas</label>
              <select
                id="lan-target-class"
                className={inputCls}
                disabled={instrument === 'SOSIOMETRI'}
                value={instrument === 'SOSIOMETRI' ? activeSociometry?.class_name ?? '' : targetClass}
                onChange={(e) => setTargetClass(e.target.value)}
              >
                {instrument !== 'SOSIOMETRI' && (
                  <option value="">Semua Kelas Aktif ({classes.length} kelas)</option>
                )}
                {classes.map((cls) => (
                  <option key={cls} value={cls}>
                    Khusus Kelas {cls}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Info Ringkas Sesi Terpilih */}
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs text-[#334155]">
            {instrument === 'AKPD' && (
              <span>
                Paket soal AKPD terpilih: <strong>{akpdPackageLabel || akpdPackageKey || `${akpdQuestions.length} butir`}</strong> ({akpdQuestions.length} butir).
              </span>
            )}
            {instrument === 'SOSIOMETRI' && (
              activeSociometry ? (
                <span>
                  Sesi aktif: <strong>Kelas {activeSociometry.class_name}</strong> • Maks {activeSociometry.max_choices} pilihan positif
                  {activeSociometry.negative_enabled === 1
                    ? ` • Pilihan negatif AKTIF (maks ${activeSociometry.max_negative ?? 1})`
                    : ' • Pilihan negatif NONAKTIF'}.
                </span>
              ) : (
                <span className="font-semibold text-[#B45309]">
                  Belum ada Sesi Sosiometri aktif. Buat sesi pada Tab 3.2 terlebih dahulu.
                </span>
              )
            )}
            {instrument !== 'AKPD' && instrument !== 'SOSIOMETRI' && (
              activeByoiConfig && activeByoiItems.length > 0 ? (
                <span>
                  Konfigurasi aktif: <strong>{activeByoiConfig.title}</strong> • Mode{' '}
                  <strong>{activeByoiConfig.mode === 'LJD' ? 'Lembar Jawab Cepat (Nomor Saja)' : 'Soal Lengkap'}</strong> •{' '}
                  <strong className="tabular-nums">{activeByoiItems.length} butir</strong>.
                </span>
              ) : (
                <span className="font-semibold text-[#B45309]">
                  Belum ada paket soal atau lembar jawab cepat aktif untuk {instrument}. Silakan buat di tab {instrument}.
                </span>
              )
            )}
          </div>

          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#0F172A]">Deteksi IP LAN / Wi-Fi Laptop</span>
              <button type="button" onClick={handleRefreshIps} className={`${btnSecondary} px-2.5 py-1 text-xs`}>
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Segarkan IP</span>
              </button>
            </div>
            {ips.length === 0 ? (
              <p className="mt-1.5 text-[#B45309]">
                Belum terdeteksi alamat IP Wi-Fi lokal. Hubungkan laptop ke Wi-Fi sekolah atau hotspot HP terlebih dahulu.
              </p>
            ) : (
              <p className="mt-1.5 text-[#475569]">
                Alamat utama yang diprioritaskan:{' '}
                <strong className="font-mono text-[#0F172A]">{selectedIp || ips[0].ip}</strong>
                {!hasPhysicalLan && ' (hanya jalur jaringan virtual yang terdeteksi — pastikan Wi-Fi aktif)'}
              </p>
            )}
          </div>

          {errorMsg && (
            <p role="alert" className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs font-medium text-[#B91C1C]">
              {errorMsg}
            </p>
          )}

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className={btnSecondary}>
              Batal
            </button>
            <button type="button" disabled={busy} onClick={handleStartServer} className={btnPrimary}>
              <QrCode className="h-4 w-4" aria-hidden="true" />
              <span>{busy ? 'Menyiapkan QR Code...' : 'Aktifkan & Buat QR Code'}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="success" icon={<ShieldCheck className="h-3.5 w-3.5" />}>
                Pengamanan Jawaban Aktif
              </StatusBadge>
              <StatusBadge tone="teal" icon={<Wifi className="h-3.5 w-3.5" />}>
                Jalur {status.port} • {status.assessmentType}
              </StatusBadge>
              <StatusBadge tone="neutral" icon={<Users className="h-3.5 w-3.5" />}>
                <strong className="tabular-nums">{status.submissionCount}</strong>&nbsp;respon masuk sesi ini
              </StatusBadge>
            </div>
            <button
              type="button"
              onClick={() => setLargeQr((v) => !v)}
              className={`${btnSecondary} px-3 py-1.5 text-xs`}
            >
              {largeQr ? (
                <>
                  <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Ukuran Normal</span>
                </>
              ) : (
                <>
                  <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Perbesar QR Proyektor</span>
                </>
              )}
            </button>
          </div>

          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
            <div className={`flex flex-col items-center justify-center rounded-2xl border-2 border-[#0F766E]/20 bg-white p-5 shadow-xs ${largeQr ? 'lg:col-span-7' : 'lg:col-span-5'}`}>
              {qrSvgDataUrl ? (
                <img
                  src={qrSvgDataUrl}
                  alt="QR Code Asesmen SI Guru BK Terenkripsi"
                  className={largeQr ? 'h-80 w-80 sm:h-96 sm:w-96' : 'h-64 w-64 sm:h-72 sm:w-72'}
                />
              ) : (
                <div className="flex h-64 w-64 items-center justify-center rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-4 text-center text-xs text-[#64748B]">
                  Pilih alamat IP LAN yang aktif untuk menampilkan QR Code.
                </div>
              )}
              <p className="mt-3 text-center text-xs font-semibold text-[#0F172A]">
                {status.title}
                {status.targetClass ? ` • Kelas ${status.targetClass}` : ' • Semua Kelas'}
              </p>
              <p className="mt-0.5 text-center text-[11px] text-[#475569]">
                Pindai dengan Kamera / Google Lens HP Siswa (100% Offline LAN)
              </p>
            </div>

            <div className={`space-y-4 ${largeQr ? 'lg:col-span-5' : 'lg:col-span-7'}`}>
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label htmlFor="active-lan-ip" className={labelCls}>
                    Pilih Alamat IP LAN (Wi-Fi / Hotspot)
                  </label>
                  <button type="button" onClick={handleRefreshIps} className="text-xs font-medium text-[#0F766E] hover:underline">
                    Muat Ulang IP
                  </button>
                </div>
                <select
                  id="active-lan-ip"
                  className={inputCls}
                  value={selectedIp}
                  onChange={(e) => setSelectedIp(e.target.value)}
                >
                  {ips.length === 0 && <option value="">-- Tidak ada IP LAN aktif --</option>}
                  {ips.map((opt) => (
                    <option key={`${opt.name}-${opt.ip}`} value={opt.ip}>
                      {opt.name} — {opt.ip}
                      {opt.recommended ? ' (Direkomendasikan)' : opt.isVirtual ? ' [Adapter Virtual]' : ''}
                    </option>
                  ))}
                </select>
                {!hasPhysicalLan && ips.length > 0 && (
                  <p className="mt-1 text-xs text-[#B45309]">
                    Peringatan: hanya adapter virtual (WSL/VirtualBox/VPN) yang terdeteksi. Siswa di Wi-Fi biasanya tidak bisa menjangkau IP virtual.
                  </p>
                )}
              </div>

              <div>
                <span className={labelCls}>Tautan Asesmen (+ Kunci Publik `#pk` di URL Fragment)</span>
                <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-stretch">
                  <code className="flex-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 font-mono text-xs break-all text-[#0F172A] select-all">
                    {activeUrl || 'Menunggu IP LAN...'}
                  </code>
                  <button
                    type="button"
                    disabled={!activeUrl}
                    onClick={handleCopyUrl}
                    className={`${btnPrimary} shrink-0`}
                  >
                    {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
                    <span>{copied ? 'Tersalin!' : 'Salin Link'}</span>
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs leading-relaxed text-[#334155]">
                <p className="font-semibold text-[#0F172A]">Keamanan & Cara Pakai di Kelas:</p>
                <ol className="mt-1.5 list-decimal space-y-1 pl-4">
                  <li>Pastikan HP siswa terhubung ke Wi-Fi sekolah atau hotspot yang sama dengan laptop ini.</li>
                  <li>Kunci sesi <code className="font-mono">#pk=...</code> tidak pernah dikirim ke server dan hanya dipakai browser HP untuk mengenkripsi jawaban.</li>
                  <li>Jika siswa tidak dapat membuka halaman, izinkan aplikasi pada dialog <strong>Windows Defender Firewall</strong> (Private Network).</li>
                </ol>
              </div>

              {errorMsg && (
                <p role="alert" className="text-xs font-medium text-[#B91C1C]">
                  {errorMsg}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0] pt-3">
                <button type="button" onClick={onClose} className={btnSecondary}>
                  Tutup Jendela (Server Tetap Jalan)
                </button>
                <button type="button" disabled={busy} onClick={handleStopServer} className={btnDanger}>
                  <Power className="h-4 w-4" aria-hidden="true" />
                  <span>{busy ? 'Menghentikan...' : 'Hentikan Server'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
