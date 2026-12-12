import { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  Copy,
  KeyRound,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  ShieldCheck,
  ShieldOff,
  Sparkles,
} from 'lucide-react';
import { isTauriRuntime } from '../db/client';
import {
  generateParentPortalAccessBatch,
  listParentPortalCards,
  resetParentPortalAccess,
  setParentPortalActive,
} from '../db/queries';
import { formatInvokeError } from '../lib/db';
import type { ParentPortalCard, SchoolSettings } from '../types/models';
import { Card, EmptyState, StatusBadge, btnPrimary, btnSecondary, inputCls } from './ui';

export function ParentPortalCardsPanel({
  settings,
  academicYear,
  activeCounselorId,
  classOptions,
  isDemoMode,
  initialStudentId,
  onClearInitialStudentId,
  onReload,
  notify,
}: {
  settings: SchoolSettings;
  academicYear: string;
  activeCounselorId: string | null;
  classOptions: string[];
  isDemoMode: boolean;
  initialStudentId: number | null;
  onClearInitialStudentId: () => void;
  onReload: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [selectedClass, setSelectedClass] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [cards, setCards] = useState<ParentPortalCard[]>([]);
  const [qrMap, setQrMap] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [batchGenerating, setBatchGenerating] = useState(false);
  const [busyStudentId, setBusyStudentId] = useState<number | null>(null);
  const [printSingleId, setPrintSingleId] = useState<number | null>(null);

  const loadCards = useCallback(async () => {
    if (!isTauriRuntime()) {
      setCards([]);
      return;
    }
    setLoading(true);
    try {
      const rows = await listParentPortalCards({
        className: selectedClass === 'ALL' ? null : selectedClass,
        academicYear,
        counselorId: activeCounselorId,
      });
      setCards(rows);
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal memuat daftar Kartu Akses Wali Murid.'));
    } finally {
      setLoading(false);
    }
  }, [selectedClass, academicYear, activeCounselorId, notify]);

  useEffect(() => {
    void loadCards();
  }, [loadCards]);

  useEffect(() => {
    if (selectedClass !== 'ALL' && !classOptions.includes(selectedClass)) {
      setSelectedClass('ALL');
    }
  }, [classOptions, selectedClass]);

  useEffect(() => {
    const urls = cards.filter((c) => Boolean(c.portalUrl));
    if (urls.length === 0) {
      setQrMap({});
      return;
    }
    let cancelled = false;
    void Promise.all(
      urls.map(async (c) => {
        const svg = await QRCode.toString(c.portalUrl!, {
          type: 'svg',
          margin: 1,
          errorCorrectionLevel: 'M',
          color: { dark: '#0F172A', light: '#FFFFFF' },
        });
        return [
          `${c.studentId}:${c.tokenVersion}`,
          `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
        ] as const;
      }),
    )
      .then((entries) => {
        if (!cancelled) setQrMap(Object.fromEntries(entries));
      })
      .catch(() => {
        if (!cancelled) notify('error', 'Gagal merender kode QR Kartu Akses Wali.');
      });
    return () => {
      cancelled = true;
    };
  }, [cards, notify]);

  useEffect(() => {
    const onAfterPrint = () => setPrintSingleId(null);
    window.addEventListener('afterprint', onAfterPrint);
    return () => window.removeEventListener('afterprint', onAfterPrint);
  }, []);

  const visibleCards = useMemo(() => {
    const q = search.trim().toLowerCase();
    return cards.filter((c) => {
      if (initialStudentId !== null && c.studentId !== initialStudentId) return false;
      if (!q) return true;
      return (
        c.fullName.toLowerCase().includes(q) ||
        c.nisn.toLowerCase().includes(q) ||
        c.className.toLowerCase().includes(q)
      );
    });
  }, [cards, search, initialStudentId]);

  const missingCount = useMemo(
    () => visibleCards.filter((c) => !c.portalToken).length,
    [visibleCards],
  );
  const printableCount = useMemo(
    () => visibleCards.filter((c) => Boolean(c.portalToken && c.accessPin)).length,
    [visibleCards],
  );

  async function handleGenerateBatch(studentIds?: number[]) {
    if (isDemoMode) {
      notify('info', 'Mode Demo aktif: pembuatan token portal wali dinonaktifkan.');
      return;
    }
    setBatchGenerating(true);
    try {
      const res = await generateParentPortalAccessBatch({
        className: !studentIds && selectedClass !== 'ALL' ? selectedClass : null,
        studentIds: studentIds ?? null,
        counselorId: activeCounselorId,
        academicYear,
      });
      await loadCards();
      await onReload();
      if (res.createdCount > 0) {
        notify(
          'success',
          `Berhasil membuat ${res.createdCount} Kartu Akses Wali Murid baru${res.skippedExistingCount > 0 ? ` (${res.skippedExistingCount} sudah ada)` : ''}.`,
        );
      } else {
        notify('info', 'Semua siswa aktif pada filter ini sudah memiliki Kartu Akses Wali Murid.');
      }
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal membuat Kartu Akses Wali Murid.'));
    } finally {
      setBatchGenerating(false);
    }
  }

  async function handleReset(card: ParentPortalCard) {
    if (isDemoMode) return;
    setBusyStudentId(card.studentId);
    try {
      const updated = await resetParentPortalAccess(card.studentId);
      setCards((prev) => prev.map((c) => (c.studentId === updated.studentId ? updated : c)));
      await onReload();
      notify('success', `PIN & Token baru untuk wali ${card.fullName} berhasil dibuat (v${updated.tokenVersion}).`);
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal mereset PIN & token portal wali.'));
    } finally {
      setBusyStudentId(null);
    }
  }

  async function handleToggleActive(card: ParentPortalCard) {
    if (isDemoMode) return;
    setBusyStudentId(card.studentId);
    try {
      const updated = await setParentPortalActive(card.studentId, !card.isActive);
      setCards((prev) => prev.map((c) => (c.studentId === updated.studentId ? updated : c)));
      await onReload();
      notify(
        'info',
        updated.isActive
          ? `Portal wali ${card.fullName} diaktifkan kembali.`
          : `Portal wali ${card.fullName} dinonaktifkan.`,
      );
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal mengubah status portal wali.'));
    } finally {
      setBusyStudentId(null);
    }
  }

  async function handleCopyCard(card: ParentPortalCard) {
    if (!card.portalUrl || !card.accessPin) return;
    const text = [
      `Kartu Akses Portal Wali Murid — ${card.schoolName || settings.school_name}`,
      `Nama Siswa: ${card.fullName} (${card.className})`,
      `Tautan Portal: ${card.portalUrl}`,
      `Kode Sekolah: ${card.schoolCode}`,
      `NISN: ${card.nisn || '-'}`,
      `PIN 6 Digit: ${card.accessPin}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      notify('success', `Info akses wali ${card.fullName} disalin ke papan klip.`);
    } catch {
      notify('error', 'Gagal menyalin info akses.');
    }
  }

  function handlePrintSingle(studentId: number) {
    setPrintSingleId(studentId);
    window.setTimeout(() => window.print(), 60);
  }

  if (!isTauriRuntime()) {
    return (
      <EmptyState
        icon={<KeyRound className="h-6 w-6" />}
        title="Fitur Desktop (Tauri)"
        description="Pembuatan dan cetak Kartu Akses Portal Wali Murid dengan PIN terproteksi tersedia pada aplikasi desktop SI Guru BK."
      />
    );
  }

  return (
    <div className="space-y-4">
      <Card className="p-4 print:hidden">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="portal-class" className="mb-1 block text-xs font-medium text-[#475569]">
                Filter Kelas
              </label>
              <select
                id="portal-class"
                className={`${inputCls} w-auto min-w-[160px]`}
                value={selectedClass}
                onChange={(e) => {
                  onClearInitialStudentId();
                  setSelectedClass(e.target.value);
                }}
              >
                <option value="ALL">Semua Kelas Aktif</option>
                {classOptions.map((cls) => (
                  <option key={cls} value={cls}>
                    Kelas {cls}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-[200px]">
              <label htmlFor="portal-search" className="mb-1 block text-xs font-medium text-[#475569]">
                Cari Siswa / NISN
              </label>
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
                <input
                  id="portal-search"
                  className={`${inputCls} pl-8`}
                  placeholder="Nama atau NISN..."
                  value={search}
                  onChange={(e) => {
                    onClearInitialStudentId();
                    setSearch(e.target.value);
                  }}
                />
              </div>
            </div>

            {initialStudentId !== null && (
              <button
                type="button"
                onClick={onClearInitialStudentId}
                className={btnSecondary}
              >
                Tampilkan Semua Siswa
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadCards()}
              disabled={loading}
              className={btnSecondary}
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Muat Ulang</span>
            </button>
            <button
              type="button"
              onClick={() => void handleGenerateBatch()}
              disabled={batchGenerating || missingCount === 0}
              className={btnSecondary}
            >
              <Sparkles className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              <span>
                {batchGenerating
                  ? 'Membuat...'
                  : `Generate Massal (${missingCount} belum punya)`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPrintSingleId(null);
                window.setTimeout(() => window.print(), 40);
              }}
              disabled={printableCount === 0}
              className={btnPrimary}
            >
              <Printer className="h-4 w-4" aria-hidden="true" />
              <span>Cetak Daftar Kartu ({printableCount})</span>
            </button>
          </div>
        </div>
        <p className="mt-2.5 text-xs text-[#64748B]">
          Setiap kartu memuat QR Portal Wali Murid (<code>https://sigurubk-portal.pages.dev/a/...</code>), Kode Sekolah, NISN, dan PIN 6 digit. Aktifkan Pro Sync untuk menayangkan ringkasan ke portal online.
        </p>
      </Card>

      {visibleCards.length === 0 ? (
        <EmptyState
          icon={<KeyRound className="h-6 w-6" />}
          title="Belum Ada Siswa Aktif"
          description="Tambahkan siswa berstatus aktif terlebih dahulu untuk membuat Kartu Akses Wali Murid."
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 print:grid-cols-2 print:gap-3">
          {visibleCards.map((card) => {
            const hasCreds = Boolean(card.portalToken && card.accessPin && card.portalUrl);
            const qrSrc = qrMap[`${card.studentId}:${card.tokenVersion}`];
            const hiddenOnPrint =
              !hasCreds || (printSingleId !== null && printSingleId !== card.studentId);
            const isBusy = busyStudentId === card.studentId;
            return (
              <article
                key={card.studentId}
                className={`flex break-inside-avoid flex-col justify-between gap-3 rounded-xl border border-[#CBD5E1] bg-white p-4 shadow-2xs print:shadow-none ${
                  hiddenOnPrint ? 'print:hidden' : ''
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="border-b border-[#E2E8F0] pb-1.5">
                      <p className="text-[10px] font-bold tracking-wide text-[#0F766E] uppercase">
                        Kartu Akses Portal Wali Murid
                      </p>
                      <p className="truncate text-xs font-semibold text-[#0F172A]">
                        {card.schoolName || settings.school_name || 'Satuan Pendidikan'}
                      </p>
                    </div>

                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h3 className="text-sm font-bold text-[#0F172A]">{card.fullName}</h3>
                        <span className="print:hidden">
                          {!hasCreds ? (
                            <StatusBadge tone="neutral">Belum Dibuat</StatusBadge>
                          ) : card.isActive ? (
                            <StatusBadge tone="success">Aktif (v{card.tokenVersion})</StatusBadge>
                          ) : (
                            <StatusBadge tone="danger">Nonaktif</StatusBadge>
                          )}
                        </span>
                      </div>
                      <p className="text-xs font-medium text-[#334155]">Kelas {card.className}</p>
                    </div>

                    <dl className="grid grid-cols-3 gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2 text-[11px]">
                      <div>
                        <dt className="text-[#64748B]">Kode Sekolah</dt>
                        <dd className="font-mono font-bold text-[#0F172A]">{card.schoolCode}</dd>
                      </div>
                      <div>
                        <dt className="text-[#64748B]">NISN</dt>
                        <dd className="font-mono font-bold text-[#0F172A] tabular-nums">
                          {card.nisn || '-'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#64748B]">PIN 6 Digit</dt>
                        <dd className="font-mono font-bold tracking-wider text-[#0F766E] tabular-nums">
                          {card.accessPin ?? '------'}
                        </dd>
                      </div>
                    </dl>

                    {card.portalUrl && (
                      <p className="truncate font-mono text-[9px] text-[#64748B]" title={card.portalUrl}>
                        {card.portalUrl}
                      </p>
                    )}
                  </div>

                  <div className="flex h-24 w-24 shrink-0 items-center justify-center rounded-lg border border-[#E2E8F0] bg-white p-1">
                    {qrSrc ? (
                      <img
                        src={qrSrc}
                        alt={`QR Portal Wali ${card.fullName}`}
                        className="h-full w-full object-contain"
                      />
                    ) : (
                      <QrCode className="h-8 w-8 text-[#CBD5E1]" aria-hidden="true" />
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-[#E2E8F0] pt-2.5 print:hidden">
                  {!hasCreds ? (
                    <button
                      type="button"
                      disabled={batchGenerating}
                      onClick={() => void handleGenerateBatch([card.studentId])}
                      className={`${btnPrimary} px-3 py-1.5 text-xs`}
                    >
                      <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Generate Kartu</span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleCopyCard(card)}
                        className={`${btnSecondary} px-2.5 py-1 text-xs`}
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Salin</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handlePrintSingle(card.studentId)}
                        className={`${btnSecondary} px-2.5 py-1 text-xs`}
                      >
                        <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Cetak</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleToggleActive(card)}
                        className={`${btnSecondary} px-2.5 py-1 text-xs`}
                      >
                        {card.isActive ? (
                          <>
                            <ShieldOff className="h-3.5 w-3.5 text-amber-600" aria-hidden="true" />
                            <span>Nonaktifkan</span>
                          </>
                        ) : (
                          <>
                            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                            <span>Aktifkan</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleReset(card)}
                        className={`${btnSecondary} px-2.5 py-1 text-xs text-[#0F766E]`}
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${isBusy ? 'animate-spin' : ''}`} aria-hidden="true" />
                        <span>Reset PIN/Token</span>
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
