import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart2,
  BookOpen,
  CalendarPlus,
  ChevronDown,
  ChevronUp,
  FilePlus2,
  Flag,
  Grid,
  PieChart as PieChartIcon,
  Radar as RadarIcon,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Legend,
  Pie,
  PieChart,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { type ServiceDomain } from '../data/bkInstruments';
import {
  formatAkpdAffectedLabel,
  formatAkpdPopWeightLabel,
  formatIdPercent,
  normalizeInterventionStatus,
  type AkpdDashboardAnalysis,
  type AkpdStudentPriorityLevel,
  type AkpdTopicRank,
} from '../lib/bkLogic';
import type { Student } from '../types/models';
import { Card, StatusBadge, btnSecondary, inputCls } from './ui';

export type AkpdDiagramTab = 'top10' | 'popbk' | 'classes' | 'heatmap' | 'students';

const DOMAIN_COLORS: Record<ServiceDomain, string> = {
  Pribadi: '#0F766E',
  Sosial: '#2563EB',
  Belajar: '#D97706',
  Karier: '#7C3AED',
};

const DOMAIN_BADGE_CLASSES: Record<ServiceDomain, string> = {
  Pribadi: 'border-[#99F6E4] bg-[#F0FDFA] text-[#0F766E]',
  Sosial: 'border-[#CBD5E1] bg-[#F8FAFC] text-[#334155]',
  Belajar: 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]',
  Karier: 'border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]',
};

const PRIORITY_COLORS: Record<AkpdStudentPriorityLevel, string> = {
  Tinggi: '#DC2626',
  Sedang: '#D97706',
  Rendah: '#0F766E',
};

