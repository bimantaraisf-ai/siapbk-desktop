import { useEffect, useMemo, useState } from 'react';
import { FileDown, Printer } from 'lucide-react';
import { Card, Modal, StatusBadge, btnPrimary, btnSecondary, inputCls, labelCls } from './ui';
import { PrintLetterhead } from './PrintLetterhead';
import type { SqlExecutor } from '../db/client';
import { getServiceActivityReport } from '../db/queries';
import { aggregateServiceActivityReport } from '../lib/bkLogic';
import { saveBinaryFile } from '../lib/files';
import type {
  BkJournalEntry,
  CounselingRecord,
  RplDocument,
  SchoolSettings,
  ServiceActivityBucket,
  ServiceActivityReport,
  Student,
} from '../types/models';

export function BkServiceReportPanel({
  db,
  settings,
  journals,
  rplDocuments,
  counselingRecords,
  students,
  academicYear,
  onChangeAcademicYear,
  notify,
}: {
  db: SqlExecutor;
  settings: SchoolSettings;
  journals: BkJournalEntry[];
  rplDocuments: RplDocument[];
  counselingRecords: CounselingRecord[];
  students: Student[];
  academicYear: string;
  onChangeAcademicYear: (year: string) => void;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [mode, setMode] = useState<'Bulanan' | 'Semester Ganjil' | 'Semester Genap' | 'Tahun Pelajaran'>('Bulanan');
  const [monthKey, setMonthKey] = useState(() => new Date().toISOString().slice(0, 7));
  const [kendala, setKendala] = useState('');
  const [solusi, setSolusi] = useState('');
  const [targetOverrides, setTargetOverrides] = useState<Record<string, number>>({});
  const [printOpen, setPrintOpen] = useState(false);

  const fallbackReport = useMemo(
    () =>
      aggregateServiceActivityReport({
        mode,
        monthKey,
        academicYear,
        journals,
        rplDocuments,
        counselingRecords,
        students,
      }),
    [mode, monthKey, academicYear, journals, rplDocuments, counselingRecords, students],
  );
  const [backendReport, setBackendReport] = useState<ServiceActivityReport | null>(null);

  useEffect(() => {
    let active = true;
    void getServiceActivityReport(db, { mode, monthKey, academicYear })
      .then((res) => {
        if (active) setBackendReport(res);
      })
      .catch(() => {
        if (active) setBackendReport(null);
      });
    return () => {
      active = false;
    };
  }, [db, mode, monthKey, academicYear, journals.length, rplDocuments.length, counselingRecords.length]);

  const baseReport = backendReport ?? fallbackReport;

  const effectiveReport: ServiceActivityReport = useMemo(() => {
    const applyTargets = (rows: ServiceActivityBucket[], prefix: string): ServiceActivityBucket[] =>
      rows.map((row) => {
        const key = `${prefix}:${row.key}`;
        const target = targetOverrides[key] ?? row.target;
        const pct =
          target > 0
            ? Math.round((row.realisasi / target) * 1000) / 10
            : row.realisasi > 0
              ? 100
              : 0;
        return { ...row, target, persentase: pct };
      });
    const byBidang = applyTargets(baseReport.byBidang, 'bidang');
    const byKomponen = applyTargets(baseReport.byKomponen, 'komponen');
    const totalTarget = byBidang.reduce((s, b) => s + b.target, 0);
    const totalRealisasi = baseReport.totalRealisasi;
    const overallPersentase =
      totalTarget > 0
        ? Math.round((totalRealisasi / totalTarget) * 1000) / 10
        : totalRealisasi > 0
          ? 100
          : 0;
    return {
      ...baseReport,
      totalTarget,
      overallPersentase,
      byBidang,
      byKomponen,
    };
  }, [baseReport, targetOverrides]);

  async function handleExport(format: 'docx' | 'pdf') {
    const slug = mode === 'Bulanan' ? monthKey : `${academicYear.replace('/', '-')}_${mode.replace(/\s+/g, '_')}`;
    const { buildServiceReportDocxBytes, buildServiceReportPdfBytes } = await import('../lib/exporters');
    if (format === 'docx') {
      const bytes = await buildServiceReportDocxBytes(effectiveReport, { kendala, solusi }, settings);
      const saved = await saveBinaryFile(`Laporan_Kegiatan_BK_${slug}.docx`, bytes, {
        name: 'Microsoft Word Document',
        extensions: ['docx'],
      });
      if (saved) notify('success', 'Laporan Kegiatan Pelayanan BK (.docx) berhasil diekspor.');
    } else {
      const bytes = buildServiceReportPdfBytes(effectiveReport, { kendala, solusi }, settings);
      const saved = await saveBinaryFile(`Laporan_Kegiatan_BK_${slug}.pdf`, bytes, {
        name: 'Dokumen PDF',
        extensions: ['pdf'],
      });
      if (saved) notify('success', 'Laporan Kegiatan Pelayanan BK (.pdf) berhasil diekspor.');
    }
  }

  const renderBucketTable = (title: string, rows: ServiceActivityBucket[], prefix: string) => (
    <Card className="overflow-hidden">
      <div className="border-b border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
        <h3 className="text-sm font-semibold text-[#0F172A]">{title}</h3>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="border-b border-[#E2E8F0] bg-white text-[#475569]">
            <tr>
              <th className="px-4 py-2.5">Kategori</th>
              <th className="px-3 py-2.5 text-right">Target</th>
              <th className="px-3 py-2.5 text-right">Realisasi</th>
              <th className="px-3 py-2.5 text-right">Siswa L</th>
              <th className="px-3 py-2.5 text-right">Siswa P</th>
              <th className="px-3 py-2.5 text-right">Total</th>
              <th className="px-4 py-2.5 text-right">Ketercapaian</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E2E8F0]">
            {rows.map((b) => {
              const overrideKey = `${prefix}:${b.key}`;
              return (
                <tr key={b.key} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5 font-medium text-[#0F172A]">{b.label}</td>
                  <td className="px-3 py-2.5 text-right">
                    <input
                      type="number"
                      min={0}
                      aria-label={`Target ${b.label}`}
                      className="w-16 rounded border border-[#CBD5E1] bg-white px-2 py-1 text-right text-xs tabular-nums"
                      value={b.target}
                      onChange={(e) =>
                        setTargetOverrides((prev) => ({
                          ...prev,
                          [overrideKey]: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                    />
                  </td>
                  <td className="px-3 py-2.5 text-right font-semibold text-[#0F766E] tabular-nums">
                    {b.realisasi}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{b.siswaLaki}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{b.siswaPerempuan}</td>
                  <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{b.siswaTotal}</td>
                  <td className="px-4 py-2.5 text-right">
                    <span className="inline-flex items-center gap-2">
                      <span className="h-1.5 w-14 overflow-hidden rounded-full bg-slate-200">
                        <span
                          className="block h-full rounded-full bg-[#0F766E]"
                          style={{ width: `${Math.min(100, b.persentase)}%` }}
                        />
                      </span>
                      <strong className="tabular-nums text-[#0F172A]">{b.persentase}%</strong>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A]">
              Laporan Kegiatan Pelayanan BK (Rekapitulasi Otomatis)
            </h2>
            <p className="text-xs text-[#475569]">
              Agregasi Jurnal BK & layanan per 4 Bidang dan 4 Komponen Layanan lengkap dengan jumlah siswa terlayani (L/P/Total).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Periode rekapitulasi pelayanan"
              className={`${inputCls} w-auto`}
              value={mode}
              onChange={(e) => {
                setMode(e.target.value as typeof mode);
                setTargetOverrides({});
              }}
            >
              <option value="Bulanan">Bulanan</option>
              <option value="Semester Ganjil">Semester Ganjil</option>
              <option value="Semester Genap">Semester Genap</option>
              <option value="Tahun Pelajaran">Tahun Pelajaran</option>
            </select>
            {mode === 'Bulanan' ? (
              <input
                type="month"
                aria-label="Pilih bulan rekap"
                className={`${inputCls} w-auto`}
                value={monthKey}
                onChange={(e) => setMonthKey(e.target.value)}
              />
            ) : (
              <select
                aria-label="Pilih tahun pelajaran"
                className={`${inputCls} w-auto`}
                value={academicYear}
                onChange={(e) => onChangeAcademicYear(e.target.value)}
              >
                <option value="2025/2026">2025/2026</option>
                <option value="2026/2027">2026/2027</option>
                <option value="2027/2028">2027/2028</option>
              </select>
            )}
            <button type="button" onClick={() => setPrintOpen(true)} className={btnSecondary}>
              <Printer className="h-4 w-4" aria-hidden="true" />
              <span>Pratinjau Cetak</span>
            </button>
            <button type="button" onClick={() => void handleExport('docx')} className={btnSecondary}>
              <FileDown className="h-4 w-4" aria-hidden="true" />
              <span>.DOCX</span>
            </button>
            <button type="button" onClick={() => void handleExport('pdf')} className={btnPrimary}>
              <FileDown className="h-4 w-4" aria-hidden="true" />
              <span>.PDF</span>
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 border-t border-[#E2E8F0] pt-4 sm:grid-cols-4">
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
            <p className="text-[11px] text-[#64748B]">Periode Laporan</p>
            <p className="mt-0.5 text-sm font-bold text-[#0F172A]">{effectiveReport.periodLabel}</p>
          </div>
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
            <p className="text-[11px] text-[#64748B]">Realisasi vs Target</p>
            <p className="mt-0.5 text-sm font-bold text-[#0F766E] tabular-nums">
              {effectiveReport.totalRealisasi} / {effectiveReport.totalTarget} layanan
            </p>
          </div>
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
            <p className="text-[11px] text-[#64748B]">Siswa Terlayani (L / P)</p>
            <p className="mt-0.5 text-sm font-bold text-[#0F172A] tabular-nums">
              {effectiveReport.totalSiswa} ({effectiveReport.totalSiswaLaki}L / {effectiveReport.totalSiswaPerempuan}P)
            </p>
          </div>
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
            <p className="text-[11px] text-[#64748B]">Ketercapaian</p>
            <div className="mt-0.5">
              <StatusBadge tone={effectiveReport.overallPersentase >= 75 ? 'success' : 'teal'}>
                {effectiveReport.overallPersentase}%
              </StatusBadge>
            </div>
          </div>
        </div>
      </Card>

      {renderBucketTable('1. Rekapitulasi per 4 Bidang Layanan', effectiveReport.byBidang, 'bidang')}
      {renderBucketTable('2. Rekapitulasi per 4 Komponen Layanan', effectiveReport.byKomponen, 'komponen')}

      <Card className="p-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="sr-kendala" className={labelCls}>Kendala Pelaksanaan</label>
            <textarea
              id="sr-kendala"
              rows={3}
              className={inputCls}
              placeholder="Misal: Keterbatasan jam tatap muka di kelas XII menjelang ujian praktik..."
              value={kendala}
              onChange={(e) => setKendala(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="sr-solusi" className={labelCls}>Solusi & Tindak Lanjut</label>
            <textarea
              id="sr-solusi"
              rows={3}
              className={inputCls}
              placeholder="Misal: Penjadwalan ulang melalui jam kolaborasi wali kelas dan layanan kelompok kecil..."
              value={solusi}
              onChange={(e) => setSolusi(e.target.value)}
            />
          </div>
        </div>
      </Card>

      <Modal
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        title="Pratinjau Cetak — Laporan Kegiatan Pelayanan BK"
        maxWidthClass="max-w-4xl"
      >
        <div className="space-y-4">
          <div className="flex justify-end print:hidden">
            <button type="button" onClick={() => window.print()} className={btnPrimary}>
              <Printer className="h-4 w-4" aria-hidden="true" />
              <span>Cetak Langsung</span>
            </button>
          </div>
          <article className="rounded-xl border border-[#CBD5E1] bg-white p-6 text-xs text-[#0F172A] print:border-0 print:p-0">
            <PrintLetterhead settings={settings} compact />
            <div className="mb-3 text-center">
              <h1 className="text-sm font-bold uppercase underline">LAPORAN KEGIATAN PELAYANAN BIMBINGAN DAN KONSELING</h1>
              <p className="text-[11px] text-[#475569]">Periode: {effectiveReport.periodLabel}</p>
            </div>
            <p className="mb-1.5 text-xs font-bold">A. Rekapitulasi 4 Bidang Layanan</p>
            <table className="mb-4 w-full border-collapse border border-[#334155] text-[11px]">
              <thead className="bg-[#F8FAFC]">
                <tr>
                  <th className="border border-[#334155] p-1.5 text-left">Bidang Layanan</th>
                  <th className="border border-[#334155] p-1.5 text-right">Target</th>
                  <th className="border border-[#334155] p-1.5 text-right">Realisasi</th>
                  <th className="border border-[#334155] p-1.5 text-right">Siswa (L/P/Total)</th>
                  <th className="border border-[#334155] p-1.5 text-right">Capaian</th>
                </tr>
              </thead>
              <tbody>
                {effectiveReport.byBidang.map((b) => (
                  <tr key={b.key}>
                    <td className="border border-[#334155] p-1.5 font-medium">{b.label}</td>
                    <td className="border border-[#334155] p-1.5 text-right tabular-nums">{b.target}</td>
                    <td className="border border-[#334155] p-1.5 text-right tabular-nums">{b.realisasi}</td>
                    <td className="border border-[#334155] p-1.5 text-right tabular-nums">{b.siswaLaki}/{b.siswaPerempuan}/{b.siswaTotal}</td>
                    <td className="border border-[#334155] p-1.5 text-right tabular-nums">{b.persentase}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mb-1.5 text-xs font-bold">B. Rekapitulasi 4 Komponen Layanan</p>
            <table className="w-full border-collapse border border-[#334155] text-[11px]">
              <thead className="bg-[#F8FAFC]">
                <tr>
                  <th className="border border-[#334155] p-1.5 text-left">Komponen Layanan</th>
                  <th className="border border-[#334155] p-1.5 text-right">Target</th>
                  <th className="border border-[#334155] p-1.5 text-right">Realisasi</th>
                  <th className="border border-[#334155] p-1.5 text-right">Siswa (L/P/Total)</th>
                  <th className="border border-[#334155] p-1.5 text-right">Capaian</th>
                </tr>
              </thead>
              <tbody>
                {effectiveReport.byKomponen.map((b) => (
                  <tr key={b.key}>
                    <td className="border border-[#334155] p-1.5 font-medium">{b.label}</td>
                    <td className="border border-[#334155] p-1.5 text-right tabular-nums">{b.target}</td>
                    <td className="border border-[#334155] p-1.5 text-right tabular-nums">{b.realisasi}</td>
                    <td className="border border-[#334155] p-1.5 text-right tabular-nums">{b.siswaLaki}/{b.siswaPerempuan}/{b.siswaTotal}</td>
                    <td className="border border-[#334155] p-1.5 text-right tabular-nums">{b.persentase}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </article>
        </div>
      </Modal>
    </div>
  );
}
