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
  AlertTriangle,
  ClipboardCheck,
  Compass,
  Download,
  FilePlus2,
  ListChecks,
  Monitor,
  Network,
  Plus,
  QrCode,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  RIASEC_QUESTIONS,
  VAK_QUESTIONS,
} from '../data/bkInstruments';
import { AkpdKioskView } from '../components/AkpdKioskView';
import { LanQrModal, type LanSessionStatus } from '../components/LanQrModal';
import { SociogramGraph } from '../components/SociogramGraph';
import {
  Card,
  EmptyState,
  SectionHeader,
  StatusBadge,
  btnDanger,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from '../components/ui';
import type { SqlExecutor } from '../db/client';
import {
  createSociometrySession,
  deleteSociometrySession,
  saveAkpdResponse,
  saveOtherAssessment,
  updateSociometryChoices,
} from '../db/queries';
import {
  DCM_ITEMS,
  analyzeAkpdClass,
  analyzeSociometry,
  scoreDcmAssessment,
  scoreRiasecAssessment,
  scoreVakAssessment,
  type AkpdTopicRank,
} from '../lib/bkLogic';
import { buildAkpdTemplateXlsxBytes, parseAkpdSpreadsheet } from '../lib/excel';
import { pickAndReadBinaryFile, saveBinaryFile } from '../lib/files';
import type {
  AkpdQuestionRow,
  AkpdResponse,
  OtherAssessment,
  SchoolSettings,
  SociometryChoice,
  SociometrySession,
  Student,
} from '../types/models';

type AssessmentTab = 'akpd' | 'sosiometri' | 'vak_riasec' | 'dcm';

export function AssessmentsPage({
  db,
  settings,
  students,
  questions,
  responses,
  sociometrySessions,
  otherAssessments,
  academicYear,
  onChangeAcademicYear,
  lanStatus,
  onLanStatusChange,
  onReload,
  onCreateRplFromTopic,
  notify,
}: {
  db: SqlExecutor;
  settings: SchoolSettings;
  students: Student[];
  questions: AkpdQuestionRow[];
  responses: AkpdResponse[];
  sociometrySessions: SociometrySession[];
  otherAssessments: OtherAssessment[];
  academicYear: string;
  onChangeAcademicYear: (year: string) => void;
  lanStatus: LanSessionStatus;
  onLanStatusChange: (next: LanSessionStatus) => void;
  onReload: () => Promise<void>;
  onCreateRplFromTopic: (topic: AkpdTopicRank, targetClass: string) => void;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [tab, setTab] = useState<AssessmentTab>('akpd');
  const [kioskMode, setKioskMode] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);

  // AKPD filters & manual entry
  const [akpdLevelFilter, setAkpdLevelFilter] = useState<'AUTO' | 'ALL'>('AUTO');
  const [classFilter, setClassFilter] = useState('ALL');
  const [manualStudentId, setManualStudentId] = useState<number>(0);
  const [manualChecked, setManualChecked] = useState<string[]>([]);
  const [savingAkpd, setSavingAkpd] = useState(false);

  // Sociometry state
  const [socClass, setSocClass] = useState('');
  const [socCriteria, setSocCriteria] = useState('Teman yang paling nyaman untuk kerja kelompok di kelas');
  const [socMaxChoices, setSocMaxChoices] = useState(3);
  const [activeSessionId, setActiveSessionId] = useState<number>(sociometrySessions[0]?.id ?? 0);
  const [editingChoices, setEditingChoices] = useState<Record<number, { chosen: number[]; rejected: number[] }>>({});

  // VAK & RIASEC state
  const [careerStudentId, setCareerStudentId] = useState<number>(0);
  const [vakAnswers, setVakAnswers] = useState<Record<string, number>>({});
  const [riasecAnswers, setRiasecAnswers] = useState<Record<string, number>>({});

  // DCM state
  const [dcmStudentId, setDcmStudentId] = useState<number>(0);
  const [dcmChecked, setDcmChecked] = useState<string[]>([]);

  const activeStudents = useMemo(() => students.filter((s) => s.status === 'Aktif'), [students]);
  const classes = useMemo(
    () => Array.from(new Set(activeStudents.map((s) => s.class_name))).sort((a, b) => a.localeCompare(b)),
    [activeStudents],
  );

  const visibleQuestions = useMemo(() => {
    if (akpdLevelFilter === 'ALL') return questions;
    return questions.filter((q) => q.level === 'ALL' || q.level === settings.education_level);
  }, [questions, akpdLevelFilter, settings.education_level]);

  const filteredResponses = useMemo(() => {
    const classStudentIds = new Set(
      (classFilter === 'ALL' ? activeStudents : activeStudents.filter((s) => s.class_name === classFilter)).map(
        (s) => s.id,
      ),
    );
    return responses.filter(
      (r) => r.academic_year === academicYear && classStudentIds.has(r.student_id),
    );
  }, [responses, academicYear, classFilter, activeStudents]);

  const akpdAnalysis = useMemo(
    () => analyzeAkpdClass(visibleQuestions, filteredResponses),
    [visibleQuestions, filteredResponses],
  );

  // Sesi sosiometri aktif
  const activeSession = useMemo(
    () => sociometrySessions.find((s) => s.id === activeSessionId) ?? sociometrySessions[0] ?? null,
    [sociometrySessions, activeSessionId],
  );

  const activeSocStudents = useMemo(() => {
    if (!activeSession) return [];
    return activeStudents.filter((s) => s.class_name === activeSession.class_name);
  }, [activeStudents, activeSession]);

  const activeSocAnalysis = useMemo(() => {
    if (!activeSession) return null;
    let parsed: SociometryChoice[] = [];
    try {
      parsed = JSON.parse(activeSession.choices_json) as SociometryChoice[];
    } catch {
      parsed = [];
    }
    // Gabungkan draft yang sedang diedit bila ada
    const merged: SociometryChoice[] = activeSocStudents.map((st) => {
      const edit = editingChoices[st.id];
      if (edit) {
        return { studentId: st.id, chosenIds: edit.chosen, rejectedIds: edit.rejected };
      }
      return parsed.find((c) => c.studentId === st.id) ?? { studentId: st.id, chosenIds: [], rejectedIds: [] };
    });
    return analyzeSociometry(activeSocStudents, merged);
  }, [activeSession, activeSocStudents, editingChoices]);

  function loadStudentManualAkpd(stId: number) {
    setManualStudentId(stId);
    const existing = responses.find(
      (r) => r.academic_year === academicYear && r.student_id === stId,
    );
    if (existing) {
      try {
        setManualChecked(JSON.parse(existing.answers_json) as string[]);
      } catch {
        setManualChecked([]);
      }
    } else {
      setManualChecked([]);
    }
  }

  async function handleSaveManualAkpd(e: React.FormEvent) {
    e.preventDefault();
    if (!manualStudentId) {
      notify('error', 'Pilih siswa terlebih dahulu.');
      return;
    }
    setSavingAkpd(true);
    try {
      await saveAkpdResponse(db, {
        academic_year: academicYear,
        student_id: manualStudentId,
        answerIds: manualChecked,
        questions,
      });
      await onReload();
      notify('success', 'Respons AKPD siswa berhasil disimpan ke SQLite.');
    } finally {
      setSavingAkpd(false);
    }
  }

  async function handleDownloadAkpdTemplate() {
    const bytes = buildAkpdTemplateXlsxBytes(visibleQuestions, activeStudents);
    const saved = await saveBinaryFile('Template_Impor_AKPD_SI_Guru_BK.xlsx', bytes, {
      name: 'Excel Workbook',
      extensions: ['xlsx'],
    });
    if (saved) notify('success', 'Template Excel AKPD berhasil diunduh.');
  }

  async function handleImportAkpdExcel() {
    try {
      const picked = await pickAndReadBinaryFile({
        name: 'Excel/CSV Hasil AKPD',
        extensions: ['xlsx', 'xls', 'csv'],
      });
      if (!picked) return;
      const { matched, unmatchedNames } = parseAkpdSpreadsheet(picked.data, activeStudents, questions);
      if (matched.length === 0) {
        notify('error', 'Tidak ada baris siswa yang cocok dengan data siswa di database.');
        return;
      }
      for (const row of matched) {
        await saveAkpdResponse(db, {
          academic_year: academicYear,
          student_id: row.studentId,
          answerIds: row.answerIds,
          questions,
        });
      }
      await onReload();
      notify(
        'success',
        `Impor AKPD selesai: ${matched.length} siswa tersimpan${
          unmatchedNames.length ? `, ${unmatchedNames.length} baris tidak cocok nama/NISN` : ''
        }.`,
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal mengimpor file AKPD.');
    }
  }

  async function handleCreateSociometry(e: React.FormEvent) {
    e.preventDefault();
    const targetCls = socClass || classes[0] || '';
    if (!targetCls) {
      notify('error', 'Tambahkan data siswa beserta kelasnya terlebih dahulu di Modul 2.');
      return;
    }
    const newId = await createSociometrySession(db, {
      academic_year: academicYear,
      class_name: targetCls,
      criteria_question: socCriteria.trim() || 'Teman pilihan kelompok',
      max_choices: socMaxChoices,
    });
    await onReload();
    setActiveSessionId(newId);
    setEditingChoices({});
    notify('success', `Sesi sosiometri kelas ${targetCls} dibuat.`);
  }

  function getChoiceForStudent(stId: number): { chosen: number[]; rejected: number[] } {
    if (editingChoices[stId]) return editingChoices[stId];
    if (!activeSession) return { chosen: [], rejected: [] };
    try {
      const list = JSON.parse(activeSession.choices_json) as SociometryChoice[];
      const hit = list.find((c) => c.studentId === stId);
      return { chosen: hit?.chosenIds ?? [], rejected: hit?.rejectedIds ?? [] };
    } catch {
      return { chosen: [], rejected: [] };
    }
  }

  function toggleSocTarget(studentId: number, targetId: number, kind: 'chosen' | 'rejected') {
    if (!activeSession) return;
    const current = getChoiceForStudent(studentId);
    const list = current[kind];
    let next: number[];
    if (list.includes(targetId)) {
      next = list.filter((id) => id !== targetId);
    } else {
      if (kind === 'chosen' && list.length >= activeSession.max_choices) {
        notify('info', `Maksimal ${activeSession.max_choices} pilihan positif per siswa.`);
        return;
      }
      next = [...list, targetId];
    }
    const updated = {
      chosen: kind === 'chosen' ? next : current.chosen.filter((id) => id !== targetId),
      rejected: kind === 'rejected' ? next : current.rejected.filter((id) => id !== targetId),
    };
    setEditingChoices((prev) => ({ ...prev, [studentId]: updated }));
  }

  async function handleSaveSociometryChoices() {
    if (!activeSession) return;
    const payload: SociometryChoice[] = activeSocStudents.map((st) => {
      const c = getChoiceForStudent(st.id);
      return { studentId: st.id, chosenIds: c.chosen, rejectedIds: c.rejected };
    });
    await updateSociometryChoices(db, activeSession.id, payload);
    await onReload();
    setEditingChoices({});
    notify('success', 'Data pilihan sosiometri berhasil disimpan dan Sosiogram diperbarui.');
  }

  const vakPreview = useMemo(() => scoreVakAssessment(vakAnswers), [vakAnswers]);
  const riasecPreview = useMemo(() => scoreRiasecAssessment(riasecAnswers), [riasecAnswers]);
  const dcmPreview = useMemo(() => scoreDcmAssessment(dcmChecked), [dcmChecked]);

  if (kioskMode) {
    return (
      <AkpdKioskView
        schoolName={settings.school_name}
        academicYear={academicYear}
        pinHash={settings.pin_hash}
        students={students}
        questions={visibleQuestions}
        onSubmitStudent={async (stId, answerIds) => {
          await saveAkpdResponse(db, {
            academic_year: academicYear,
            student_id: stId,
            answerIds,
            questions,
          });
          await onReload();
        }}
        onExit={() => setKioskMode(false)}
      />
    );
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Pusat Asesmen & Diagnostik Non-Tes"
        subtitle="Modul 3 — AKPD (Manual, Impor Excel, Mode Kios, QR Wi-Fi Terenkripsi), Sosiometri & Sosiogram, VAK, RIASEC, dan DCM."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setQrModalOpen(true)}
              className={lanStatus.running ? btnPrimary : btnSecondary}
            >
              <QrCode className="h-4 w-4" aria-hidden="true" />
              <span>
                {lanStatus.running
                  ? `QR Wi-Fi Aktif (${lanStatus.submissionCount} masuk)`
                  : 'Bagikan QR Wi-Fi (E2E)'}
              </span>
            </button>
            <label htmlFor="assess-year" className="text-xs font-semibold text-[#475569]">
              Tahun Ajaran:
            </label>
            <select
              id="assess-year"
              className={`${inputCls} w-auto`}
              value={academicYear}
              onChange={(e) => onChangeAcademicYear(e.target.value)}
            >
              <option value="2025/2026">2025/2026</option>
              <option value="2026/2027">2026/2027</option>
              <option value="2027/2028">2027/2028</option>
            </select>
          </div>
        }
      />

      <LanQrModal
        open={qrModalOpen}
        onClose={() => setQrModalOpen(false)}
        defaultInstrument={tab === 'vak_riasec' ? 'VAK' : tab === 'dcm' ? 'DCM' : 'AKPD'}
        schoolName={settings.school_name}
        academicYear={academicYear}
        classes={classes}
        akpdQuestions={visibleQuestions}
        status={lanStatus}
        onStatusChange={onLanStatusChange}
        notify={notify}
      />

      {/* Tab Navigasi Instrumen */}
      <nav aria-label="Pilih Instrumen Asesmen" className="flex flex-wrap gap-2">
        {[
          { key: 'akpd' as AssessmentTab, label: '3.1 Kalkulator AKPD', icon: ClipboardCheck },
          { key: 'sosiometri' as AssessmentTab, label: '3.2 Sosiometri & Sosiogram', icon: Network },
          { key: 'vak_riasec' as AssessmentTab, label: '3.3 VAK & RIASEC Holland', icon: Compass },
          { key: 'dcm' as AssessmentTab, label: '3.4 Daftar Cek Masalah (DCM)', icon: ListChecks },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              aria-current={active ? 'page' : undefined}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                active
                  ? 'bg-[#0F766E] text-white shadow-xs'
                  : 'border border-[#E2E8F0] bg-white text-[#334155] hover:bg-slate-50'
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* ==================== TAB 3.1: AKPD ==================== */}
      {tab === 'akpd' && (
        <div className="space-y-6">
          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <select
                  aria-label="Filter kelas analisis AKPD"
                  className={`${inputCls} w-auto`}
                  value={classFilter}
                  onChange={(e) => setClassFilter(e.target.value)}
                >
                  <option value="ALL">Semua Kelas ({activeStudents.length} siswa)</option>
                  {classes.map((c) => (
                    <option key={c} value={c}>
                      Kelas {c}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter jenjang soal AKPD"
                  className={`${inputCls} w-auto`}
                  value={akpdLevelFilter}
                  onChange={(e) => setAkpdLevelFilter(e.target.value as 'AUTO' | 'ALL')}
                >
                  <option value="AUTO">Sesuai Jenjang Sekolah ({settings.education_level})</option>
                  <option value="ALL">Tampilkan Semua Jenjang (SMP + SMA)</option>
                </select>
                <StatusBadge tone="teal">
                  Responden: <strong className="tabular-nums">{akpdAnalysis.respondentCount}</strong> siswa
                </StatusBadge>
              </div>

              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={handleDownloadAkpdTemplate} className={btnSecondary}>
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>Template Excel AKPD</span>
                </button>
                <button type="button" onClick={handleImportAkpdExcel} className={btnSecondary}>
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  <span>Impor Hasil Excel/Form</span>
                </button>
                <button
                  type="button"
                  onClick={() => setKioskMode(true)}
                  className={btnPrimary}
                >
                  <Monitor className="h-4 w-4" aria-hidden="true" />
                  <span>Buka Mode Kios Siswa</span>
                </button>
              </div>
            </div>
          </Card>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-5">
            {/* Grafik & Ranking Topik */}
            <Card className="p-5 xl:col-span-3">
              <h2 className="text-base font-semibold text-[#0F172A]">
                Persentase Masalah per Bidang Layanan
              </h2>
              <p className="mt-0.5 text-xs text-[#475569]">
                Basis perancangan Prota, Promes, dan RPL Kurikulum Merdeka.
              </p>

              <div className="mt-4 h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={akpdAnalysis.domainStats}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="domain" tick={{ fontSize: 12, fill: '#334155' }} />
                    <YAxis unit="%" domain={[0, 100]} tick={{ fontSize: 11, fill: '#475569' }} />
                    <Tooltip formatter={(v) => [`${v}%`, 'Intensitas Masalah']} />
                    <Bar dataKey="percentage" fill="#0F766E" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>

              <h3 className="mt-6 mb-3 text-sm font-semibold text-[#0F172A]">
                Urutan Topik Prioritas (Klik "Buat RPL" untuk menyusun RPL 1-klik)
              </h3>
              <div className="max-h-96 overflow-y-auto rounded-lg border border-[#E2E8F0]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]">
                    <tr>
                      <th className="px-3 py-2.5">Topik Layanan & Aspek SKKPD</th>
                      <th className="px-2 py-2.5">Bidang</th>
                      <th className="px-2 py-2.5 text-right">%</th>
                      <th className="px-3 py-2.5 text-right">Tindak Lanjut</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {akpdAnalysis.rankedTopics.map((item) => (
                      <tr key={item.questionId} className="hover:bg-slate-50">
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[11px] text-[#64748B]">{item.questionId}</span>
                            {item.isCritical && (
                              <StatusBadge tone="danger" icon={<AlertTriangle className="h-3 w-3" />}>
                                Krisis
                              </StatusBadge>
                            )}
                          </div>
                          <p className="mt-0.5 font-semibold text-[#0F172A]">{item.topic}</p>
                          <p className="text-[11px] text-[#64748B]">{item.skkpdAspect}</p>
                        </td>
                        <td className="px-2 py-2.5 text-[#334155]">{item.domain}</td>
                        <td className="px-2 py-2.5 text-right font-semibold text-[#0F766E] tabular-nums">
                          {item.percentage}%
                          <span className="block text-[10px] font-normal text-[#64748B]">
                            ({item.count} siswa)
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              onCreateRplFromTopic(
                                item,
                                classFilter === 'ALL' ? (classes[0] ?? 'Semua Kelas') : classFilter,
                              )
                            }
                            className={`${btnSecondary} px-2.5 py-1 text-xs`}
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
            </Card>

            {/* Input Manual AKPD */}
            <Card className="p-5 xl:col-span-2">
              <h2 className="text-base font-semibold text-[#0F172A]">Input Manual Jawaban Siswa</h2>
              <p className="mt-0.5 text-xs text-[#475569]">
                Catat atau ubah pilihan AKPD siswa secara individual.
              </p>

              <form onSubmit={handleSaveManualAkpd} className="mt-4 space-y-4">
                <div>
                  <label htmlFor="manual-akpd-student" className={labelCls}>Pilih Siswa *</label>
                  <select
                    id="manual-akpd-student"
                    required
                    className={inputCls}
                    value={manualStudentId}
                    onChange={(e) => loadStudentManualAkpd(Number(e.target.value))}
                  >
                    <option value={0}>-- Pilih siswa --</option>
                    {activeStudents.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.full_name} ({s.class_name})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="max-h-[430px] space-y-2 overflow-y-auto rounded-lg border border-[#E2E8F0] p-3">
                  {visibleQuestions.map((q) => {
                    const checked = manualChecked.includes(q.id);
                    return (
                      <label
                        key={q.id}
                        className={`flex cursor-pointer items-start gap-2.5 rounded-lg p-2 text-xs ${
                          checked ? 'bg-[#F0FDFA] text-[#0F172A]' : 'hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setManualChecked((prev) =>
                              prev.includes(q.id) ? prev.filter((x) => x !== q.id) : [...prev, q.id],
                            )
                          }
                          className="mt-0.5 h-4 w-4 accent-[#0F766E]"
                        />
                        <span>
                          <strong className="text-[#0F766E]">[{q.domain}]</strong> {q.statement}
                          {q.is_critical === 1 && (
                            <span className="ml-1.5 font-semibold text-[#DC2626]">(Krisis)</span>
                          )}
                        </span>
                      </label>
                    );
                  })}
                </div>

                <button type="submit" disabled={!manualStudentId || savingAkpd} className={`${btnPrimary} w-full`}>
                  <Save className="h-4 w-4" aria-hidden="true" />
                  <span>{savingAkpd ? 'Menyimpan...' : `Simpan AKPD (${manualChecked.length} butir)`}</span>
                </button>
              </form>
            </Card>
          </div>
        </div>
      )}

      {/* ==================== TAB 3.2: SOSIOMETRI & SOSIOGRAM ==================== */}
      {tab === 'sosiometri' && (
        <div className="space-y-6">
          <Card className="p-5">
            <h2 className="text-base font-semibold text-[#0F172A]">Buat Sesi Sosiometri Kelas Baru</h2>
            <form onSubmit={handleCreateSociometry} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="sm:col-span-3">
                <label htmlFor="soc-class" className={labelCls}>Kelas *</label>
                <select
                  id="soc-class"
                  className={inputCls}
                  value={socClass || classes[0] || ''}
                  onChange={(e) => setSocClass(e.target.value)}
                >
                  {classes.length === 0 && <option value="">Belum ada kelas</option>}
                  {classes.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-6">
                <label htmlFor="soc-criteria" className={labelCls}>Kriteria Pertanyaan</label>
                <input
                  id="soc-criteria"
                  className={inputCls}
                  value={socCriteria}
                  onChange={(e) => setSocCriteria(e.target.value)}
                />
              </div>
              <div className="sm:col-span-1">
                <label htmlFor="soc-max" className={labelCls}>Maks</label>
                <input
                  id="soc-max"
                  type="number"
                  min={1}
                  max={5}
                  className={inputCls}
                  value={socMaxChoices}
                  onChange={(e) => setSocMaxChoices(Number(e.target.value) || 3)}
                />
              </div>
              <div className="flex items-end sm:col-span-2">
                <button type="submit" className={`${btnPrimary} w-full`}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Buat Sesi</span>
                </button>
              </div>
            </form>
          </Card>

          {sociometrySessions.length === 0 ? (
            <EmptyState
              icon={<Network className="h-6 w-6" />}
              title="Belum Ada Sesi Sosiometri"
              description="Buat sesi sosiometri per kelas di atas untuk mulai memetakan posisi sosial Star, Neglected, Isolated, dan Rejected."
            />
          ) : (
            <div className="space-y-6">
              <Card className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <label htmlFor="soc-pick-session" className="text-xs font-semibold text-[#334155]">
                      Sesi Aktif:
                    </label>
                    <select
                      id="soc-pick-session"
                      className={`${inputCls} w-auto`}
                      value={activeSession?.id ?? 0}
                      onChange={(e) => {
                        setActiveSessionId(Number(e.target.value));
                        setEditingChoices({});
                      }}
                    >
                      {sociometrySessions.map((s) => (
                        <option key={s.id} value={s.id}>
                          Kelas {s.class_name} ({s.academic_year}) — {s.criteria_question}
                        </option>
                      ))}
                    </select>
                  </div>

                  {activeSession && (
                    <div className="flex gap-2">
                      <button type="button" onClick={handleSaveSociometryChoices} className={btnPrimary}>
                        <Save className="h-4 w-4" aria-hidden="true" />
                        <span>Simpan Pilihan Sosiometri</span>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!window.confirm('Hapus sesi sosiometri ini?')) return;
                          await deleteSociometrySession(db, activeSession.id);
                          await onReload();
                        }}
                        aria-label="Hapus sesi sosiometri"
                        className={btnDanger}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>
              </Card>

              {activeSession && activeSocAnalysis && (
                <>
                  <Card className="p-5">
                    <h2 className="mb-3 text-base font-semibold text-[#0F172A]">
                      Grafik Sosiogram Interaktif — Kelas {activeSession.class_name}
                    </h2>
                    <SociogramGraph analysis={activeSocAnalysis} />
                  </Card>

                  <Card className="p-5">
                    <h2 className="mb-1 text-base font-semibold text-[#0F172A]">
                      Input Pilihan Teman per Siswa (Maks {activeSession.max_choices} pilihan positif)
                    </h2>
                    <p className="mb-4 text-xs text-[#475569]">
                      Klik nama teman untuk memilih (+) atau tandai kurang disukai (-) sebagai deteksi penolakan/bullying.
                    </p>
                    <div className="space-y-3">
                      {activeSocStudents.map((st) => {
                        const ch = getChoiceForStudent(st.id);
                        const peers = activeSocStudents.filter((p) => p.id !== st.id);
                        return (
                          <div key={st.id} className="rounded-xl border border-[#E2E8F0] p-3">
                            <p className="text-sm font-semibold text-[#0F172A]">{st.full_name}</p>
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {peers.map((peer) => {
                                const isPos = ch.chosen.includes(peer.id);
                                const isNeg = ch.rejected.includes(peer.id);
                                return (
                                  <div key={peer.id} className="inline-flex items-center overflow-hidden rounded-lg border border-[#CBD5E1] text-xs">
                                    <button
                                      type="button"
                                      onClick={() => toggleSocTarget(st.id, peer.id, 'chosen')}
                                      className={`px-2 py-1 font-medium transition ${
                                        isPos
                                          ? 'bg-[#0F766E] text-white'
                                          : 'bg-white text-[#334155] hover:bg-slate-50'
                                      }`}
                                      title={`Pilih ${peer.full_name} (+)`}
                                    >
                                      {isPos ? '✓ ' : '+ '}
                                      {peer.full_name.split(' ')[0]}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => toggleSocTarget(st.id, peer.id, 'rejected')}
                                      aria-label={`Tandai penolakan ke ${peer.full_name}`}
                                      title={`Kurang disukai / Tolak (-)`}
                                      className={`border-l border-[#CBD5E1] px-1.5 py-1 font-bold transition ${
                                        isNeg
                                          ? 'bg-[#DC2626] text-white'
                                          : 'bg-slate-50 text-[#64748B] hover:bg-red-50 hover:text-[#DC2626]'
                                      }`}
                                    >
                                      −
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </Card>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 3.3: VAK & RIASEC ==================== */}
      {tab === 'vak_riasec' && (
        <div className="space-y-6">
          <Card className="p-4">
            <div className="flex flex-wrap items-center gap-3">
              <label htmlFor="vak-student" className="text-xs font-semibold text-[#334155]">
                Siswa yang Diasesmen:
              </label>
              <select
                id="vak-student"
                className={`${inputCls} max-w-sm`}
                value={careerStudentId}
                onChange={(e) => setCareerStudentId(Number(e.target.value))}
              >
                <option value={0}>-- Pilih siswa --</option>
                {activeStudents.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.full_name} ({s.class_name})
                  </option>
                ))}
              </select>
            </div>
          </Card>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            {/* VAK */}
            <Card className="p-5">
              <h2 className="text-base font-semibold text-[#0F172A]">Asesmen Gaya Belajar (VAK)</h2>
              <p className="mt-0.5 text-xs text-[#475569]">
                Skala 0 (Tidak sesuai), 1 (Kadang), 2 (Sangat sesuai).
              </p>

              <div className="mt-4 space-y-2.5">
                {VAK_QUESTIONS.map((q, idx) => (
                  <div key={q.id} className="rounded-lg border border-[#E2E8F0] p-3 text-xs">
                    <p className="font-medium text-[#0F172A]">
                      {idx + 1}. {q.statement}
                    </p>
                    <div className="mt-2 flex gap-2">
                      {[
                        { val: 0, text: 'Tidak (0)' },
                        { val: 1, text: 'Kadang (1)' },
                        { val: 2, text: 'Sangat (2)' },
                      ].map((opt) => (
                        <button
                          key={opt.val}
                          type="button"
                          onClick={() => setVakAnswers((p) => ({ ...p, [q.id]: opt.val }))}
                          className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                            (vakAnswers[q.id] ?? -1) === opt.val
                              ? 'border-[#0F766E] bg-[#0F766E] text-white'
                              : 'border-[#CBD5E1] bg-white text-[#334155]'
                          }`}
                        >
                          {opt.text}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              <div className="mt-4 rounded-xl border border-[#99F6E4] bg-[#F0FDFA] p-3.5 text-xs">
                <p className="font-bold text-[#0F766E]">Hasil Gaya Belajar: {vakPreview.summary}</p>
                <p className="mt-1 text-[#334155] tabular-nums">
                  Visual: {vakPreview.scores.Visual} • Auditori: {vakPreview.scores.Auditori} • Kinestetik:{' '}
                  {vakPreview.scores.Kinestetik}
                </p>
                {vakPreview.recommendation && (
                  <p className="mt-1.5 text-[#0F172A]">{vakPreview.recommendation}</p>
                )}
              </div>

              <button
                type="button"
                disabled={!careerStudentId}
                onClick={async () => {
                  await saveOtherAssessment(db, {
                    student_id: careerStudentId,
                    assessment_type: 'VAK',
                    result_summary: vakPreview.summary,
                    detail: vakPreview,
                  });
                  await onReload();
                  notify('success', 'Hasil asesmen VAK siswa disimpan ke SQLite.');
                }}
                className={`${btnPrimary} mt-4 w-full`}
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                <span>Simpan Hasil VAK Siswa</span>
              </button>
            </Card>

            {/* RIASEC Holland */}
            <Card className="p-5">
              <h2 className="text-base font-semibold text-[#0F172A]">Asesmen Minat Karier (RIASEC Holland)</h2>
              <p className="mt-0.5 text-xs text-[#475569]">
                Pemetaan mata pelajaran pilihan Fase F SMA & program studi/karier.
              </p>

              <div className="mt-4 space-y-2.5">
                {RIASEC_QUESTIONS.map((q, idx) => (
                  <div key={q.id} className="rounded-lg border border-[#E2E8F0] p-3 text-xs">
                    <p className="font-medium text-[#0F172A]">
                      {idx + 1}. {q.statement}{' '}
                      <span className="text-[#0F766E]">[{q.code}]</span>
                    </p>
                    <div className="mt-2 flex gap-2">
                      {[
                        { val: 0, text: 'Tidak (0)' },
                        { val: 1, text: 'Cukup (1)' },
                        { val: 2, text: 'Sangat Suka (2)' },
                      ].map((opt) => (
                        <button
                          key={opt.val}
                          type="button"
                          onClick={() => setRiasecAnswers((p) => ({ ...p, [q.id]: opt.val }))}
                          className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                            (riasecAnswers[q.id] ?? -1) === opt.val
                              ? 'border-[#0F766E] bg-[#0F766E] text-white'
                              : 'border-[#CBD5E1] bg-white text-[#334155]'
                          }`}
                        >
                          {opt.text}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              <div className="mt-4 rounded-xl border border-[#99F6E4] bg-[#F0FDFA] p-3.5 text-xs">
                <p className="font-bold text-[#0F766E]">{riasecPreview.summary}</p>
                <p className="mt-1 text-[#0F172A]">
                  Rekomendasi Jurusan: {riasecPreview.ranked[0].majors}
                </p>
              </div>

              <button
                type="button"
                disabled={!careerStudentId}
                onClick={async () => {
                  await saveOtherAssessment(db, {
                    student_id: careerStudentId,
                    assessment_type: 'RIASEC',
                    result_summary: riasecPreview.summary,
                    detail: riasecPreview,
                  });
                  await onReload();
                  notify('success', 'Hasil minat karier RIASEC disimpan ke SQLite.');
                }}
                className={`${btnPrimary} mt-4 w-full`}
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                <span>Simpan Hasil RIASEC Siswa</span>
              </button>
            </Card>
          </div>
        </div>
      )}

      {/* ==================== TAB 3.4: DCM 10 BIDANG ==================== */}
      {tab === 'dcm' && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
          <Card className="p-5 xl:col-span-2">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">
                  Daftar Cek Masalah (DCM) — Skrining 10 Bidang Masalah
                </h2>
                <p className="text-xs text-[#475569]">
                  Centang pernyataan masalah yang dialami siswa pada 10 bidang kehidupan remaja.
                </p>
              </div>
              <select
                aria-label="Pilih siswa untuk DCM"
                className={`${inputCls} w-auto min-w-[220px]`}
                value={dcmStudentId}
                onChange={(e) => setDcmStudentId(Number(e.target.value))}
              >
                <option value={0}>-- Pilih siswa --</option>
                {activeStudents.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.full_name} ({s.class_name})
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {Array.from(new Set(DCM_ITEMS.map((d) => d.domain))).map((domain) => (
                <div key={domain} className="rounded-xl border border-[#E2E8F0] p-3.5">
                  <h3 className="mb-2 text-xs font-bold text-[#0F766E]">{domain}</h3>
                  <div className="space-y-2">
                    {DCM_ITEMS.filter((d) => d.domain === domain).map((item) => {
                      const checked = dcmChecked.includes(item.id);
                      return (
                        <label
                          key={item.id}
                          className={`flex cursor-pointer items-start gap-2 rounded p-1.5 text-xs ${
                            checked ? 'bg-[#F0FDFA] text-[#0F172A]' : 'hover:bg-slate-50'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setDcmChecked((prev) =>
                                prev.includes(item.id)
                                  ? prev.filter((x) => x !== item.id)
                                  : [...prev, item.id],
                              )
                            }
                            className="mt-0.5 h-4 w-4 accent-[#0F766E]"
                          />
                          <span>{item.statement}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </Card>

          <Card className="p-5">
            <h2 className="text-base font-semibold text-[#0F172A]">Ringkasan Skrining DCM</h2>
            <p className="mt-1 text-xs font-semibold text-[#0F766E]">{dcmPreview.summary}</p>
            <div className="mt-4 space-y-2.5">
              {dcmPreview.breakdown.map((b) => (
                <div key={b.domain} className="text-xs">
                  <div className="flex justify-between">
                    <span className="text-[#334155]">{b.domain}</span>
                    <span className="font-semibold text-[#0F172A] tabular-nums">{b.percentage}%</span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-[#0F766E]"
                      style={{ width: `${b.percentage}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>

            <button
              type="button"
              disabled={!dcmStudentId}
              onClick={async () => {
                await saveOtherAssessment(db, {
                  student_id: dcmStudentId,
                  assessment_type: 'DCM',
                  result_summary: dcmPreview.summary,
                  detail: dcmPreview,
                });
                await onReload();
                setDcmChecked([]);
                notify('success', 'Hasil skrining DCM berhasil disimpan ke SQLite.');
              }}
              className={`${btnPrimary} mt-5 w-full`}
            >
              <Save className="h-4 w-4" aria-hidden="true" />
              <span>Simpan Hasil DCM</span>
            </button>

            <div className="mt-6 border-t border-[#E2E8F0] pt-4">
              <h3 className="text-xs font-semibold text-[#0F172A]">Riwayat Asesmen VAK / RIASEC / DCM</h3>
              <ul className="mt-2 max-h-56 space-y-2 overflow-y-auto text-xs">
                {otherAssessments.slice(0, 8).map((a) => {
                  const st = students.find((s) => s.id === a.student_id);
                  return (
                    <li key={a.id} className="rounded-lg bg-[#F8FAFC] p-2">
                      <span className="font-semibold text-[#0F766E]">{a.assessment_type}</span> —{' '}
                      <span className="font-medium text-[#0F172A]">{st?.full_name ?? 'Siswa'}</span>
                      <p className="mt-0.5 text-[#475569]">{a.result_summary}</p>
                    </li>
                  );
                })}
              </ul>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
