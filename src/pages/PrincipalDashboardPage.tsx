import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BookOpenCheck,
  Building2,
  ClipboardList,
  Printer,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { PrintLetterhead } from '../components/PrintLetterhead';
import {
  Card,
  EmptyState,
  SectionHeader,
  StatusBadge,
  btnPrimary,
  btnSecondary,
  inputCls,
} from '../components/ui';
import type { SqlExecutor } from '../db/client';
import { formatInvokeError } from '../lib/db';
import { getPrincipalDashboardSummary } from '../db/queries';
import { formatPercentId } from '../lib/calendar';
import type { PrincipalDashboardSummary, SchoolSettings } from '../types/models';

export function PrincipalDashboardPage({
  db,
  settings,
  academicYear,
  availableAcademicYears,
  notify,
}: {
  db: SqlExecutor;
  settings: SchoolSettings;
  academicYear: string;
  availableAcademicYears: string[];
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [selectedYear, setSelectedYear] = useState(academicYear);
  const [semester, setSemester] = useState<'ALL' | 'Ganjil' | 'Genap'>('ALL');
  const [summary, setSummary] = useState<PrincipalDashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setSelectedYear(academicYear);
  }, [academicYear]);

  const yearOptions = useMemo(() => {
    const set = new Set<string>([
      academicYear,
      settings.active_academic_year || '2025/2026',
      ...availableAcademicYears,
    ]);
    return Array.from(set).filter(Boolean).sort().reverse();
  }, [academicYear, settings.active_academic_year, availableAcademicYears]);

  async function loadSummary(yr = selectedYear, sem = semester) {
    setLoading(true);
    try {
      const res = await getPrincipalDashboardSummary(db, {
        academicYear: yr,
        semester: sem,
      });
      setSummary(res);
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal memuat ringkasan Dasbor Kepala Sekolah.'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSummary(selectedYear, semester);
  }, [db, selectedYear, semester]);

  const km = summary?.keyMetrics;
  const fu = summary?.followUpSummary;

  const counselorChartData = useMemo(
    () =>
      (summary?.counselorWorkloads ?? []).map((c) => ({
        name: c.counselorName.split(',')[0].slice(0, 18),
        siswa: c.assignedStudentsCount,
        layanan: c.journalServicesCount,
        rplTerlaksana: c.rplTerlaksana,
      })),
    [summary],
  );

  const gradeChartData = useMemo(
    () =>
      (summary?.gradeLevelStats ?? []).map((g) => ({
        tingkat: `Tingkat ${g.gradeLevel}`,
        siswa: g.studentsCount,
        layanan: g.servicesRealizedCount,
        earlyWarning: g.earlyWarningCount,
      })),
    [summary],
  );

  return (
    <div className="space-y-6">
      <div className="hidden print:block">
        <PrintLetterhead settings={settings} compact />
        <div className="mb-3 flex items-center justify-between text-xs">
          <div>
            <h1 className="text-sm font-bold uppercase text-[#0F172A]">
              REKAPITULASI EKSEKUTIF LAYANAN BK (DASBOR KEPALA SEKOLAH)
            </h1>
            <p className="text-[#475569]">
              Tahun Pelajaran {selectedYear} • Semester{' '}
              {semester === 'ALL' ? 'Ganjil & Genap (Satu Tahun)' : semester}
            </p>
          </div>
          <div className="text-right text-[#475569]">
            <p>Dicetak: {new Date().toLocaleDateString('id-ID')}</p>
            <p className="font-semibold text-[#0F766E]">Agregat Non-Rahasia</p>
          </div>
        </div>
      </div>

      <div className="print:hidden">
        <SectionHeader
          title="Dasbor Kepala Sekolah"
          subtitle={`Ringkasan eksekutif tingkat sekolah • ${settings.school_name} (${settings.education_level})`}
          actions={
            <>
              <select
                aria-label="Filter Tahun Pelajaran"
                className={`${inputCls} w-auto py-1.5 text-xs font-medium`}
                value={selectedYear}
                onChange={(e) => setSelectedYear(e.target.value)}
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    TA {y}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter Semester"
                className={`${inputCls} w-auto py-1.5 text-xs font-medium`}
                value={semester}
                onChange={(e) => setSemester(e.target.value as 'ALL' | 'Ganjil' | 'Genap')}
              >
                <option value="ALL">Semua Semester</option>
                <option value="Ganjil">Semester Ganjil</option>
                <option value="Genap">Semester Genap</option>
              </select>
              <button
                type="button"
                onClick={() => void loadSummary(selectedYear, semester)}
                className={`${btnSecondary} py-1.5 text-xs`}
                disabled={loading}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>Muat Ulang</span>
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className={`${btnPrimary} py-1.5 text-xs`}
              >
                <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Cetak Laporan Pimpinan</span>
              </button>
            </>
          }
        />
      </div>

      <div
        role="note"
        className="flex items-start gap-3 rounded-xl border border-[#99F6E4] bg-[#F0FDFA] px-4 py-3 text-xs text-[#0F766E]"
      >
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p className="leading-relaxed">
          <strong>Kepatuhan Asas Kerahasiaan BK:</strong> Dasbor ini hanya menyajikan statistik agregat tingkat sekolah dan status administratif layanan. Catatan sesi konseling individual, curhat kotak masalah, dan rincian jawaban asesmen per siswa tidak pernah diekspos.
        </p>
      </div>

      {loading && !summary ? (
        <Card className="p-8 text-center text-sm text-[#475569]">
          Menyusun ringkasan eksekutif tingkat sekolah...
        </Card>
      ) : !summary || !km ? (
        <EmptyState
          icon={<Building2 className="h-6 w-6" />}
          title="Data Eksekutif Belum Tersedia"
          description="Belum ada data siswa atau layanan pada periode yang dipilih."
        />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <Card className="p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#475569]">Total Siswa Aktif</span>
                <Users className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              </div>
              <p className="mt-2 text-2xl font-bold text-[#0F172A] tabular-nums">
                {km.totalActiveStudents}
              </p>
              <p className="mt-1 text-xs text-[#64748B] tabular-nums">
                Tersebar di {km.totalClasses} rombel aktif
              </p>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#475569]">Guru BK Aktif</span>
                <Building2 className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              </div>
              <p className="mt-2 text-2xl font-bold text-[#0F172A] tabular-nums">
                {km.activeCounselorsCount}
              </p>
              <p className="mt-1 text-xs text-[#64748B]">
                {km.unassignedClassesCount > 0 ? (
                  <span className="font-medium text-[#B45309]">
                    {km.unassignedClassesCount} rombel belum terbagi
                  </span>
                ) : (
                  'Semua rombel memiliki pengampu'
                )}
              </p>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#475569]">Layanan Terlaksana</span>
                <ClipboardList className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              </div>
              <p className="mt-2 text-2xl font-bold text-[#0F172A] tabular-nums">
                {km.totalServicesRealized}
              </p>
              <p className="mt-1 text-xs text-[#64748B]">
                Kegiatan layanan & konseling tercatat
              </p>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#475569]">Progres RPL Deep Learning</span>
                <BookOpenCheck className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              </div>
              <p className="mt-2 text-2xl font-bold text-[#0F172A] tabular-nums">
                {formatPercentId(km.rplCompletionPercent)}%
              </p>
              <p className="mt-1 text-xs text-[#64748B] tabular-nums">
                {km.rplTerlaksana}/{km.rplTotal} terlaksana • {km.rplTerjadwal} terjadwal
              </p>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#475569]">Pantauan Early Warning</span>
                <ShieldAlert className="h-4 w-4 text-[#DC2626]" aria-hidden="true" />
              </div>
              <p className="mt-2 text-2xl font-bold text-[#0F172A] tabular-nums">
                {km.earlyWarningStudentsCount}
              </p>
              <p className="mt-1 text-xs text-[#64748B] tabular-nums">
                Siswa pendampingan prioritas
                {(km.behaviorEarlyWarningCount ?? 0) > 0
                  ? ` (${km.behaviorEarlyWarningCount} absensi/poin)`
                  : ''}
              </p>
            </Card>
          </div>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            <Card className="p-5">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-[#0F172A]">
                    Perbandingan Beban & Realisasi Antar-Guru BK
                  </h2>
                  <p className="text-xs text-[#475569]">
                    Rasio ideal pendampingan Permendikbud 111/2014 adalah 1 : 150 siswa asuh.
                  </p>
                </div>
                <BarChart3 className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              </div>

              {counselorChartData.length > 0 && (
                <div className="mb-4 h-56 w-full print:hidden">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={counselorChartData} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#475569' }} />
                      <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Bar dataKey="siswa" name="Siswa Asuh" fill="#0F766E" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="layanan" name="Layanan Jurnal" fill="#2563EB" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="rplTerlaksana" name="RPL Terlaksana" fill="#059669" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] font-semibold text-[#475569]">
                      <th className="px-2.5 py-2">Guru BK</th>
                      <th className="px-2.5 py-2 text-right">Rombel</th>
                      <th className="px-2.5 py-2 text-right">Siswa Asuh</th>
                      <th className="px-2.5 py-2 text-right">RPL</th>
                      <th className="px-2.5 py-2 text-right">Jurnal</th>
                      <th className="px-2.5 py-2 text-right">Konseling</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {summary.counselorWorkloads.map((c) => {
                      const overRatio = c.assignedStudentsCount > c.idealRatioMaxStudents;
                      return (
                        <tr key={c.counselorId}>
                          <td className="px-2.5 py-2 font-medium text-[#0F172A]">
                            <div>{c.counselorName}</div>
                            <span className="text-[10px] text-[#64748B]">
                              {c.role === 'koordinator' ? 'Koordinator BK' : 'Guru BK'}
                            </span>
                          </td>
                          <td className="px-2.5 py-2 text-right tabular-nums">{c.assignedClassesCount}</td>
                          <td className="px-2.5 py-2 text-right tabular-nums">
                            <span className={overRatio ? 'font-semibold text-[#B45309]' : 'text-[#0F172A]'}>
                              {c.assignedStudentsCount}
                            </span>
                            <span className="text-[10px] text-[#64748B]">/{c.idealRatioMaxStudents}</span>
                          </td>
                          <td className="px-2.5 py-2 text-right tabular-nums">
                            {c.rplTerlaksana}/{c.rplTotal}
                          </td>
                          <td className="px-2.5 py-2 text-right tabular-nums">{c.journalServicesCount}</td>
                          <td className="px-2.5 py-2 text-right tabular-nums">{c.counselingSessionsCount}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card className="p-5">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-[#0F172A]">
                    Perbandingan Antar-Tingkat Kelas
                  </h2>
                  <p className="text-xs text-[#475569]">
                    Sebaran jumlah siswa, pantauan Early Warning, dan realisasi layanan per tingkat.
                  </p>
                </div>
                <Users className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              </div>

              {gradeChartData.length > 0 && (
                <div className="mb-4 h-56 w-full print:hidden">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={gradeChartData} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis dataKey="tingkat" tick={{ fontSize: 11, fill: '#475569' }} />
                      <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Bar dataKey="siswa" name="Siswa Aktif" fill="#0F766E" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="layanan" name="Layanan Terlaksana" fill="#2563EB" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="earlyWarning" name="Early Warning" fill="#DC2626" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] font-semibold text-[#475569]">
                      <th className="px-2.5 py-2">Tingkat</th>
                      <th className="px-2.5 py-2 text-right">Rombel</th>
                      <th className="px-2.5 py-2 text-right">Siswa</th>
                      <th className="px-2.5 py-2 text-right">Early Warning</th>
                      <th className="px-2.5 py-2 text-right">RPL</th>
                      <th className="px-2.5 py-2 text-right">Realisasi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {summary.gradeLevelStats.map((g) => (
                      <tr key={g.gradeLevel}>
                        <td className="px-2.5 py-2 font-semibold text-[#0F172A]">
                          Tingkat {g.gradeLevel}
                        </td>
                        <td className="px-2.5 py-2 text-right tabular-nums">{g.classesCount}</td>
                        <td className="px-2.5 py-2 text-right tabular-nums">{g.studentsCount}</td>
                        <td className="px-2.5 py-2 text-right tabular-nums">
                          {g.earlyWarningCount > 0 ? (
                            <span className="font-semibold text-[#DC2626]">{g.earlyWarningCount}</span>
                          ) : (
                            '0'
                          )}
                        </td>
                        <td className="px-2.5 py-2 text-right tabular-nums">
                          {g.rplTerlaksana}/{g.rplTotal}
                        </td>
                        <td className="px-2.5 py-2 text-right tabular-nums">
                          {g.servicesRealizedCount}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card className="p-5">
              <h2 className="mb-1 text-base font-semibold text-[#0F172A]">
                Distribusi 4 Bidang Layanan BK
              </h2>
              <p className="mb-4 text-xs text-[#475569]">
                Perbandingan cakupan bidang Pribadi, Sosial, Belajar, dan Karir dari RPL, Jurnal, dan AKPD.
              </p>
              <div className="h-52 w-full print:hidden">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={summary.domainDistribution} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="domain" tick={{ fontSize: 11, fill: '#475569' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="journalCount" name="Layanan Terlaksana" fill="#0F766E" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="rplCount" name="Rencana RPL" fill="#94A3B8" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="akpdAffectedStudents" name="Siswa Butuh AKPD" fill="#D97706" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {summary.domainDistribution.map((d) => (
                  <div key={d.domain} className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                    <p className="text-xs font-semibold text-[#0F172A]">{d.domain}</p>
                    <p className="mt-1 text-sm font-bold text-[#0F766E] tabular-nums">
                      {d.journalCount} <span className="text-[11px] font-normal text-[#64748B]">layanan</span>
                    </p>
                    <p className="text-[11px] text-[#475569] tabular-nums">
                      {d.rplCount} RPL • {d.akpdAffectedStudents} AKPD
                    </p>
                  </div>
                ))}
              </div>
            </Card>

            <Card className="p-5">
              <h2 className="mb-1 text-base font-semibold text-[#0F172A]">
                Distribusi 4 Komponen Layanan POP BK
              </h2>
              <p className="mb-4 text-xs text-[#475569]">
                Proporsi Layanan Dasar, Layanan Responsif, Perencanaan Individual, dan Dukungan Sistem.
              </p>
              <div className="h-52 w-full print:hidden">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={summary.componentDistribution}
                    layout="vertical"
                    margin={{ top: 4, right: 16, left: 24, bottom: 4 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis type="number" tick={{ fontSize: 11, fill: '#475569' }} />
                    <YAxis
                      type="category"
                      dataKey="component"
                      width={138}
                      tick={{ fontSize: 11, fill: '#0F172A' }}
                    />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="journalCount" name="Terlaksana" fill="#0F766E" radius={[0, 4, 4, 0]} />
                    <Bar dataKey="rplCount" name="Rencana RPL" fill="#CBD5E1" radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-3 space-y-2">
                {summary.componentDistribution.map((c) => (
                  <div
                    key={c.component}
                    className="flex items-center justify-between rounded-lg border border-[#E2E8F0] px-3 py-2 text-xs"
                  >
                    <span className="font-medium text-[#0F172A]">{c.component}</span>
                    <span className="tabular-nums text-[#475569]">
                      <strong className="text-[#0F766E]">{c.journalCount}</strong> terlaksana • {c.rplCount} RPL
                    </span>
                  </div>
                ))}
              </div>
            </Card>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <Card className="p-5 lg:col-span-2">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-[#0F172A]">
                    Tren Butir Asesmen AKPD Tertinggi Tingkat Sekolah
                  </h2>
                  <p className="text-xs text-[#475569]">
                    Top 8 topik kebutuhan siswa terbanyak secara agregat untuk dasar kebijakan program sekolah.
                  </p>
                </div>
                <StatusBadge tone="neutral">Agregat Sekolah</StatusBadge>
              </div>

              {summary.topAssessmentTrends.length === 0 ? (
                <EmptyState
                  icon={<ClipboardList className="h-6 w-6" />}
                  title="Belum Ada Data Tren Asesmen"
                  description="Tren butir kebutuhan akan muncul setelah siswa mengisi instrumen AKPD pada tahun pelajaran ini."
                />
              ) : (
                <div className="space-y-3">
                  {summary.topAssessmentTrends.map((item) => (
                    <div key={item.questionId} className="space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="font-mono font-semibold text-[#0F766E]">
                            #{item.itemNumber}
                          </span>
                          <span className="truncate font-medium text-[#0F172A]">{item.topic}</span>
                          <StatusBadge tone="neutral">{item.domain}</StatusBadge>
                          {item.isCritical && (
                            <StatusBadge tone="danger" icon={<AlertTriangle className="h-3 w-3" />}>
                              Kritis
                            </StatusBadge>
                          )}
                        </div>
                        <span className="shrink-0 font-semibold text-[#0F172A] tabular-nums">
                          {item.respondentCount} siswa ({formatPercentId(item.percentage)}%)
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-[#F1F5F9]">
                        <div
                          className={`h-full rounded-full ${
                            item.isCritical ? 'bg-[#DC2626]' : 'bg-[#0F766E]'
                          }`}
                          style={{ width: `${Math.min(100, Math.max(2, item.percentage))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card className="p-5">
              <h2 className="mb-1 text-base font-semibold text-[#0F172A]">
                Rekap Tindak Lanjut Kasus
              </h2>
              <p className="mb-4 text-xs text-[#475569]">
                Jumlah dokumen tindak lanjut administratif tanpa membuka isi rahasia konseli.
              </p>

              <div className="space-y-3">
                <div className="flex items-center justify-between rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
                  <span className="text-xs font-medium text-[#334155]">Kunjungan Rumah (Home Visit)</span>
                  <span className="text-lg font-bold text-[#0F172A] tabular-nums">
                    {fu?.homeVisitCount ?? 0}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
                  <span className="text-xs font-medium text-[#334155]">Konferensi Kasus</span>
                  <span className="text-lg font-bold text-[#0F172A] tabular-nums">
                    {fu?.caseConferenceCount ?? 0}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
                  <span className="text-xs font-medium text-[#334155]">Alih Tangan Kasus (Referral)</span>
                  <span className="text-lg font-bold text-[#0F172A] tabular-nums">
                    {fu?.referralCount ?? 0}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
                  <span className="text-xs font-medium text-[#334155]">Informed Consent Konseli</span>
                  <span className="text-lg font-bold text-[#0F172A] tabular-nums">
                    {fu?.informedConsentCount ?? 0}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-xl border border-[#99F6E4] bg-[#F0FDFA] px-4 py-3">
                  <span className="text-xs font-semibold text-[#0F766E]">Total Tindak Lanjut Tercatat</span>
                  <span className="text-lg font-bold text-[#0F766E] tabular-nums">
                    {fu?.totalFollowUps ?? 0}
                  </span>
                </div>
              </div>
            </Card>
          </div>

          <div className="hidden grid-cols-2 gap-8 pt-8 text-xs text-[#0F172A] print:grid">
            <div>
              <p>Mengetahui,</p>
              <p className="font-semibold">Kepala Sekolah</p>
              <div className="h-16" />
              <p className="font-bold underline">{summary.principalName || '_________________________'}</p>
              {summary.principalNip && <p className="tabular-nums">NIP. {summary.principalNip}</p>}
            </div>
            <div>
              <p>{settings.address ? settings.address.split(',')[0] : 'Sekolah'}, {new Date().toLocaleDateString('id-ID')}</p>
              <p className="font-semibold">Koordinator Bimbingan & Konseling</p>
              <div className="h-16" />
              <p className="font-bold underline">{summary.coordinatorName || settings.counselor_name || '_________________________'}</p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
