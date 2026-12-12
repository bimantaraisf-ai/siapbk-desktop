import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  FileText,
  MessageCircle,
} from 'lucide-react';
import {
  analyzeSociometry,
  composeBirthPlaceDate,
  formatStudentReportWhatsApp,
  getStudentStatusLabel,
  inferCohortYear,
  INTERVENTION_STATUS_OPTIONS,
  isStudentActive,
  normalizeClassToken,
  normalizeInterventionStatus,
  normalizeStudentNameToken,
  resolvePrimaryParentContact,
  summarizeStudentAkpdResponse,
} from '../lib/bkLogic';
import type {
  AkpdQuestionRow,
  EarlyWarningItem,
  LetterContentPayload,
  NavKey,
  SchoolSettings,
  SociometryChoice,
  Student,
  Student360Detail,
  StudentInterventionStatus,
} from '../types/models';
import { Modal, StatusBadge, SyncedNewBadge, btnPrimary, btnSecondary } from './ui';

export type Profile360Tab = 'ringkasan' | 'asesmen' | 'konseling' | 'panggilan' | 'perilaku';

const DOMAIN_BAR_STYLES: Record<string, { bar: string; badge: string }> = {
  Pribadi: { bar: 'bg-[#0F766E]', badge: 'border-teal-200 bg-teal-50 text-[#0F766E]' },
  Sosial: { bar: 'bg-[#1D4ED8]', badge: 'border-blue-200 bg-blue-50 text-[#1D4ED8]' },
  Belajar: { bar: 'bg-[#B45309]', badge: 'border-amber-200 bg-amber-50 text-[#B45309]' },
  Karier: { bar: 'bg-[#6D28D9]', badge: 'border-violet-200 bg-violet-50 text-[#6D28D9]' },
};

function resolveStudentCohort(student: Pick<Student, 'cohort_year' | 'grade_level' | 'class_name'>): string {
  const raw = (student.cohort_year ?? '').trim();
  return raw || inferCohortYear(student.grade_level, student.class_name);
}

