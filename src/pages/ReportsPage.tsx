import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Award,
  BarChart3,
  Clock,
  FileDown,
  Printer,
  Users,
} from 'lucide-react';
import {
  Card,
  SectionHeader,
  StatusBadge,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from '../components/ui';
import { aggregateLapelprog, calculateWorkload24Jp } from '../lib/bkLogic';
import { formatPercentId, getEffectiveRplStatus } from '../lib/calendar';
import { saveBinaryFile } from '../lib/files';
import type {
  BehaviorLog,
  CounselingRecord,
  GuestBookEntry,
  HomeVisit,
  RplDocument,
  SchoolSettings,
  Student,
} from '../types/models';

export function ReportsPage({
  settings,
  students,
  rplDocuments,
  counselingRecords,
  homeVisits,
  behaviorLogs,
  guestBook,
  academicYear,
  onChangeAcademicYear,
  notify,
}: {
  settings: SchoolSettings;
  students: Student[];
  rplDocuments: RplDocument[];
  counselingRecords: CounselingRecord[];
  homeVisits: HomeVisit[];
  behaviorLogs: BehaviorLog[];
  guestBook: GuestBookEntry[];
  academicYear: string;
  onChangeAcademicYear: (year: string) => void;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const activeStudentsCount = useMemo(
    () => students.filter((s) => s.status === 'Aktif').length,
    [students],
  );
  const [customStudentCount, setCustomStudentCount] = useState<string>('');
  const effectiveStudentCount =
    customStudentCount.trim() !== ''
      ? Math.max(0, Number(customStudentCount) || 0)
      : activeStudentsCount;

  const workload = useMemo(
    () => calculateWorkload24Jp(effectiveStudentCount),
    [effectiveStudentCount],
  );

  const [mode, setMode] = useState<'Bulanan' | 'Semesteran'>('Bulanan');
  const [monthKey, setMonthKey] = useState(() => new Date().toISOString().slice(0, 7));
  const [semester, setSemester] = useState<'Ganjil' | 'Genap'>('Ganjil');

  const report = useMemo(
    () =>
      aggregateLapelprog({
        mode,
        monthKey,
        academicYear,
        semester,
        rplDocuments,
        counselingRecords,
        homeVisits,
        behaviorLogs,
        guestBook,
      }),
    [
      mode,
      monthKey,
      academicYear,
      semester,
      rplDocuments,
      counselingRecords,
      homeVisits,
      behaviorLogs,
      guestBook,
    ],
  );

  const currentWeekStart = useMemo(() => {
    const d = new Date();
    const diff = d.getDate() - d.getDay() + (d.getDay() === 0 ? -6 : 1);
    const monday = new Date(d.setDate(diff));
    return monday.toISOString().slice(0, 10);
  }, []);

  const weeklyCounseling = useMemo(
    () => counselingRecords.filter((c) => c.session_date >= currentWeekStart).length,
    [counselingRecords, currentWeekStart],
  );
  const weeklyVisits = useMemo(
    () => homeVisits.filter((h) => h.visit_date >= currentWeekStart).length,
    [homeVisits, currentWeekStart],
  );
  const weeklyGuests = useMemo(
    () => guestBook.filter((g) => g.visit_date >= currentWeekStart).length,
    [guestBook, currentWeekStart],
  );

  async function handleExport(format: 'docx' | 'pdf') {
    const slug =
      mode === 'Bulanan'
        ? monthKey
        : `${academicYear.replace('/', '-')}_${semester}`;
    const { buildLapelprogDocxBytes, buildLapelprogPdfBytes } = await import('../lib/exporters');
    if (format === 'docx') {
      const bytes = await buildLapelprogDocxBytes(report, workload, settings);
      const saved = await saveBinaryFile(`Lapelprog_eKinerja_${slug}.docx`, bytes, {
        name: 'Microsoft Word Document',
        extensions: ['docx'],
      });
      if (saved) notify('success', 'Laporan Pelaksanaan Program (.docx) berhasil diekspor.');
    } else {
      const bytes = buildLapelprogPdfBytes(report, workload, settings);
      const saved = await saveBinaryFile(`Lapelprog_eKinerja_${slug}.pdf`, bytes, {
        name: 'Dokumen PDF',
        extensions: ['pdf'],
      });
      if (saved) notify('success', 'Laporan Pelaksanaan Program (.pdf) berhasil diekspor.');
    }
  }

  const realizedRplCount = useMemo(
    () => rplDocuments.filter((doc) => getEffectiveRplStatus(doc) === 'terlaksana').length,
    [rplDocuments],
  );
  const realizedRplPct = useMemo(
    () =>
      rplDocuments.length > 0
        ? formatPercentId(Math.round((realizedRplCount / rplDocuments.length) * 1000) / 10)
        : '0%',
    [realizedRplCount, rplDocuments.length],
  );

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Pelaporan, Statistik & Bukti Dukung e-Kinerja BKN"
        subtitle="Modul 7 — Kalkulator ekuivalensi beban kerja 24 JP (rasio 150 siswa) dan Lapelprog siap pengesahan Kepala Sekolah."
        actions={
          <>
            <button type="button" onClick={() => handleExport('docx')} className={btnSecondary}>
              <FileDown className="h-4 w-4" aria-hidden="true" />
              <span>Ekspor Lapelprog .DOCX</span>
            </button>
            <button type="button" onClick={() => handleExport('pdf')} className={btnPrimary}>
              <Printer className="h-4 w-4" aria-hidden="true" />
              <span>Ekspor Lapelprog .PDF</span>
            </button>
          </>
        }
      />

      {/* 7.1 Kalkulator Ekuivalensi 24 JP */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="p-5 lg:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[#0F172A]">
                7.1 Kalkulator Ekuivalensi Beban Kerja Guru BK (24 JP)
              </h2>
              <p className="mt-0.5 text-xs text-[#475569]">
                Mengacu rasio standar 150 peserta didik binaan = 24 Jam Pelajaran (JP) per minggu.
              </p>
            </div>
            <StatusBadge
              tone={
                workload.status === 'Memenuhi'
                  ? 'success'
                  : workload.status === 'Melebihi'
                    ? 'warning'
                    : 'teal'
              }
              icon={<Award className="h-3 w-3" />}
            >
              {workload.status} ({workload.equivalentJp} JP)
            </StatusBadge>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
              <div className="flex items-center justify-between text-xs text-[#475569]">
                <span>Siswa Binaan Aktif</span>
                <Users className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              </div>
              <p className="mt-1 text-2xl font-bold text-[#0F172A] tabular-nums">
                {workload.activeStudentsCount}
              </p>
              <p className="mt-1 text-[11px] text-[#64748B]">Data Siswa Tercatat: {activeStudentsCount} siswa</p>
            </div>

            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
              <div className="flex items-center justify-between text-xs text-[#475569]">
                <span>Ekuivalensi Jam Kerja</span>
                <Clock className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              </div>
              <p className="mt-1 text-2xl font-bold text-[#0F766E] tabular-nums">
                {workload.equivalentJp} JP
              </p>
              <p className="mt-1 text-[11px] text-[#64748B]">Target standar: 24 JP / minggu</p>
            </div>

            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
              <label htmlFor="custom-jp-students" className={labelCls}>
                Simulasi Jumlah Siswa Binaan
              </label>
              <input
                id="custom-jp-students"
                type="number"
                min={0}
                className={`${inputCls} tabular-nums`}
                placeholder={`Otomatis (${activeStudentsCount})`}
                value={customStudentCount}
                onChange={(e) => setCustomStudentCount(e.target.value)}
              />
              {customStudentCount !== '' && (
                <button
                  type="button"
                  onClick={() => setCustomStudentCount('')}
                  className="mt-1 text-[11px] font-semibold text-[#0F766E] hover:underline"
                >
                  Pakai jumlah siswa tercatat ({activeStudentsCount})
                </button>
              )}
            </div>
          </div>

          <div className="mt-4">
            <div className="mb-1 flex justify-between text-xs font-medium text-[#334155]">
              <span>Pemenuhan Rasio 150 Siswa</span>
              <span className="tabular-nums">{workload.fulfillmentPercent}%</span>
            </div>
            <div className="h-2.5 overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full rounded-full bg-[#0F766E] transition-all"
                style={{ width: `${Math.min(100, workload.fulfillmentPercent)}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-[#475569]">{workload.statusNote}</p>
          </div>
        </Card>

        <Card className="p-5">
          <h2 className="text-base font-semibold text-[#0F172A]">Rekap Layanan Pekan Ini</h2>
          <p className="mt-0.5 text-xs text-[#475569]">Mulai Senin ({currentWeekStart}):</p>
          <ul className="mt-4 space-y-2.5 text-sm">
            <li className="flex items-center justify-between rounded-lg bg-[#F8FAFC] px-3.5 py-2.5">
              <span className="text-[#334155]">Sesi Konseling / Mediasi</span>
              <strong className="text-[#0F766E] tabular-nums">{weeklyCounseling}</strong>
            </li>
            <li className="flex items-center justify-between rounded-lg bg-[#F8FAFC] px-3.5 py-2.5">
              <span className="text-[#334155]">Kunjungan Rumah (Home Visit)</span>
              <strong className="text-[#0F766E] tabular-nums">{weeklyVisits}</strong>
            </li>
            <li className="flex items-center justify-between rounded-lg bg-[#F8FAFC] px-3.5 py-2.5">
              <span className="text-[#334155]">Konsultasi Buku Tamu</span>
              <strong className="text-[#0F766E] tabular-nums">{weeklyGuests}</strong>
            </li>
            <li className="flex items-center justify-between rounded-lg bg-[#F8FAFC] px-3.5 py-2.5">
              <span className="text-[#334155]">RPL Terlaksana / Terprogram</span>
              <strong className="text-[#0F766E] tabular-nums">
                {realizedRplCount} / {rplDocuments.length} ({realizedRplPct})
              </strong>
            </li>
          </ul>
        </Card>
      </div>

      {/* 7.2 Lapelprog Bulanan & Semesteran */}
      <Card className="p-5">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-4 border-b border-[#E2E8F0] pb-4">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold text-[#0F172A]">
                7.2 Laporan Pelaksanaan Program (Lapelprog)
              </h2>
              <p className="text-xs text-[#475569]">
                Agregat otomatis dari RPL, Konseling, Home Visit, Buku Perilaku, dan Buku Tamu.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Mode periode laporan"
              className={`${inputCls} w-auto`}
              value={mode}
              onChange={(e) => setMode(e.target.value as 'Bulanan' | 'Semesteran')}
            >
              <option value="Bulanan">Laporan Bulanan</option>
              <option value="Semesteran">Laporan Semesteran</option>
            </select>

            {mode === 'Bulanan' ? (
              <input
                aria-label="Pilih bulan laporan"
                type="month"
                className={`${inputCls} w-auto`}
                value={monthKey}
                onChange={(e) => setMonthKey(e.target.value)}
              />
            ) : (
              <>
                <select
                  aria-label="Pilih semester"
                  className={`${inputCls} w-auto`}
                  value={semester}
                  onChange={(e) => setSemester(e.target.value as 'Ganjil' | 'Genap')}
                >
                  <option value="Ganjil">Semester Ganjil (Jul–Des)</option>
                  <option value="Genap">Semester Genap (Jan–Jun)</option>
                </select>
                <select
                  aria-label="Pilih tahun ajaran"
                  className={`${inputCls} w-auto`}
                  value={academicYear}
                  onChange={(e) => onChangeAcademicYear(e.target.value)}
                >
                  <option value="2025/2026">2025/2026</option>
                  <option value="2026/2027">2026/2027</option>
                  <option value="2027/2028">2027/2028</option>
                </select>
              </>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <div>
            <h3 className="mb-3 text-sm font-semibold text-[#0F172A]">
              Grafik Realisasi Layanan ({report.periodLabel})
            </h3>
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={report.categories} layout="vertical" margin={{ left: 10, right: 20 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis
                    type="category"
                    dataKey="serviceName"
                    width={185}
                    tick={{ fontSize: 10.5, fill: '#0F172A' }}
                  />
                  <Tooltip formatter={(val) => [`${val} kegiatan`, 'Realisasi']} />
                  <Bar dataKey="count" fill="#0F766E" radius={[0, 5, 5, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#0F172A]">Tabel Rekapitulasi Layanan</h3>
              <StatusBadge tone="teal">
                Total: <strong className="tabular-nums">{report.totalActivities}</strong> kegiatan
              </StatusBadge>
            </div>
            <div className="overflow-hidden rounded-lg border border-[#E2E8F0]">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]">
                  <tr>
                    <th className="px-3 py-2.5">Jenis Layanan</th>
                    <th className="px-3 py-2.5">Sumber Data</th>
                    <th className="px-3 py-2.5 text-right">Realisasi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {report.categories.map((cat) => (
                    <tr key={cat.serviceName} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-medium text-[#0F172A]">{cat.serviceName}</td>
                      <td className="px-3 py-2 text-[#64748B]">{cat.sourceModule}</td>
                      <td className="px-3 py-2 text-right font-bold text-[#0F766E] tabular-nums">
                        {cat.count}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}