function wrapLabelLines(text: string, maxCharsPerLine = 38, maxLines = 3): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const word of words) {
    const candidate = cur ? `${cur} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      cur = candidate;
    } else {
      if (cur) lines.push(cur);
      cur = word;
      if (lines.length >= maxLines - 1) break;
    }
  }
  const consumedWords = lines.join(' ').split(/\s+/).filter(Boolean).length;
  const remaining = words.slice(consumedWords).join(' ');
  if (remaining) {
    lines.push(remaining);
  } else if (cur && !lines.includes(cur)) {
    lines.push(cur);
  }
  return lines.slice(0, maxLines);
}

function WrappedYAxisTick(props: {
  x?: number | string;
  y?: number | string;
  payload?: { value?: string };
}) {
  const x = Number(props.x ?? 0);
  const y = Number(props.y ?? 0);
  const label = String(props.payload?.value ?? '');
  const lines = wrapLabelLines(label, 42, 3);
  const lineHeight = 13;
  const startDy = -((lines.length - 1) * lineHeight) / 2 + 3;

  return (
    <g transform={`translate(${x},${y})`}>
      <text x={-6} y={0} textAnchor="end" fill="currentColor" fontSize={11} fontWeight={500}>
        {lines.map((line, idx) => (
          <tspan key={idx} x={-6} dy={idx === 0 ? startDy : lineHeight}>
            {line}
          </tspan>
        ))}
      </text>
    </g>
  );
}

function getHeatmapCellTone(percent: number): string {
  if (percent <= 0) return 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]';
  if (percent >= 60) return 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA] font-semibold';
  if (percent >= 35) return 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A] font-semibold';
  return 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0]';
}

export function AkpdDiagramsPanel({
  dashboard,
  packageLabel,
  scopeLabel,
  targetRplCount,
  onChangeTargetRplCount,
  selectedClassForRpl,
  busyStudentId,
  onCreateRplFromTopic,
  onOpenStudent,
  onToggleStudentPriority,
  onScheduleCounseling,
}: {
  dashboard: AkpdDashboardAnalysis;
  packageLabel: string;
  scopeLabel: string;
  targetRplCount: number;
  onChangeTargetRplCount: (next: number) => void;
  selectedClassForRpl: string;
  busyStudentId: number | null;
  onCreateRplFromTopic: (topic: AkpdTopicRank, targetClass: string) => void;
  onOpenStudent: (studentId: number) => void;
  onToggleStudentPriority: (student: Student) => Promise<void>;
  onScheduleCounseling: (student: Student, note: string) => void;
}) {
  const [activeDiagram, setActiveDiagram] = useState<AkpdDiagramTab>('top10');
  const [guideOpen, setGuideOpen] = useState(true);
  const [classChartStyle, setClassChartStyle] = useState<'grouped' | 'radar'>('grouped');
  const [heatmapMode, setHeatmapMode] = useState<'domains' | 'topics'>('domains');
  const [studentPriorityFilter, setStudentPriorityFilter] = useState<
    'ALL' | AkpdStudentPriorityLevel
  >('ALL');

  const { respondentCount, totalYesCount, domainBreakdown, top10Topics, classProfiles } = dashboard;

  const dominantDomain = useMemo(() => {
    const sorted = domainBreakdown
      .slice()
      .sort((a, b) => b.relativeWeight - a.relativeWeight || b.totalChecked - a.totalChecked);
    return sorted[0] ?? domainBreakdown[0];
  }, [domainBreakdown]);

  const topPriorityItem = top10Topics[0] ?? null;

  const top10ChartData = useMemo(
    () =>
      top10Topics.map((item) => ({
        ...item,
        fullLabel: `#${item.itemNumber} ${item.statement}`,
        rightLabel: `${item.count}/${respondentCount} siswa (${formatIdPercent(item.percentage)})`,
        fill: DOMAIN_COLORS[item.domain],
      })),
    [top10Topics, respondentCount],
  );

  const radarChartData = useMemo(() => {
    return (['Pribadi', 'Sosial', 'Belajar', 'Karier'] as ServiceDomain[]).map((domain) => {
      const entry: Record<string, string | number> = { domain };
      for (const cls of classProfiles) {
        entry[cls.className] = cls.domains[domain].avgItems;
        entry[`${cls.className}__count`] = cls.domains[domain].affectedCount;
        entry[`${cls.className}__n`] = cls.respondentCount;
        entry[`${cls.className}__pct`] = cls.domains[domain].affectedPercent;
      }
      return entry;
    });
  }, [classProfiles]);

  const filteredStudentRankings = useMemo(() => {
    if (studentPriorityFilter === 'ALL') return dashboard.studentRankings;
    return dashboard.studentRankings.filter((r) => r.priorityLevel === studentPriorityFilter);
  }, [dashboard.studentRankings, studentPriorityFilter]);

  const studentChartData = useMemo(
    () =>
      filteredStudentRankings.slice(0, 15).map((r) => ({
        studentId: r.student.id,
        shortName: `${r.student.full_name} (${r.student.class_name})`,
        fullName: r.student.full_name,
        className: r.student.class_name,
        checkedCount: r.checkedCount,
        totalQuestions: r.totalQuestions,
        percentage: r.percentage,
        criticalCount: r.criticalCount,
        priorityLevel: r.priorityLevel,
        topDomainsLabel: r.topDomains.join(', ') || '-',
        barLabel: `${r.checkedCount}/${r.totalQuestions} butir (${formatIdPercent(r.percentage)})`,
        fill: PRIORITY_COLORS[r.priorityLevel],
      })),
    [filteredStudentRankings],
  );

  const highCount = useMemo(
    () => dashboard.studentRankings.filter((r) => r.priorityLevel === 'Tinggi').length,
    [dashboard.studentRankings],
  );
  const medCount = useMemo(
    () => dashboard.studentRankings.filter((r) => r.priorityLevel === 'Sedang').length,
    [dashboard.studentRankings],
  );

  const classColors = ['#0F766E', '#2563EB', '#D97706', '#7C3AED', '#DC2626', '#059669'];

  return (
    <div className="space-y-4">
      {/* 1. Kotak Edukasi / Accordion: Cara Membaca */}
      <Card className="border-[#99F6E4] bg-[#F0FDFA] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-bold text-[#0F172A]">
                Cara Membaca: Bobot Relatif POP BK vs. Proporsi Siswa Terdampak
              </h2>
              <p className="text-xs text-[#475569]">
                Pahami perbedaan dua persentase agar pembagian program tahunan (Prota/Promes) dan prioritas konseling siswa tidak tertukar.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setGuideOpen((v) => !v)}
            className={`${btnSecondary} px-2.5 py-1 text-xs`}
            aria-expanded={guideOpen}
          >
            {guideOpen ? (
              <>
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sembunyikan</span>
              </>
            ) : (
              <>
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Lihat Penjelasan</span>
              </>
            )}
          </button>
        </div>

        {guideOpen && (
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-lg border border-[#E2E8F0] bg-white p-3 text-xs text-[#334155]">
              <p className="font-bold text-[#0F766E]">
                1. Bobot Relatif POP BK (Total 4 Bidang Selalu 100%)
              </p>
              <p className="mt-1 leading-relaxed text-[#475569]">
                Rumus: <strong>(Jumlah jawaban &ldquo;Ya&rdquo; di Bidang X ÷ Total seluruh jawaban &ldquo;Ya&rdquo;) × 100%</strong>.
                Tujuannya untuk menentukan <strong>pembagian jatah/porsi program tahunan</strong> antar bidang,{' '}
                <strong>BUKAN</strong> persentase siswa yang bermasalah.
              </p>
              <p className="mt-2 rounded bg-[#F8FAFC] px-2.5 py-1.5 text-[11px] font-medium text-[#0F172A]">
                Data {scopeLabel}:{' '}
                {totalYesCount > 0 && dominantDomain
                  ? `Bidang ${dominantDomain.domain} = ${formatAkpdPopWeightLabel(
                      dominantDomain.totalChecked,
                      totalYesCount,
                      {
                        relativeWeight: dominantDomain.relativeWeight,
                        suggestedRpl: dominantDomain.suggestedRpl,
                        targetRplCount,
                      },
                    )}.`
                  : 'Belum ada jawaban siswa pada filter aktif.'}
              </p>
            </div>

            <div className="rounded-lg border border-[#E2E8F0] bg-white p-3 text-xs text-[#334155]">
              <p className="flex items-center gap-1.5 font-bold text-[#0F172A]">
                <span className="h-2 w-2 rounded-full bg-[#2563EB]" aria-hidden="true" />
                2. Proporsi Siswa Terdampak (Prioritas Intervensi Siswa / Kelas)
              </p>
              <p className="mt-1 leading-relaxed text-[#475569]">
                Rumus: <strong>(Jumlah siswa yang menjawab &ldquo;Ya&rdquo; ÷ Total responden N) × 100%</strong>.
                Nilainya bisa tinggi di banyak bidang sekaligus karena satu siswa dapat memilih beberapa butir dari berbagai bidang. Tujuannya untuk{' '}
                <strong>menentukan prioritas layanan & konseling</strong>.
              </p>
              <p className="mt-2 rounded bg-[#F8FAFC] px-2.5 py-1.5 text-[11px] font-medium text-[#0F172A]">
                Data {scopeLabel}:{' '}
                {respondentCount > 0 && topPriorityItem
                  ? `Butir #${topPriorityItem.itemNumber} dipilih ${formatAkpdAffectedLabel(
                      topPriorityItem.count,
                      respondentCount,
                      topPriorityItem.percentage,
                    )}.`
                  : 'Belum ada responden siswa pada filter aktif.'}
              </p>
            </div>
          </div>
        )}
      </Card>

      {/* 2. Ringkasan 4 Bidang BK (Wajib Angka + Persentase) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {domainBreakdown.map((d) => (
          <Card key={d.domain} className="p-4">
            <div className="flex items-center justify-between gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-bold ${DOMAIN_BADGE_CLASSES[d.domain]}`}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: DOMAIN_COLORS[d.domain] }}
                  aria-hidden="true"
                />
                Bidang {d.domain}
              </span>
              <span className="text-[11px] font-semibold text-[#64748B] tabular-nums">
                {String(d.avgItemsPerStudent).replace('.', ',')} butir/siswa
              </span>
            </div>

            <div className="mt-3 space-y-2 text-xs">
              <div>
                <p className="text-[11px] text-[#64748B]">Bobot Relatif POP BK</p>
                <p className="font-bold text-[#0F766E] tabular-nums">
                  {d.totalChecked} / {totalYesCount} pilihan ({formatIdPercent(d.relativeWeight)})
                </p>
                <p className="text-[11px] font-medium text-[#475569] tabular-nums">
                  Saran alokasi: {d.suggestedRpl} dari {targetRplCount} RPL
                </p>
              </div>
              <div className="border-t border-[#E2E8F0] pt-2">
                <p className="text-[11px] text-[#64748B]">Proporsi Siswa Terdampak</p>
                <p className="font-bold text-[#0F172A] tabular-nums">
                  {formatAkpdAffectedLabel(
                    d.affectedStudentsCount,
                    respondentCount,
                    d.affectedStudentsPercent,
                  )}
                </p>
              </div>
            </div>
          </Card>
        ))}
      </div>

      {/* 3. Pemilih Variasi Diagram + Kontainer Diagram */}
      <Card className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] pb-4">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Variasi diagram AKPD">
            {[
              { key: 'top10' as AkpdDiagramTab, label: '1. Top 10 Masalah', icon: BarChart2 },
              { key: 'popbk' as AkpdDiagramTab, label: '2. Porsi POP BK & RPL', icon: PieChartIcon },
              { key: 'classes' as AkpdDiagramTab, label: '3. Profil Antar Kelas', icon: RadarIcon },
              { key: 'heatmap' as AkpdDiagramTab, label: '4. Heatmap Matriks', icon: Grid },
              {
                key: 'students' as AkpdDiagramTab,
                label: `5. Peringkat Siswa (${dashboard.studentRankings.length})`,
                icon: Users,
              },
            ].map((item) => {
              const Icon = item.icon;
              const active = activeDiagram === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveDiagram(item.key)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                    active
                      ? 'border-[#0F766E] bg-[#0F766E] text-white'
                      : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#334155] hover:bg-slate-100'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          <span className="text-xs font-medium text-[#64748B]">
            {packageLabel} • {scopeLabel} • {respondentCount} responden
          </span>
        </div>

        {/* DIAGRAM 1: Horizontal Bar Chart Top 10 */}
        {activeDiagram === 'top10' && (
          <div className="mt-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[#0F172A]">
                  10 Masalah / Kebutuhan Siswa Teratas (Proporsi Siswa Terdampak)
                </h3>
                <p className="mt-0.5 text-xs text-[#475569]">
                  Mengukur berapa banyak siswa yang memilih setiap pernyataan (X / N siswa), diurutkan dari masalah yang paling banyak dialami.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 text-[11px]">
                {(['Pribadi', 'Sosial', 'Belajar', 'Karier'] as ServiceDomain[]).map((d) => (
                  <span key={d} className="inline-flex items-center gap-1 font-medium text-[#334155]">
                    <span
                      className="h-2.5 w-2.5 rounded-sm"
                      style={{ backgroundColor: DOMAIN_COLORS[d] }}
                    />
                    {d}
                  </span>
                ))}
              </div>
            </div>

            {respondentCount === 0 || top10ChartData.length === 0 ? (
              <p className="mt-6 rounded-lg border border-dashed border-[#E2E8F0] p-6 text-center text-xs text-[#64748B]">
                Belum ada respons AKPD pada filter ini untuk ditampilkan pada diagram.
              </p>
            ) : (
              <div
                className="mt-4 w-full text-[#334155]"
                style={{ height: Math.max(360, top10ChartData.length * 56) }}
              >
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={top10ChartData}
                    layout="vertical"
                    margin={{ top: 8, right: 140, left: 10, bottom: 8 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#94A3B8" strokeOpacity={0.28} horizontal={false} />
                    <XAxis
                      type="number"
                      domain={[0, 100]}
                      unit="%"
                      tick={{ fontSize: 11, fill: 'currentColor' }}
                    />
                    <YAxis
                      type="category"
                      dataKey="fullLabel"
                      width={310}
                      interval={0}
                      tick={<WrappedYAxisTick />}
                    />
                    <Tooltip
                      content={({ active, payload }) => {
                        const row = payload?.[0]?.payload as (typeof top10ChartData)[number] | undefined;
                        if (!active || !row) return null;
                        return (
                          <div className="max-w-xs rounded-xl border border-[#E2E8F0] bg-white p-3 text-xs shadow-lg">
                            <p className="font-bold text-[#0F172A]">
                              #{row.itemNumber} • Bidang {row.domain}
                              {row.isCritical ? ' (Butir Krisis)' : ''}
                            </p>
                            <p className="mt-1 text-[#334155]">{row.statement}</p>
                            <p className="mt-2 font-semibold text-[#0F766E]">
                              Siswa Terdampak: {formatAkpdAffectedLabel(row.count, respondentCount, row.percentage)}
                            </p>
                            <p className="text-[#475569]">
                              Bobot Relatif POP BK: {formatAkpdPopWeightLabel(row.count, totalYesCount, {
                                relativeWeight: row.relativeWeight,
                              })}
                            </p>
                          </div>
                        );
                      }}
                    />
                    <Bar dataKey="percentage" radius={[0, 6, 6, 0]} barSize={22}>
                      {top10ChartData.map((entry) => (
                        <Cell key={entry.questionId} fill={entry.fill} />
                      ))}
                      <LabelList
                        dataKey="rightLabel"
                        position="right"
                        style={{ fontSize: 11, fontWeight: 600, fill: 'currentColor' }}
                      />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        )}

        {/* DIAGRAM 2: Donut + Stacked Horizontal Bar POP BK & Alokasi RPL */}
        {activeDiagram === 'popbk' && (
          <div className="mt-4 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[#0F172A]">
                  Komposisi Bobot Relatif POP BK & Saran Alokasi Program Tahunan
                </h3>
                <p className="mt-0.5 text-xs text-[#475569]">
                  Menunjukkan porsi 100% seluruh pilihan &ldquo;Ya&rdquo; per bidang untuk membagi target jumlah RPL dalam satu tahun ajaran.
                </p>
              </div>

              <label className="flex items-center gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs font-semibold text-[#0F172A]">
                <span>Target Jumlah RPL/Tahun:</span>
                <input
                  type="number"
                  min={4}
                  max={200}
                  value={targetRplCount}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    onChangeTargetRplCount(Number.isFinite(val) ? Math.max(1, Math.min(200, val)) : 24);
                  }}
                  aria-label="Target Jumlah RPL per Tahun"
                  className={`${inputCls} w-20 py-1 text-center font-bold tabular-nums`}
                />
              </label>
            </div>

            {totalYesCount === 0 ? (
              <p className="rounded-lg border border-dashed border-[#E2E8F0] p-6 text-center text-xs text-[#64748B]">
                Belum ada pilihan jawaban &ldquo;Ya&rdquo; pada filter aktif untuk menghitung porsi POP BK.
              </p>
            ) : (
              <>
                {/* Stacked Horizontal 100% Bar */}
                <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                  <p className="mb-2 text-xs font-semibold text-[#334155]">
                    Pita Proporsi 100% Program Tahunan ({totalYesCount} total pilihan &ldquo;Ya&rdquo; • {targetRplCount} RPL)
                  </p>
                  <div className="flex h-8 w-full overflow-hidden rounded-lg border border-[#E2E8F0]">
                    {domainBreakdown.map((d) =>
                      d.relativeWeight > 0 ? (
                        <div
                          key={d.domain}
                          style={{
                            width: `${d.relativeWeight}%`,
                            backgroundColor: DOMAIN_COLORS[d.domain],
                          }}
                          className="flex items-center justify-center px-1 text-[11px] font-bold text-white"
                          title={`Bidang ${d.domain}: ${formatAkpdPopWeightLabel(d.totalChecked, totalYesCount, {
                            relativeWeight: d.relativeWeight,
                            suggestedRpl: d.suggestedRpl,
                            targetRplCount,
                          })}`}
                        >
                          {d.relativeWeight >= 11 ? `${d.domain} ${formatIdPercent(d.relativeWeight)}` : ''}
                        </div>
                      ) : null,
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 items-center gap-6 lg:grid-cols-5">
                  <div className="h-64 lg:col-span-2">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={domainBreakdown}
                          dataKey="relativeWeight"
                          nameKey="domain"
                          innerRadius={58}
                          outerRadius={92}
                          paddingAngle={2}
                        >
                          {domainBreakdown.map((d) => (
                            <Cell key={d.domain} fill={DOMAIN_COLORS[d.domain]} />
                          ))}
                        </Pie>
                        <Tooltip
                          content={({ active, payload }) => {
                            const d = payload?.[0]?.payload as (typeof domainBreakdown)[number] | undefined;
                            if (!active || !d) return null;
                            return (
                              <div className="rounded-xl border border-[#E2E8F0] bg-white p-3 text-xs shadow-lg">
                                <p className="font-bold text-[#0F172A]">Bidang {d.domain}</p>
                                <p className="mt-1 font-semibold text-[#0F766E]">
                                  {formatAkpdPopWeightLabel(d.totalChecked, totalYesCount, {
                                    relativeWeight: d.relativeWeight,
                                    suggestedRpl: d.suggestedRpl,
                                    targetRplCount,
                                  })}
                                </p>
                                <p className="mt-1 text-[#475569]">
                                  Siswa Terdampak: {formatAkpdAffectedLabel(d.affectedStudentsCount, respondentCount, d.affectedStudentsPercent)}
                                </p>
                              </div>
                            );
                          }}
                        />
                        <Legend />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>

                  <div className="space-y-2.5 lg:col-span-3">
                    {domainBreakdown.map((d) => (
                      <div
                        key={d.domain}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] bg-white p-3"
                      >
                        <div className="flex items-center gap-2.5">
                          <span
                            className="h-3.5 w-3.5 rounded-full"
                            style={{ backgroundColor: DOMAIN_COLORS[d.domain] }}
                            aria-hidden="true"
                          />
                          <div>
                            <p className="text-sm font-bold text-[#0F172A]">Bidang {d.domain}</p>
                            <p className="text-xs text-[#475569]">
                              {formatAkpdPopWeightLabel(d.totalChecked, totalYesCount, {
                                relativeWeight: d.relativeWeight,
                                suggestedRpl: d.suggestedRpl,
                                targetRplCount,
                              })}
                            </p>
                          </div>
                        </div>

                        <div className="text-right">
                          <StatusBadge tone="teal">
                            {d.suggestedRpl} / {targetRplCount} RPL
                          </StatusBadge>
                          <p className="mt-1 text-[11px] text-[#64748B]">
                            Siswa terdampak: {formatAkpdAffectedLabel(
                              d.affectedStudentsCount,
                              respondentCount,
                              d.affectedStudentsPercent,
                            )}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* DIAGRAM 3: Grouped Bar / Radar Perbandingan Antar Kelas */}
        {activeDiagram === 'classes' && (
          <div className="mt-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[#0F172A]">
                  Perbandingan Profil Kebutuhan Antar Kelas (4 Bidang BK)
                </h3>
                <p className="mt-0.5 text-xs text-[#475569]">
                  Menampilkan rata-rata jumlah butir &ldquo;Ya&rdquo; per siswa pada tiap kelas; arahkan kursor untuk melihat jumlah & persentase siswa terdampak.
                </p>
              </div>

              <div className="inline-flex rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setClassChartStyle('grouped')}
                  className={`rounded-md px-2.5 py-1 font-semibold ${
                    classChartStyle === 'grouped'
                      ? 'bg-white text-[#0F766E] shadow-xs'
                      : 'text-[#64748B]'
                  }`}
                >
                  Batang Berkelompok
                </button>
                <button
                  type="button"
                  onClick={() => setClassChartStyle('radar')}
                  className={`rounded-md px-2.5 py-1 font-semibold ${
                    classChartStyle === 'radar'
                      ? 'bg-white text-[#0F766E] shadow-xs'
                      : 'text-[#64748B]'
                  }`}
                >
                  Diagram Radar
                </button>
              </div>
            </div>

            {classProfiles.length === 0 ? (
              <p className="mt-6 rounded-lg border border-dashed border-[#E2E8F0] p-6 text-center text-xs text-[#64748B]">
                Belum ada data kelas pada filter aktif.
              </p>
            ) : (
              <>
                {classProfiles.length === 1 && (
                  <p className="mt-3 rounded-lg bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]">
                    Saat ini hanya 1 kelas terpilih ({classProfiles[0].className}). Pilih <strong>Semua Kelas</strong> pada filter di atas untuk membandingkan beberapa rombel sekaligus.
                  </p>
                )}

                <div className="mt-4 h-80 w-full text-[#334155]">
                  {classChartStyle === 'grouped' ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={classProfiles} margin={{ top: 10, right: 20, left: 0, bottom: 8 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#94A3B8" strokeOpacity={0.28} />
                        <XAxis dataKey="className" tick={{ fontSize: 12, fill: 'currentColor' }} />
                        <YAxis
                          tick={{ fontSize: 11, fill: 'currentColor' }}
                          label={{
                            value: 'Rata-rata butir/siswa',
                            angle: -90,
                            position: 'insideLeft',
                            style: { fontSize: 11, fill: 'currentColor' },
                          }}
                        />
                        <Tooltip
                          content={({ active, payload }) => {
                            const row = payload?.[0]?.payload as (typeof classProfiles)[number] | undefined;
                            if (!active || !row) return null;
                            return (
                              <div className="rounded-xl border border-[#E2E8F0] bg-white p-3 text-xs shadow-lg">
                                <p className="font-bold text-[#0F172A]">
                                  Kelas {row.className} ({row.respondentCount} responden)
                                </p>
                                <div className="mt-1.5 space-y-1">
                                  {(['Pribadi', 'Sosial', 'Belajar', 'Karier'] as ServiceDomain[]).map((d) => {
                                    const m = row.domains[d];
                                    return (
                                      <p key={d} className="text-[#334155]">
                                        <span
                                          className="mr-1.5 inline-block h-2 w-2 rounded-full"
                                          style={{ backgroundColor: DOMAIN_COLORS[d] }}
                                        />
                                        <strong>{d}:</strong> {String(m.avgItems).replace('.', ',')} butir/siswa •{' '}
                                        {formatAkpdAffectedLabel(m.affectedCount, row.respondentCount, m.affectedPercent)}
                                      </p>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          }}
                        />
                        <Legend />
                        <Bar dataKey="Pribadi_avg" name="Pribadi" fill={DOMAIN_COLORS.Pribadi} radius={[4, 4, 0, 0]} />
                        <Bar dataKey="Sosial_avg" name="Sosial" fill={DOMAIN_COLORS.Sosial} radius={[4, 4, 0, 0]} />
                        <Bar dataKey="Belajar_avg" name="Belajar" fill={DOMAIN_COLORS.Belajar} radius={[4, 4, 0, 0]} />
                        <Bar dataKey="Karier_avg" name="Karier" fill={DOMAIN_COLORS.Karier} radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  ) : (
                    <ResponsiveContainer width="100%" height="100%">
                      <RadarChart data={radarChartData}>
                        <PolarGrid stroke="#94A3B8" strokeOpacity={0.35} />
                        <PolarAngleAxis dataKey="domain" tick={{ fontSize: 12, fill: 'currentColor' }} />
                        <PolarRadiusAxis tick={{ fontSize: 10, fill: 'currentColor' }} />
                        {classProfiles.slice(0, 6).map((cls, idx) => (
                          <Radar
                            key={cls.className}
                            name={`Kelas ${cls.className} (${cls.respondentCount} siswa)`}
                            dataKey={cls.className}
                            stroke={classColors[idx % classColors.length]}
                            fill={classColors[idx % classColors.length]}
                            fillOpacity={0.18}
                          />
                        ))}
                        <Tooltip
                          content={({ active, payload }) => {
                            const row = payload?.[0]?.payload as Record<string, string | number> | undefined;
                            if (!active || !row) return null;
                            const domain = String(row.domain ?? '');
                            return (
                              <div className="rounded-xl border border-[#E2E8F0] bg-white p-3 text-xs shadow-lg">
                                <p className="font-bold text-[#0F172A]">Bidang {domain}</p>
                                <div className="mt-1.5 space-y-1">
                                  {classProfiles.slice(0, 6).map((cls) => {
                                    const avg = Number(row[cls.className] ?? 0);
                                    const cnt = Number(row[`${cls.className}__count`] ?? 0);
                                    const n = Number(row[`${cls.className}__n`] ?? cls.respondentCount);
                                    const pct = Number(row[`${cls.className}__pct`] ?? 0);
                                    return (
                                      <p key={cls.className} className="text-[#334155]">
                                        <strong>{cls.className}:</strong> {String(avg).replace('.', ',')} butir/siswa •{' '}
                                        {formatAkpdAffectedLabel(cnt, n, pct)}
                                      </p>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          }}
                        />
                        <Legend />
                      </RadarChart>
                    </ResponsiveContainer>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* DIAGRAM 4: Heatmap Matriks */}
        {activeDiagram === 'heatmap' && (
          <div className="mt-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[#0F172A]">
                  Heatmap Matriks Intensitas Kebutuhan Per Kelas
                </h3>
                <p className="mt-0.5 text-xs text-[#475569]">
                  Setiap sel menampilkan angka pasti siswa terdampak dan persentase (X/N • Y%) disertai warna tingkat kepadatan masalah.
                </p>
              </div>

              <div className="inline-flex rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setHeatmapMode('domains')}
                  className={`rounded-md px-2.5 py-1 font-semibold ${
                    heatmapMode === 'domains'
                      ? 'bg-white text-[#0F766E] shadow-xs'
                      : 'text-[#64748B]'
                  }`}
                >
                  Kelas × 4 Bidang BK
                </button>
                <button
                  type="button"
                  onClick={() => setHeatmapMode('topics')}
                  className={`rounded-md px-2.5 py-1 font-semibold ${
                    heatmapMode === 'topics'
                      ? 'bg-white text-[#0F766E] shadow-xs'
                      : 'text-[#64748B]'
                  }`}
                >
                  Kelas × 8 Topik Teratas
                </button>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-[#475569]">
              <span className="font-semibold">Keterangan warna:</span>
              <span className="rounded border border-[#FECACA] bg-[#FEF2F2] px-2 py-0.5 font-semibold text-[#991B1B]">
                Tinggi (≥ 60%)
              </span>
              <span className="rounded border border-[#FDE68A] bg-[#FFFBEB] px-2 py-0.5 font-semibold text-[#92400E]">
                Sedang (35%–59,9%)
              </span>
              <span className="rounded border border-[#A7F3D0] bg-[#ECFDF5] px-2 py-0.5 font-semibold text-[#065F46]">
                Rendah (&lt; 35%)
              </span>
            </div>

            {classProfiles.length === 0 ? (
              <p className="mt-6 rounded-lg border border-dashed border-[#E2E8F0] p-6 text-center text-xs text-[#64748B]">
                Belum ada data kelas pada filter aktif untuk membentuk matriks heatmap.
              </p>
            ) : heatmapMode === 'domains' ? (
              <div className="mt-4 overflow-x-auto rounded-xl border border-[#E2E8F0]">
                <table className="w-full border-collapse text-xs">
                  <thead className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]">
                    <tr>
                      <th className="px-3 py-2.5 text-left">Kelas (Responden)</th>
                      {(['Pribadi', 'Sosial', 'Belajar', 'Karier'] as ServiceDomain[]).map((d) => (
                        <th key={d} className="px-3 py-2.5 text-center">
                          Bidang {d}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {classProfiles.map((cls) => (
                      <tr key={cls.className}>
                        <td className="px-3 py-2.5 font-semibold text-[#0F172A]">
                          Kelas {cls.className}{' '}
                          <span className="font-normal text-[#64748B]">({cls.respondentCount} siswa)</span>
                        </td>
                        {(['Pribadi', 'Sosial', 'Belajar', 'Karier'] as ServiceDomain[]).map((d) => {
                          const m = cls.domains[d];
                          return (
                            <td key={d} className="p-1.5 text-center">
                              <div
                                className={`rounded-lg border px-2 py-2 tabular-nums ${getHeatmapCellTone(m.affectedPercent)}`}
                                title={`Kelas ${cls.className} • Bidang ${d}: ${formatAkpdAffectedLabel(
                                  m.affectedCount,
                                  cls.respondentCount,
                                  m.affectedPercent,
                                )} • Rata-rata ${String(m.avgItems).replace('.', ',')} butir/siswa`}
                              >
                                <div className="text-xs font-bold">
                                  {m.affectedCount}/{cls.respondentCount} • {formatIdPercent(m.affectedPercent)}
                                </div>
                                <div className="text-[10px] opacity-85">
                                  {String(m.avgItems).replace('.', ',')} butir/siswa
                                </div>
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="mt-4 overflow-x-auto rounded-xl border border-[#E2E8F0]">
                <table className="w-full border-collapse text-xs">
                  <thead className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]">
                    <tr>
                      <th className="min-w-[240px] px-3 py-2.5 text-left">Topik / Butir Prioritas</th>
                      {classProfiles.map((cls) => (
                        <th key={cls.className} className="min-w-[100px] px-2 py-2.5 text-center">
                          {cls.className}
                          <span className="block text-[10px] font-normal text-[#64748B]">
                            ({cls.respondentCount} siswa)
                          </span>
                        </th>
                      ))}
                      <th className="px-3 py-2.5 text-right">RPL</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {dashboard.heatmapTopTopics.map(({ topic, cells }) => (
                      <tr key={topic.questionId}>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[10px] font-bold text-[#64748B]">
                              #{topic.itemNumber}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${DOMAIN_BADGE_CLASSES[topic.domain]}`}
                            >
                              {topic.domain}
                            </span>
                          </div>
                          <p className="mt-0.5 font-medium text-[#0F172A]">{topic.topic}</p>
                        </td>
                        {classProfiles.map((cls) => {
                          const cell = cells[cls.className] ?? {
                            count: 0,
                            total: cls.respondentCount,
                            percent: 0,
                          };
                          return (
                            <td key={cls.className} className="p-1.5 text-center">
                              <div
                                className={`rounded-lg border px-2 py-1.5 tabular-nums ${getHeatmapCellTone(cell.percent)}`}
                                title={`${topic.statement}: ${formatAkpdAffectedLabel(cell.count, cell.total, cell.percent)}`}
                              >
                                {cell.count}/{cell.total} • {formatIdPercent(cell.percent)}
                              </div>
                            </td>
                          );
                        })}
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => onCreateRplFromTopic(topic, selectedClassForRpl)}
                            className={`${btnSecondary} px-2 py-1 text-[11px]`}
                          >
                            <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Buat RPL</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* DIAGRAM 5: Peta Sebaran & Ranking Kebutuhan Individu Siswa */}
        {activeDiagram === 'students' && (
          <div className="mt-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[#0F172A]">
                  Peringkat & Sebaran Kebutuhan Individu Siswa
                </h3>
                <p className="mt-0.5 text-xs text-[#475569]">
                  Mengurutkan siswa menurut butir krisis dan total pernyataan &ldquo;Ya&rdquo; (X / {dashboard.questionCount} butir • Y%) untuk memicu konseling individu atau penandaan prioritas.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Filter tingkat prioritas siswa"
                  value={studentPriorityFilter}
                  onChange={(e) =>
                    setStudentPriorityFilter(e.target.value as 'ALL' | AkpdStudentPriorityLevel)
                  }
                  className={`${inputCls} w-auto py-1.5 text-xs`}
                >
                  <option value="ALL">Semua Prioritas ({dashboard.studentRankings.length})</option>
                  <option value="Tinggi">Prioritas Tinggi ({highCount})</option>
                  <option value="Sedang">Prioritas Sedang ({medCount})</option>
                  <option value="Rendah">
                    Prioritas Rendah ({dashboard.studentRankings.length - highCount - medCount})
                  </option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-[11px] text-[#475569]">
              <span className="font-semibold text-[#0F172A]">Ambang Batas Prioritas:</span>
              <StatusBadge tone="danger">
                Tinggi: ≥ 36% butir atau ada butir Krisis
              </StatusBadge>
              <StatusBadge tone="warning">Sedang: 20%–35,9% butir</StatusBadge>
              <StatusBadge tone="success">Rendah: &lt; 20% butir</StatusBadge>
            </div>

            {filteredStudentRankings.length === 0 ? (
              <p className="rounded-lg border border-dashed border-[#E2E8F0] p-6 text-center text-xs text-[#64748B]">
                Tidak ada siswa pada kategori prioritas yang dipilih.
              </p>
            ) : (
              <>
                <div
                  className="w-full text-[#334155]"
                  style={{ height: Math.max(260, studentChartData.length * 36) }}
                >
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={studentChartData}
                      layout="vertical"
                      margin={{ top: 10, right: 135, left: 10, bottom: 8 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#94A3B8" strokeOpacity={0.28} horizontal={false} />
                      <XAxis
                        type="number"
                        domain={[0, 100]}
                        unit="%"
                        tick={{ fontSize: 11, fill: 'currentColor' }}
                      />
                      <YAxis
                        type="category"
                        dataKey="shortName"
                        width={210}
                        interval={0}
                        tick={{ fontSize: 11, fill: 'currentColor' }}
                      />
                      <ReferenceLine
                        x={20}
                        stroke="#D97706"
                        strokeDasharray="4 4"
                        label={{ value: '20% Sedang', position: 'top', fill: '#B45309', fontSize: 10 }}
                      />
                      <ReferenceLine
                        x={36}
                        stroke="#DC2626"
                        strokeDasharray="4 4"
                        label={{ value: '36% Tinggi', position: 'top', fill: '#B91C1C', fontSize: 10 }}
                      />
                      <Tooltip
                        content={({ active, payload }) => {
                          const row = payload?.[0]?.payload as (typeof studentChartData)[number] | undefined;
                          if (!active || !row) return null;
                          return (
                            <div className="rounded-xl border border-[#E2E8F0] bg-white p-3 text-xs shadow-lg">
                              <p className="font-bold text-[#0F172A]">
                                {row.fullName} ({row.className})
                              </p>
                              <p className="mt-1 font-semibold text-[#0F766E]">
                                {row.checkedCount} / {row.totalQuestions} butir ({formatIdPercent(row.percentage)})
                              </p>
                              <p className="text-[#475569]">
                                Prioritas: {row.priorityLevel} • Bidang dominan: {row.topDomainsLabel}
                              </p>
                              {row.criticalCount > 0 && (
                                <p className="mt-1 font-semibold text-[#B91C1C]">
                                  Terdapat {row.criticalCount} butir krisis
                                </p>
                              )}
                            </div>
                          );
                        }}
                      />
                      <Bar dataKey="percentage" radius={[0, 6, 6, 0]} barSize={18}>
                        {studentChartData.map((entry) => (
                          <Cell key={entry.studentId} fill={entry.fill} />
                        ))}
                        <LabelList
                          dataKey="barLabel"
                          position="right"
                          style={{ fontSize: 11, fontWeight: 600, fill: 'currentColor' }}
                        />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                {/* Daftar Aksi Cepat per Siswa */}
                <div className="max-h-96 overflow-y-auto rounded-xl border border-[#E2E8F0]">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="sticky top-0 border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]">
                      <tr>
                        <th className="px-3 py-2.5">Siswa & Kelas</th>
                        <th className="px-2 py-2.5">Skor Kebutuhan</th>
                        <th className="px-2 py-2.5">Prioritas & Bidang</th>
                        <th className="px-3 py-2.5 text-right">Tindak Lanjut Cepat</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E8F0]">
                      {filteredStudentRankings.map((row) => {
                        const intv = normalizeInterventionStatus(row.student.intervention_status);
                        const isFlagged = row.student.risk_flag === 1;
                        const summaryNote = `Tindak lanjut AKPD (${row.checkedCount}/${row.totalQuestions} butir • ${formatIdPercent(row.percentage)}${
                          row.criticalLabels.length > 0
                            ? `; Krisis: ${row.criticalLabels.slice(0, 2).join(', ')}`
                            : ''
                        })`;
                        return (
                          <tr key={row.student.id} className="hover:bg-slate-50">
                            <td className="px-3 py-2.5">
                              <button
                                type="button"
                                onClick={() => onOpenStudent(row.student.id)}
                                className="text-left font-bold text-[#0F766E] hover:underline"
                                title="Buka Profil Siswa 360°"
                              >
                                {row.student.full_name}
                              </button>
                              <p className="text-[11px] text-[#64748B]">
                                Kelas {row.student.class_name}
                                {isFlagged ? ' • Ditandai Prioritas' : ''}
                                {intv === 'in_progress'
                                  ? ' • Sedang Intervensi'
                                  : intv === 'completed'
                                    ? ' • Intervensi Selesai'
                                    : ''}
                              </p>
                            </td>
                            <td className="px-2 py-2.5 tabular-nums">
                              <p className="font-bold text-[#0F172A]">
                                {row.checkedCount} / {row.totalQuestions} butir • {formatIdPercent(row.percentage)}
                              </p>
                              {row.criticalCount > 0 && (
                                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#B91C1C]">
                                  <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                                  {row.criticalCount} butir krisis
                                </span>
                              )}
                            </td>
                            <td className="px-2 py-2.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <StatusBadge
                                  tone={
                                    row.priorityLevel === 'Tinggi'
                                      ? 'danger'
                                      : row.priorityLevel === 'Sedang'
                                        ? 'warning'
                                        : 'success'
                                  }
                                >
                                  {row.priorityLevel}
                                </StatusBadge>
                                <span className="text-[11px] text-[#475569]">
                                  {row.topDomains.join(', ') || '-'}
                                </span>
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              <div className="flex flex-wrap justify-end gap-1.5">
                                <button
                                  type="button"
                                  disabled={busyStudentId === row.student.id}
                                  onClick={() => void onToggleStudentPriority(row.student)}
                                  className={`${btnSecondary} px-2.5 py-1 text-[11px]`}
                                  title={
                                    isFlagged
                                      ? 'Cabut tanda prioritas EWS pada siswa ini'
                                      : 'Tandai prioritas dan ubah status menjadi Sedang Intervensi'
                                  }
                                >
                                  <Flag
                                    className={`h-3.5 w-3.5 ${isFlagged ? 'text-[#DC2626]' : ''}`}
                                    aria-hidden="true"
                                  />
                                  <span>{isFlagged ? 'Ditandai Prioritas' : 'Tandai Prioritas'}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onScheduleCounseling(row.student, summaryNote)}
                                  className={`${btnSecondary} border-[#99F6E4] text-[#0F766E] px-2.5 py-1 text-[11px]`}
                                >
                                  <CalendarPlus className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Konseling Individu</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