function parseJsonSafe<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function StudentProfile360Modal({
  detail360,
  initialTab,
  students,
  questions,
  settings,
  warningByStudent,
  duplicateNameClassSet,
  savingIntervention,
  onClose,
  onDownloadPdf,
  onOpenWaReport,
  onOpenWaParent,
  onChangeInterventionStatus,
  onNavigate,
  notify,
}: {
  detail360: Student360Detail | null;
  initialTab: Profile360Tab;
  students: Student[];
  questions: AkpdQuestionRow[];
  settings: SchoolSettings;
  warningByStudent: Map<number, EarlyWarningItem>;
  duplicateNameClassSet: Set<string>;
  savingIntervention: boolean;
  onClose: () => void;
  onDownloadPdf: (detail: Student360Detail) => Promise<void>;
  onOpenWaReport: (detail: Student360Detail) => void;
  onOpenWaParent?: (student: Student, phone: string, recipientName: string) => void;
  onChangeInterventionStatus: (status: StudentInterventionStatus) => Promise<void>;
  onNavigate: (tab: NavKey) => void;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [detailTab, setDetailTab] = useState<Profile360Tab>(initialTab);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setDetailTab(initialTab);
  }, [initialTab, detail360?.student?.id]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const sociometryProfileRows = useMemo(() => {
    if (!detail360?.student || detail360.sociometrySessions.length === 0) return [];
    const target = detail360.student;
    return detail360.sociometrySessions.map((session) => {
      const classmates = students.filter(
        (s) => s.class_name.trim().toLowerCase() === session.class_name.trim().toLowerCase(),
      );
      const choices = parseJsonSafe<SociometryChoice[]>(session.choices_json, []);
      const analysis = analyzeSociometry(classmates, choices, {
        weightingMode: session.weighting_mode ?? 'equal',
        negativeEnabled: session.negative_enabled === 1 ? true : undefined,
      });
      const node = analysis.nodes.find((n) => n.student.id === target.id);
      return { session, node };
    });
  }, [detail360, students]);

  function handleCopy360Report(detail: Student360Detail) {
    const text = formatStudentReportWhatsApp(detail, settings, questions);
    if (!text) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedSummary(true);
      notify('success', 'Ringkasan laporan siswa disalin ke papan klip.');
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedSummary(false), 1800);
    });
  }

  return (
    <Modal
      open={Boolean(detail360?.student)}
      onClose={onClose}
      title={`Profil Siswa 360° — ${detail360?.student?.full_name ?? ''}`}
      maxWidthClass="max-w-4xl"
    >
      {detail360?.student && (() => {
        const st = detail360.student;
        const contact = resolvePrimaryParentContact(st);
        const ttlText = composeBirthPlaceDate(st.birth_place, st.birth_date, st.birth_place_date);
        const pStatus = (st.parent_status ?? '').trim();
        const livingWith = (st.living_with ?? '').trim();
        return (
        <div className="space-y-4">
          {/* Ringkasan Identitas & Aksi Cepat Laporan */}
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-bold text-[#0F172A]">{st.full_name}</h3>
                  <StatusBadge tone="teal">Kelas {st.class_name}</StatusBadge>
                  <StatusBadge tone="neutral">Angkatan {resolveStudentCohort(st)}</StatusBadge>
                  <StatusBadge tone={isStudentActive(st) ? 'success' : 'neutral'}>
                    {getStudentStatusLabel(st)}
                  </StatusBadge>
                  {st.is_kip === 1 && <StatusBadge tone="teal">Penerima KIP</StatusBadge>}
                  {(pStatus === 'Pisah' || pStatus === 'Meninggal') && (
                    <StatusBadge tone="warning">Ortu: {pStatus}</StatusBadge>
                  )}
                  {(livingWith === 'Wali' || livingWith === 'Kost') && (
                    <StatusBadge tone="neutral">Tinggal: {livingWith}</StatusBadge>
                  )}
                  {warningByStudent.get(st.id) && (
                    <StatusBadge
                      tone={warningByStudent.get(st.id)!.severity === 'high' ? 'danger' : 'warning'}
                      icon={<AlertTriangle className="h-3 w-3" />}
                    >
                      {warningByStudent.get(st.id)!.severity === 'high' ? 'EWS Tinggi' : 'EWS Pantau'}
                    </StatusBadge>
                  )}
                  {normalizeInterventionStatus(st.intervention_status) === 'in_progress' && (
                    <StatusBadge tone="warning">Sedang Intervensi</StatusBadge>
                  )}
                  {normalizeInterventionStatus(st.intervention_status) === 'completed' && (
                    <StatusBadge tone="teal">Intervensi Selesai</StatusBadge>
                  )}
                  {duplicateNameClassSet.has(
                    `${normalizeStudentNameToken(st.full_name)}|${normalizeClassToken(st.class_name)}`,
                  ) && <StatusBadge tone="warning">Nama Kembar di Kelas</StatusBadge>}
                </div>
                <p className="mt-1 text-xs text-[#475569] tabular-nums">
                  NISN: {st.nisn || '-'} • NIS: {st.nis || '-'} •{' '}
                  {ttlText || 'TTL belum diisi'} • Kontak Utama:{' '}
                  {contact.primaryName || '-'} ({contact.primaryPhone || '-'})
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void onDownloadPdf(detail360)}
                  className={btnPrimary}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Unduh Laporan PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => onOpenWaReport(detail360)}
                  className={btnSecondary}
                >
                  <MessageCircle className="h-3.5 w-3.5 text-[#047857]" aria-hidden="true" />
                  <span>Kirim ke Ortu (WA)</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleCopy360Report(detail360)}
                  className={btnSecondary}
                >
                  {copiedSummary ? (
                    <Check className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{copiedSummary ? 'Disalin' : 'Salin'}</span>
                </button>
              </div>
            </div>
          </div>

          {warningByStudent.get(detail360.student.id) && (
            <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs text-[#991B1B]">
              <p className="font-semibold">Peringatan Dini (EWS) Aktif:</p>
              <p className="mt-1">{warningByStudent.get(detail360.student.id)!.reasons.join(' • ')}</p>
            </div>
          )}

          {/* Kontrol Status Intervensi BK */}
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-semibold text-[#0F172A]">Status Intervensi Layanan BK</p>
                <p className="mt-0.5 text-[11px] text-[#64748B]">
                  Bawaan tanpa lencana tabel untuk siswa tanpa tindak lanjut; ubah saat siswa didampingi atau telah tuntas.
                </p>
              </div>
              {detail360.student.intervention_updated_at && (
                <span className="text-[11px] text-[#64748B] tabular-nums">
                  Diperbarui: {detail360.student.intervention_updated_at.slice(0, 16)}
                </span>
              )}
            </div>
            <div
              role="group"
              aria-label="Pilih Status Intervensi Siswa"
              className="mt-2.5 flex flex-wrap gap-2"
            >
              {INTERVENTION_STATUS_OPTIONS.map((opt) => {
                const currentIntv = normalizeInterventionStatus(detail360.student?.intervention_status);
                const active = currentIntv === opt.value;
                const activeStyle =
                  opt.value === 'in_progress'
                    ? 'border-[#D97706] bg-[#FFFBEB] text-[#92400E] ring-1 ring-[#F59E0B]'
                    : opt.value === 'completed'
                      ? 'border-[#0F766E] bg-[#F0FDFA] text-[#0F766E] ring-1 ring-[#0F766E]'
                      : 'border-[#334155] bg-[#0F172A] text-white';
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={savingIntervention}
                    aria-pressed={active}
                    title={opt.description}
                    onClick={() => void onChangeInterventionStatus(opt.value)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-60 ${
                      active
                        ? activeStyle
                        : 'border-[#CBD5E1] bg-white text-[#334155] hover:bg-slate-50'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Navigasi Tab Profil 360° */}
          <div className="flex flex-wrap gap-1.5 border-b border-[#E2E8F0] pb-2">
            {(
              [
                ['ringkasan', 'Ringkasan & Keluarga'],
                ['asesmen', `Asesmen (${detail360.akpdResponses.length + detail360.otherAssessments.length})`],
                ['konseling', `Konseling & Home Visit (${detail360.counselingRecords.length + detail360.homeVisits.length})`],
                ['panggilan', `Pemanggilan Ortu & Surat (${detail360.generatedLetters.length + detail360.guestBookEntries.length})`],
                ['perilaku', `Perilaku & Prestasi (${detail360.behaviorLogs.length})`],
              ] as Array<[Profile360Tab, string]>
            ).map(([tabKey, tabLabel]) => (
              <button
                key={tabKey}
                type="button"
                onClick={() => setDetailTab(tabKey)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  detailTab === tabKey
                    ? 'bg-[#0F766E] text-white'
                    : 'bg-slate-100 text-[#475569] hover:bg-slate-200'
                }`}
              >
                {tabLabel}
              </button>
            ))}
          </div>

          {detailTab === 'ringkasan' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-[#E2E8F0] p-4 text-xs">
                <h4 className="text-sm font-semibold text-[#0F172A]">Identitas & Domisili</h4>
                <dl className="mt-2.5 space-y-2 text-[#334155]">
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#64748B]">Jenis Kelamin:</dt>
                    <dd className="font-medium">{st.gender === 'P' ? 'Perempuan' : 'Laki-laki'}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#64748B]">Kelas / Tingkat:</dt>
                    <dd className="font-medium">{st.class_name} ({st.grade_level || '-'})</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#64748B]">Angkatan Masuk:</dt>
                    <dd className="font-medium">{resolveStudentCohort(st)}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#64748B]">Tempat, Tanggal Lahir:</dt>
                    <dd className="font-medium text-right">{ttlText || '-'}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#64748B]">Tinggal Bersama:</dt>
                    <dd className="font-medium">{livingWith || '-'}</dd>
                  </div>
                  <div className="pt-1">
                    <dt className="text-[#64748B]">Alamat Tinggal:</dt>
                    <dd className="mt-0.5 font-medium text-[#0F172A]">{st.address || '-'}</dd>
                  </div>
                </dl>
              </div>

              <div className="rounded-xl border border-[#E2E8F0] p-4 text-xs">
                <h4 className="text-sm font-semibold text-[#0F172A]">Keluarga, Sosial-Ekonomi & Kontak WA</h4>
                <dl className="mt-2.5 space-y-2 text-[#334155]">
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#64748B]">Nama Ayah / Wali:</dt>
                    <dd className="font-medium text-right">{contact.fatherName || '-'}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#64748B]">No. WA Ayah / Wali:</dt>
                    <dd className="flex items-center gap-1.5 font-medium tabular-nums">
                      <span>{contact.fatherWa || '-'}</span>
                      {contact.fatherWa && onOpenWaParent && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenWaParent(
                              st,
                              contact.fatherWa,
                              contact.fatherName || 'Ayah/Wali',
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100"
                          title="Hubungi Ayah/Wali via WhatsApp"
                        >
                          <MessageCircle className="h-3 w-3" aria-hidden="true" />
                          <span>WA</span>
                        </button>
                      )}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#64748B]">Nama Ibu:</dt>
                    <dd className="font-medium text-right">{contact.motherName || '-'}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#64748B]">No. WA Ibu:</dt>
                    <dd className="flex items-center gap-1.5 font-medium tabular-nums">
                      <span>{contact.motherWa || '-'}</span>
                      {contact.motherWa && onOpenWaParent && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenWaParent(
                              st,
                              contact.motherWa,
                              contact.motherName || 'Ibu',
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100"
                          title="Hubungi Ibu via WhatsApp"
                        >
                          <MessageCircle className="h-3 w-3" aria-hidden="true" />
                          <span>WA</span>
                        </button>
                      )}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#64748B]">Status Orang Tua:</dt>
                    <dd className="font-medium">{pStatus || '-'}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#64748B]">Mendapatkan KIP:</dt>
                    <dd className="font-medium">{st.is_kip === 1 ? 'Ya (Penerima KIP)' : 'Tidak'}</dd>
                  </div>
                  <div className="pt-1">
                    <dt className="text-[#64748B]">Catatan Kondisi Keluarga:</dt>
                    <dd className="mt-0.5 font-medium text-[#0F172A]">{st.family_condition || '-'}</dd>
                  </div>
                </dl>

                <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigate('layanan');
                    }}
                    className={btnSecondary}
                  >
                    Buka Modul Layanan Konseling
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigate('persuratan');
                    }}
                    className={btnSecondary}
                  >
                    Buat Surat Pemanggilan
                  </button>
                </div>
              </div>
            </div>
          )}

          {detailTab === 'asesmen' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-[#E2E8F0] p-4">
                <h4 className="text-sm font-semibold text-[#0F172A]">Hasil AKPD & Rincian Butir Kebutuhan Siswa</h4>
                {detail360.akpdResponses.length === 0 ? (
                  <p className="mt-2 text-xs text-[#64748B]">Belum mengisi kuesioner AKPD.</p>
                ) : (
                  <div className="mt-2.5 space-y-3 text-xs">
                    {detail360.akpdResponses.map((r) => {
                      const summary = summarizeStudentAkpdResponse(r, questions);
                      const prioritizedDomains = summary.domains
                        .filter((d) => d.score > 0 || d.items.length > 0)
                        .slice()
                        .sort((a, b) => b.score - a.score);
                      return (
                        <div key={r.id} className="space-y-3 rounded-lg border border-slate-200 bg-[#F8FAFC] p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-[#0F766E]">
                              <span>Tahun Ajaran {r.academic_year} {r.package_key ? `(${r.package_key})` : ''}</span>
                              <SyncedNewBadge syncedAt={r.synced_at} />
                            </span>
                            <span className="text-[#64748B] tabular-nums">
                              Total {summary.totalScore} butir • {r.submitted_at.slice(0, 10)}
                            </span>
                          </div>

                          <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3">
                            {summary.domains.map((d) => {
                              const style = DOMAIN_BAR_STYLES[d.domain] ?? DOMAIN_BAR_STYLES.Pribadi;
                              const barPct = d.score > 0 ? Math.max(4, d.sharePercent) : 0;
                              return (
                                <div key={d.domain} className="space-y-1">
                                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                    <div className="flex items-center gap-1.5">
                                      <span className="font-semibold text-[#0F172A]">{d.domain}</span>
                                      {d.isTop && (
                                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${style.badge}`}>
                                          Prioritas
                                        </span>
                                      )}
                                    </div>
                                    <span className="font-medium text-[#334155] tabular-nums">
                                      {d.score} butir ({d.sharePercent}%)
                                      {d.domainQuestionCount > 0 ? ` dari ${d.domainQuestionCount} soal` : ''}
                                    </span>
                                  </div>
                                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                                    <div
                                      className={`h-full rounded-full transition-all ${style.bar}`}
                                      style={{ width: `${Math.min(100, barPct)}%` }}
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>

                          {prioritizedDomains.length > 0 && (
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                              {prioritizedDomains.map((d) => {
                                const style = DOMAIN_BAR_STYLES[d.domain] ?? DOMAIN_BAR_STYLES.Pribadi;
                                return (
                                  <div
                                    key={d.domain}
                                    className="rounded-lg border border-slate-200 bg-white p-2.5"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${style.badge}`}>
                                        {d.domain}{d.isTop ? ' • Utama' : ''}
                                      </span>
                                      <span className="text-[11px] font-medium text-[#475569] tabular-nums">
                                        {d.score} butir
                                      </span>
                                    </div>
                                    {d.items.length > 0 ? (
                                      <ul className="mt-2 max-h-32 space-y-1 overflow-y-auto text-[11px] leading-snug text-[#334155]">
                                        {d.items.map((it) => (
                                          <li key={it.id} className="flex gap-1.5">
                                            <span className="shrink-0 font-mono text-[10px] text-[#64748B]">
                                              {it.itemNumber ? `#${it.itemNumber}` : '•'}
                                            </span>
                                            <span>{it.statement}</span>
                                          </li>
                                        ))}
                                      </ul>
                                    ) : (
                                      <p className="mt-1.5 text-[11px] text-[#64748B]">
                                        Tercatat {d.score} butir kebutuhan bidang {d.domain.toLowerCase()}.
                                      </p>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-[#E2E8F0] p-4">
                  <h4 className="text-sm font-semibold text-[#0F172A]">VAK, RIASEC, DCM & AUM PTSDL</h4>
                  {detail360.otherAssessments.length === 0 ? (
                    <p className="mt-2 text-xs text-[#64748B]">Belum ada hasil VAK, RIASEC, DCM, atau AUM PTSDL.</p>
                  ) : (
                    <ul className="mt-2.5 space-y-2 text-xs">
                      {detail360.otherAssessments.map((a) => (
                        <li key={a.id} className="rounded-lg bg-[#F8FAFC] p-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-[#0F766E]">
                              <span>{a.assessment_type}</span>
                              <SyncedNewBadge syncedAt={a.synced_at} />
                            </span>
                            <span className="text-[11px] text-[#64748B]">{a.taken_at.slice(0, 10)}</span>
                          </div>
                          <p className="mt-1 text-[#0F172A]">{a.result_summary}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-xl border border-[#E2E8F0] p-4">
                  <h4 className="text-sm font-semibold text-[#0F172A]">Status Sosiometri Kelas</h4>
                  {sociometryProfileRows.length === 0 ? (
                    <p className="mt-2 text-xs text-[#64748B]">Belum ada sesi sosiometri untuk kelas {detail360.student.class_name}.</p>
                  ) : (
                    <ul className="mt-2.5 space-y-2 text-xs">
                      {sociometryProfileRows.map(({ session, node }) => (
                        <li key={session.id} className="rounded-lg bg-[#F8FAFC] p-2.5">
                          <p className="font-semibold text-[#0F766E]">
                            {session.academic_year} • {session.criteria_question}
                          </p>
                          {node ? (
                            <p className="mt-1 text-[#0F172A]">
                              Kategori: <strong>{node.category}</strong> • I_p: {node.ip.toFixed(2)} • I_r: {node.ir.toFixed(2)} • Dipilih {node.chosenCount}x
                            </p>
                          ) : (
                            <p className="mt-1 text-[#64748B]">Siswa belum masuk kalkulasi node sesi ini.</p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          )}

          {detailTab === 'konseling' && (
            <div className="space-y-3">
              {detail360.counselingRecords.length === 0 && detail360.homeVisits.length === 0 ? (
                <p className="rounded-xl border border-[#E2E8F0] p-4 text-xs text-[#64748B]">
                  Belum ada riwayat sesi konseling atau Home Visit untuk siswa ini.
                </p>
              ) : (
                <div className="space-y-3 text-xs">
                  {detail360.counselingRecords.map((rec) => (
                    <div key={`c-${rec.id}`} className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[#0F766E]">
                          <span>Konseling {rec.service_type} — Sesi #{rec.session_number} ({rec.session_date})</span>
                          <SyncedNewBadge syncedAt={rec.synced_at} />
                        </span>
                        <span className="text-[11px] text-[#64748B]">
                          Rujukan: {rec.referral_source || 'Mandiri'}
                        </span>
                      </div>
                      {rec.counseling_approach && (
                        <p className="mt-1 text-[11px] font-medium text-[#475569]">
                          Pendekatan: {rec.counseling_approach}
                        </p>
                      )}
                      <p className="mt-1 text-[#0F172A]">
                        <strong>Masalah / Gejala:</strong> {rec.symptoms || '-'}
                      </p>
                      <p className="mt-0.5 text-[#0F172A]">
                        <strong>Ringkasan Sesi:</strong> {rec.summary || '-'}
                      </p>
                      {(rec.follow_up_plan || rec.next_session_date) && (
                        <p className="mt-1 font-medium text-[#0F766E]">
                          Tindak lanjut ({rec.next_session_date || 'Terjadwal'}): {rec.follow_up_plan || '-'}
                        </p>
                      )}
                    </div>
                  ))}
                  {detail360.homeVisits.map((hv) => (
                    <div key={`hv-${hv.id}`} className="rounded-xl border border-[#E2E8F0] bg-white p-3.5">
                      <p className="font-semibold text-[#0F172A]">Kunjungan Rumah (Home Visit) • {hv.visit_date}</p>
                      <p className="mt-0.5 text-[#475569]">Pihak ditemui: {hv.attendees || '-'} • Kondisi: {hv.family_condition || '-'}</p>
                      <p className="mt-1 text-[#0F172A]"><strong>Temuan:</strong> {hv.findings || '-'}</p>
                      <p className="mt-0.5 text-[#0F766E]"><strong>Kesepakatan:</strong> {hv.agreement || '-'}</p>
                      {hv.photo_path && (
                        <img
                          src={hv.photo_path}
                          alt="Foto Home Visit"
                          className="mt-2 h-20 w-28 rounded border object-cover"
                        />
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {detailTab === 'panggilan' && (
            <div className="space-y-3 text-xs">
              {detail360.generatedLetters.length === 0 && detail360.guestBookEntries.length === 0 ? (
                <div className="rounded-xl border border-[#E2E8F0] p-4 text-[#64748B]">
                  <p>Belum ada surat pemanggilan orang tua atau catatan kehadiran wali murid terkait siswa ini.</p>
                </div>
              ) : (
                <>
                  {detail360.generatedLetters.map((lt) => {
                    const payload = parseJsonSafe<Partial<LetterContentPayload>>(lt.content_json, {});
                    return (
                      <div key={`lt-${lt.id}`} className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 font-semibold text-[#0F766E]">
                            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                            {payload.title || lt.letter_type.replace(/_/g, ' ')}
                          </span>
                          <StatusBadge tone={lt.letter_type === 'PANGGILAN_ORTU' ? 'warning' : 'teal'}>
                            No. {lt.letter_number} • {lt.issue_date}
                          </StatusBadge>
                        </div>
                        {payload.subject && (
                          <p className="mt-1 font-medium text-[#0F172A]">Perihal: {payload.subject}</p>
                        )}
                        {Array.isArray(payload.details) && payload.details.length > 0 && (
                          <ul className="mt-1 space-y-0.5 text-[#475569]">
                            {payload.details.map((d, idx) => (
                              <li key={idx}>• {d.label}: {d.value}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                  {detail360.guestBookEntries.map((gb) => (
                    <div key={`gb-${gb.id}`} className="rounded-xl border border-[#E2E8F0] bg-white p-3.5">
                      <p className="font-semibold text-[#0F172A]">
                        Kunjungan / Buku Tamu: {gb.visitor_name} ({gb.visitor_role}) • {gb.visit_date}
                      </p>
                      <p className="mt-0.5 text-[#334155]">Keperluan: {gb.purpose}</p>
                      {gb.follow_up && <p className="mt-0.5 text-[#0F766E]">Tindak lanjut: {gb.follow_up}</p>}
                    </div>
                  ))}
                </>
              )}
            </div>
          )}

          {detailTab === 'perilaku' && (
            <div className="space-y-3 text-xs">
              {detail360.behaviorLogs.length === 0 ? (
                <p className="rounded-xl border border-[#E2E8F0] p-4 text-[#64748B]">
                  Belum ada catatan pelanggaran atau prestasi.
                </p>
              ) : (
                <ul className="space-y-2">
                  {detail360.behaviorLogs.map((log) => (
                    <li key={log.id} className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#0F172A]">
                          {log.category} • {log.log_date}
                        </span>
                        <span
                          className={`font-bold tabular-nums ${
                            log.category === 'Pelanggaran' ? 'text-[#DC2626]' : 'text-[#059669]'
                          }`}
                        >
                          {log.category === 'Pelanggaran'
                            ? `-${Math.abs(log.points)}`
                            : `+${Math.abs(log.points)}`}{' '}
                          poin
                        </span>
                      </div>
                      <p className="mt-1 text-[#334155]">{log.description}</p>
                      {log.action_taken && (
                        <p className="mt-0.5 text-[11px] text-[#64748B]">Tindak lanjut: {log.action_taken}</p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
        );
      })()}
    </Modal>
  );
}
