import { useEffect, useMemo, useState } from 'react';
import {
  CalendarRange,
  FileDown,
  FilePlus2,
  FileText,
  Printer,
  Save,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  SKKPD_ASPECTS,
  inferAkpdPackageKey,
  type ServiceComponent,
  type ServiceDomain,
} from '../data/bkInstruments';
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
import { deleteRplDocument, saveRplDocument } from '../db/queries';
import {
  analyzeAkpdClass,
  generateProtaPromes,
  generateRplDraft,
  type ProtaPromesEntry,
} from '../lib/bkLogic';
import {
  buildProtaDocxBytes,
  buildProtaPdfBytes,
  buildRplDocxBytes,
  buildRplPdfBytes,
} from '../lib/exporters';
import { saveBinaryFile } from '../lib/files';
import type {
  AkpdQuestionRow,
  AkpdResponse,
  RplDocument,
  RplEvaluation,
  RplSteps,
  SchoolSettings,
  Student,
} from '../types/models';

export interface PrefillRplRequest {
  topic: string;
  domain: ServiceDomain;
  component: ServiceComponent;
  skkpdAspect: string;
  targetClass: string;
}

export function ProgramRplPage({
  db,
  settings,
  students,
  questions,
  responses,
  rplDocuments,
  academicYear,
  prefillRpl,
  onClearPrefill,
  onReload,
  notify,
}: {
  db: SqlExecutor;
  settings: SchoolSettings;
  students: Student[];
  questions: AkpdQuestionRow[];
  responses: AkpdResponse[];
  rplDocuments: RplDocument[];
  academicYear: string;
  prefillRpl: PrefillRplRequest | null;
  onClearPrefill: () => void;
  onReload: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [tab, setTab] = useState<'prota' | 'rpl'>(prefillRpl ? 'rpl' : 'prota');
  const [protaClass, setProtaClass] = useState('ALL');
  const [protaSemesterFilter, setProtaSemesterFilter] = useState<'ALL' | 'Ganjil' | 'Genap'>('ALL');
  const [customProta, setCustomProta] = useState<ProtaPromesEntry[] | null>(null);

  // Editor RPL
  const [editingId, setEditingId] = useState<number | undefined>(undefined);
  const [semester, setSemester] = useState<'Ganjil' | 'Genap'>('Ganjil');
  const [targetClass, setTargetClass] = useState('X-A');
  const [component, setComponent] = useState<ServiceComponent>('Layanan Dasar');
  const [domain, setDomain] = useState<ServiceDomain>('Pribadi');
  const [topic, setTopic] = useState('');
  const [skkpdGoal, setSkkpdGoal] = useState<string>(SKKPD_ASPECTS[2]);
  const [purpose, setPurpose] = useState('');
  const [method, setMethod] = useState('');
  const [media, setMedia] = useState('');
  const [steps, setSteps] = useState<RplSteps>({
    durasi: '1 × 45 Menit',
    apersepsi: '',
    inti: '',
    penutup: '',
  });
  const [lkpdText, setLkpdText] = useState('');
  const [evaluation, setEvaluation] = useState<RplEvaluation>({ proses: '', hasil: '' });
  const [savingRpl, setSavingRpl] = useState(false);

  const activeStudents = useMemo(() => students.filter((s) => s.status === 'Aktif'), [students]);
  const classes = useMemo(
    () => Array.from(new Set(activeStudents.map((s) => s.class_name))).sort((a, b) => a.localeCompare(b)),
    [activeStudents],
  );

  const visibleQuestions = useMemo(() => {
    if (protaClass !== 'ALL') {
      const pkgKey = inferAkpdPackageKey(settings.education_level, protaClass);
      const pkgRows = questions.filter((q) => q.package_key === pkgKey);
      if (pkgRows.length > 0) return pkgRows;
    }
    return questions.filter((q) => q.level === 'ALL' || q.level === settings.education_level);
  }, [questions, protaClass, settings.education_level]);

  const filteredAkpdResponses = useMemo(() => {
    const allowedIds = new Set(
      (protaClass === 'ALL' ? activeStudents : activeStudents.filter((s) => s.class_name === protaClass)).map(
        (s) => s.id,
      ),
    );
    return responses.filter((r) => r.academic_year === academicYear && allowedIds.has(r.student_id));
  }, [responses, academicYear, protaClass, activeStudents]);

  const akpdAnalysis = useMemo(
    () => analyzeAkpdClass(visibleQuestions, filteredAkpdResponses),
    [visibleQuestions, filteredAkpdResponses],
  );

  const generatedProta = useMemo(() => {
    const label = protaClass === 'ALL' ? `Semua Kelas ${settings.education_level}` : `Kelas ${protaClass}`;
    return customProta ?? generateProtaPromes(akpdAnalysis.rankedTopics, label);
  }, [customProta, akpdAnalysis.rankedTopics, protaClass, settings.education_level]);

  const displayedProta = useMemo(() => {
    if (protaSemesterFilter === 'ALL') return generatedProta;
    return generatedProta.filter((e) => e.semester === protaSemesterFilter);
  }, [generatedProta, protaSemesterFilter]);

  function applyRplTemplate(req: PrefillRplRequest) {
    const draft = generateRplDraft({
      topic: req.topic,
      domain: req.domain,
      component: req.component,
      skkpdGoal: req.skkpdAspect,
      targetClass: req.targetClass,
      academicYear,
      semester,
    });
    setEditingId(undefined);
    setTargetClass(req.targetClass);
    setComponent(req.component);
    setDomain(req.domain);
    setTopic(req.topic);
    setSkkpdGoal(req.skkpdAspect);
    setPurpose(draft.purpose);
    setMethod(draft.method);
    setMedia(draft.media);
    setSteps(draft.steps);
    setLkpdText(draft.lkpdText);
    setEvaluation(draft.evaluation);
    setTab('rpl');
  }

  useEffect(() => {
    if (prefillRpl) {
      applyRplTemplate(prefillRpl);
      onClearPrefill();
    }
  }, [prefillRpl]);

  // Pastikan draf awal terisi bila editor masih kosong
  useEffect(() => {
    if (!topic && akpdAnalysis.rankedTopics[0]) {
      const top = akpdAnalysis.rankedTopics[0];
      const draft = generateRplDraft({
        topic: top.topic,
        domain: top.domain,
        component: top.recommendedComponent,
        skkpdGoal: top.skkpdAspect,
        targetClass: classes[0] ?? 'Semua Kelas',
        academicYear,
        semester,
      });
      setTargetClass(classes[0] ?? 'Semua Kelas');
      setComponent(top.recommendedComponent);
      setDomain(top.domain);
      setTopic(top.topic);
      setSkkpdGoal(top.skkpdAspect);
      setPurpose(draft.purpose);
      setMethod(draft.method);
      setMedia(draft.media);
      setSteps(draft.steps);
      setLkpdText(draft.lkpdText);
      setEvaluation(draft.evaluation);
    }
  }, [akpdAnalysis.rankedTopics, classes]);

  function loadSavedRpl(doc: RplDocument) {
    setEditingId(doc.id);
    setSemester(doc.semester);
    setTargetClass(doc.target_class);
    setComponent(doc.service_component);
    setDomain(doc.service_domain);
    setTopic(doc.topic);
    setSkkpdGoal(doc.skkpd_goal);
    setPurpose(doc.purpose);
    setMethod(doc.method);
    setMedia(doc.media);
    try {
      setSteps(JSON.parse(doc.steps_json) as RplSteps);
    } catch {
      setSteps({ durasi: '1 × 45 Menit', apersepsi: '', inti: '', penutup: '' });
    }
    setLkpdText(doc.lkpd_text);
    try {
      setEvaluation(JSON.parse(doc.evaluation_json) as RplEvaluation);
    } catch {
      setEvaluation({ proses: '', hasil: '' });
    }
    setTab('rpl');
  }

  function currentRplAsModel(): RplDocument {
    return {
      id: editingId ?? 0,
      academic_year: academicYear,
      semester,
      target_class: targetClass,
      service_component: component,
      service_domain: domain,
      topic,
      skkpd_goal: skkpdGoal,
      purpose,
      method,
      media,
      steps_json: JSON.stringify(steps),
      lkpd_text: lkpdText,
      evaluation_json: JSON.stringify(evaluation),
      created_at: new Date().toISOString(),
    };
  }

  async function handleSaveRpl(e: React.FormEvent) {
    e.preventDefault();
    if (!topic.trim()) {
      notify('error', 'Topik layanan RPL wajib diisi.');
      return;
    }
    setSavingRpl(true);
    try {
      const savedId = await saveRplDocument(db, {
        id: editingId,
        academic_year: academicYear,
        semester,
        target_class: targetClass.trim() || 'Semua Kelas',
        service_component: component,
        service_domain: domain,
        topic: topic.trim(),
        skkpd_goal: skkpdGoal,
        purpose,
        method,
        media,
        steps,
        lkpd_text: lkpdText,
        evaluation,
      });
      setEditingId(savedId);
      await onReload();
      notify('success', 'RPL Kurikulum Merdeka beserta LKPD & Evaluasi tersimpan ke SQLite.');
    } finally {
      setSavingRpl(false);
    }
  }

  async function handleExportRplDocx(doc = currentRplAsModel()) {
    const safeName = (doc.topic || 'RPL_BK').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40);
    const bytes = await buildRplDocxBytes(doc, settings);
    const saved = await saveBinaryFile(`RPL_${safeName}.docx`, bytes, {
      name: 'Microsoft Word Document',
      extensions: ['docx'],
    });
    if (saved) notify('success', 'Dokumen Word (.docx) RPL berhasil diekspor.');
  }

  async function handleExportRplPdf(doc = currentRplAsModel()) {
    const safeName = (doc.topic || 'RPL_BK').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40);
    const bytes = buildRplPdfBytes(doc, settings);
    const saved = await saveBinaryFile(`RPL_${safeName}.pdf`, bytes, {
      name: 'Dokumen PDF',
      extensions: ['pdf'],
    });
    if (saved) notify('success', 'Dokumen PDF RPL berhasil diekspor.');
  }

  async function handleExportProta(format: 'docx' | 'pdf') {
    const targetLabel = protaClass === 'ALL' ? 'Semua Kelas' : `Kelas ${protaClass}`;
    if (format === 'docx') {
      const bytes = await buildProtaDocxBytes(
        displayedProta,
        { academicYear, targetClass: targetLabel },
        settings,
      );
      const saved = await saveBinaryFile(`Prota_Promes_BK_${academicYear.replace('/', '-')}.docx`, bytes, {
        name: 'Microsoft Word Document',
        extensions: ['docx'],
      });
      if (saved) notify('success', 'Prota & Promes BK (.docx) berhasil diekspor.');
    } else {
      const bytes = buildProtaPdfBytes(
        displayedProta,
        { academicYear, targetClass: targetLabel },
        settings,
      );
      const saved = await saveBinaryFile(`Prota_Promes_BK_${academicYear.replace('/', '-')}.pdf`, bytes, {
        name: 'Dokumen PDF',
        extensions: ['pdf'],
      });
      if (saved) notify('success', 'Prota & Promes BK (.pdf) berhasil diekspor.');
    }
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Perencanaan Program (Prota/Promes) & Generator RPL"
        subtitle="Modul 4 — Tarik topik AKPD otomatis menjadi matriks Prota/Promes dan RPL Kurikulum Merdeka siap cetak."
      />

      <nav aria-label="Submenu Program dan RPL" className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setTab('prota')}
          aria-current={tab === 'prota' ? 'page' : undefined}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium ${
            tab === 'prota'
              ? 'bg-[#0F766E] text-white shadow-xs'
              : 'border border-[#E2E8F0] bg-white text-[#334155] hover:bg-slate-50'
          }`}
        >
          <CalendarRange className="h-4 w-4" aria-hidden="true" />
          <span>4.1 Auto-Prota & Promes BK</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('rpl')}
          aria-current={tab === 'rpl' ? 'page' : undefined}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium ${
            tab === 'rpl'
              ? 'bg-[#0F766E] text-white shadow-xs'
              : 'border border-[#E2E8F0] bg-white text-[#334155] hover:bg-slate-50'
          }`}
        >
          <FileText className="h-4 w-4" aria-hidden="true" />
          <span>4.2 Generator RPL + LKPD ({rplDocuments.length})</span>
        </button>
      </nav>

      {/* ==================== TAB 4.1 PROTA & PROMES ==================== */}
      {tab === 'prota' && (
        <div className="space-y-5">
          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <select
                  aria-label="Filter sasaran kelas Prota"
                  className={`${inputCls} w-auto`}
                  value={protaClass}
                  onChange={(e) => {
                    setProtaClass(e.target.value);
                    setCustomProta(null);
                  }}
                >
                  <option value="ALL">Semua Kelas ({settings.education_level})</option>
                  {classes.map((c) => (
                    <option key={c} value={c}>
                      Kelas {c}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter semester Promes"
                  className={`${inputCls} w-auto`}
                  value={protaSemesterFilter}
                  onChange={(e) => setProtaSemesterFilter(e.target.value as 'ALL' | 'Ganjil' | 'Genap')}
                >
                  <option value="ALL">Prota Lengkap (Ganjil + Genap)</option>
                  <option value="Ganjil">Promes Ganjil (Jul–Des)</option>
                  <option value="Genap">Promes Genap (Jan–Jun)</option>
                </select>
                <StatusBadge tone="teal">
                  Basis AKPD: <strong className="tabular-nums">{akpdAnalysis.respondentCount}</strong> responden
                </StatusBadge>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setCustomProta(null);
                    notify('info', 'Matriks Prota/Promes disegarkan dari peringkat AKPD terbaru.');
                  }}
                  className={btnSecondary}
                >
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                  <span>Susun Ulang dari AKPD</span>
                </button>
                <button type="button" onClick={() => handleExportProta('docx')} className={btnSecondary}>
                  <FileDown className="h-4 w-4" aria-hidden="true" />
                  <span>Ekspor Word (.docx)</span>
                </button>
                <button type="button" onClick={() => handleExportProta('pdf')} className={btnPrimary}>
                  <Printer className="h-4 w-4" aria-hidden="true" />
                  <span>Ekspor PDF</span>
                </button>
              </div>
            </div>
          </Card>

          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]">
                  <tr>
                    <th className="px-4 py-3">Komponen Layanan (POP BK)</th>
                    <th className="px-3 py-3">Bidang</th>
                    <th className="px-3 py-3">Topik Prioritas & SKKPD</th>
                    <th className="px-3 py-3">Semester / Bulan</th>
                    <th className="px-3 py-3 text-right">RPL</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {displayedProta.map((entry) => (
                    <tr key={entry.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-medium text-[#0F172A]">
                        <StatusBadge
                          tone={entry.component === 'Layanan Responsif' ? 'danger' : 'teal'}
                        >
                          {entry.component}
                        </StatusBadge>
                      </td>
                      <td className="px-3 py-3 text-[#334155]">{entry.domain}</td>
                      <td className="px-3 py-3">
                        <p className="font-semibold text-[#0F172A]">{entry.topic}</p>
                        <p className="text-[11px] text-[#64748B]">
                          {entry.skkpdAspect}
                          {entry.priorityPercentage > 0 ? ` • Urgensi AKPD ${entry.priorityPercentage}%` : ''}
                        </p>
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex items-center gap-1.5">
                          <select
                            aria-label={`Semester ${entry.topic}`}
                            className="rounded border border-[#CBD5E1] bg-white px-2 py-1 text-xs"
                            value={entry.semester}
                            onChange={(e) => {
                              const nextSem = e.target.value as 'Ganjil' | 'Genap';
                              setCustomProta(
                                generatedProta.map((item) =>
                                  item.id === entry.id
                                    ? {
                                        ...item,
                                        semester: nextSem,
                                        month: nextSem === 'Ganjil' ? 'Agustus' : 'Februari',
                                      }
                                    : item,
                                ),
                              );
                            }}
                          >
                            <option value="Ganjil">Ganjil</option>
                            <option value="Genap">Genap</option>
                          </select>
                          <input
                            aria-label={`Bulan ${entry.topic}`}
                            className="w-24 rounded border border-[#CBD5E1] bg-white px-2 py-1 text-xs"
                            value={entry.month}
                            onChange={(e) => {
                              const val = e.target.value;
                              setCustomProta(
                                generatedProta.map((item) =>
                                  item.id === entry.id ? { ...item, month: val } : item,
                                ),
                              );
                            }}
                          />
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            applyRplTemplate({
                              topic: entry.topic,
                              domain: entry.domain,
                              component: entry.component,
                              skkpdAspect: entry.skkpdAspect,
                              targetClass: protaClass === 'ALL' ? (classes[0] ?? 'Semua Kelas') : protaClass,
                            })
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
        </div>
      )}

      {/* ==================== TAB 4.2 GENERATOR RPL + LKPD ==================== */}
      {tab === 'rpl' && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
          <form onSubmit={handleSaveRpl} className="space-y-4 xl:col-span-2">
            <Card className="p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-[#0F172A]">
                  {editingId ? 'Edit Dokumen RPL Tersimpan' : 'Generator RPL 1-Klik (Kurikulum Merdeka)'}
                </h2>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => handleExportRplDocx()} className={btnSecondary}>
                    <FileDown className="h-4 w-4" aria-hidden="true" />
                    <span>Word (.docx)</span>
                  </button>
                  <button type="button" onClick={() => handleExportRplPdf()} className={btnSecondary}>
                    <Printer className="h-4 w-4" aria-hidden="true" />
                    <span>PDF</span>
                  </button>
                </div>
              </div>

              {/* Pemilih Cepat dari AKPD */}
              <div className="mb-5 rounded-xl border border-[#99F6E4] bg-[#F0FDFA] p-3.5">
                <label htmlFor="rpl-akpd-pick" className={labelCls}>
                  Isi Otomatis dari Topik Prioritas AKPD:
                </label>
                <div className="flex flex-wrap gap-2">
                  <select
                    id="rpl-akpd-pick"
                    className={`${inputCls} flex-1`}
                    defaultValue=""
                    onChange={(e) => {
                      const hit = akpdAnalysis.rankedTopics.find((t) => t.questionId === e.target.value);
                      if (!hit) return;
                      applyRplTemplate({
                        topic: hit.topic,
                        domain: hit.domain,
                        component: hit.recommendedComponent,
                        skkpdAspect: hit.skkpdAspect,
                        targetClass: targetClass || classes[0] || 'Semua Kelas',
                      });
                      notify('info', 'Struktur RPL, LKPD & Evaluasi terisi otomatis.');
                    }}
                  >
                    <option value="">-- Pilih topik hasil analisis AKPD --</option>
                    {akpdAnalysis.rankedTopics.map((t) => (
                      <option key={t.questionId} value={t.questionId}>
                        [{t.percentage}% • {t.domain}] {t.topic}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label htmlFor="rpl-topic" className={labelCls}>Topik / Tema Layanan *</label>
                  <input
                    id="rpl-topic"
                    required
                    className={inputCls}
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="rpl-class" className={labelCls}>Sasaran Kelas</label>
                  <input
                    id="rpl-class"
                    className={inputCls}
                    value={targetClass}
                    onChange={(e) => setTargetClass(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="rpl-semester" className={labelCls}>Semester ({academicYear})</label>
                  <select
                    id="rpl-semester"
                    className={inputCls}
                    value={semester}
                    onChange={(e) => setSemester(e.target.value as 'Ganjil' | 'Genap')}
                  >
                    <option value="Ganjil">Ganjil</option>
                    <option value="Genap">Genap</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="rpl-comp" className={labelCls}>Komponen Layanan</label>
                  <select
                    id="rpl-comp"
                    className={inputCls}
                    value={component}
                    onChange={(e) => setComponent(e.target.value as ServiceComponent)}
                  >
                    <option value="Layanan Dasar">Layanan Dasar</option>
                    <option value="Layanan Responsif">Layanan Responsif</option>
                    <option value="Perencanaan Individual">Perencanaan Individual</option>
                    <option value="Dukungan Sistem">Dukungan Sistem</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="rpl-domain" className={labelCls}>Bidang Layanan</label>
                  <select
                    id="rpl-domain"
                    className={inputCls}
                    value={domain}
                    onChange={(e) => setDomain(e.target.value as ServiceDomain)}
                  >
                    <option value="Pribadi">Pribadi</option>
                    <option value="Sosial">Sosial</option>
                    <option value="Belajar">Belajar</option>
                    <option value="Karier">Karier</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="rpl-skkpd" className={labelCls}>Capaian Layanan / Aspek SKKPD</label>
                  <select
                    id="rpl-skkpd"
                    className={inputCls}
                    value={skkpdGoal}
                    onChange={(e) => setSkkpdGoal(e.target.value)}
                  >
                    {SKKPD_ASPECTS.map((asp) => (
                      <option key={asp} value={asp}>
                        {asp}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="rpl-purpose" className={labelCls}>Tujuan Layanan</label>
                  <textarea
                    id="rpl-purpose"
                    rows={2}
                    className={inputCls}
                    value={purpose}
                    onChange={(e) => setPurpose(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="rpl-method" className={labelCls}>Metode / Teknik</label>
                  <input
                    id="rpl-method"
                    className={inputCls}
                    value={method}
                    onChange={(e) => setMethod(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="rpl-media" className={labelCls}>Media / Alat</label>
                  <input
                    id="rpl-media"
                    className={inputCls}
                    value={media}
                    onChange={(e) => setMedia(e.target.value)}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="rpl-aper" className={labelCls}>Langkah Kegiatan — Pendahuluan</label>
                  <textarea
                    id="rpl-aper"
                    rows={3}
                    className={inputCls}
                    value={steps.apersepsi}
                    onChange={(e) => setSteps({ ...steps, apersepsi: e.target.value })}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="rpl-inti" className={labelCls}>Langkah Kegiatan — Inti</label>
                  <textarea
                    id="rpl-inti"
                    rows={4}
                    className={inputCls}
                    value={steps.inti}
                    onChange={(e) => setSteps({ ...steps, inti: e.target.value })}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="rpl-tutup" className={labelCls}>Langkah Kegiatan — Penutup</label>
                  <textarea
                    id="rpl-tutup"
                    rows={3}
                    className={inputCls}
                    value={steps.penutup}
                    onChange={(e) => setSteps({ ...steps, penutup: e.target.value })}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="rpl-lkpd" className={labelCls}>Draf LKPD (Lembar Kerja Peserta Didik)</label>
                  <textarea
                    id="rpl-lkpd"
                    rows={5}
                    className={inputCls}
                    value={lkpdText}
                    onChange={(e) => setLkpdText(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="rpl-ev-p" className={labelCls}>Evaluasi Proses</label>
                  <textarea
                    id="rpl-ev-p"
                    rows={3}
                    className={inputCls}
                    value={evaluation.proses}
                    onChange={(e) => setEvaluation({ ...evaluation, proses: e.target.value })}
                  />
                </div>
                <div>
                  <label htmlFor="rpl-ev-h" className={labelCls}>Evaluasi Hasil</label>
                  <textarea
                    id="rpl-ev-h"
                    rows={3}
                    className={inputCls}
                    value={evaluation.hasil}
                    onChange={(e) => setEvaluation({ ...evaluation, hasil: e.target.value })}
                  />
                </div>
              </div>

              <div className="mt-5 flex justify-end gap-2">
                {editingId && (
                  <button
                    type="button"
                    onClick={() => setEditingId(undefined)}
                    className={btnSecondary}
                  >
                    Simpan Sebagai Salinan Baru
                  </button>
                )}
                <button type="submit" disabled={savingRpl} className={btnPrimary}>
                  <Save className="h-4 w-4" aria-hidden="true" />
                  <span>{savingRpl ? 'Menyimpan...' : 'Simpan RPL ke SQLite'}</span>
                </button>
              </div>
            </Card>
          </form>

          {/* Arsip RPL Tersimpan */}
          <Card className="p-5">
            <h2 className="text-base font-semibold text-[#0F172A]">Arsip RPL Tersimpan</h2>
            <p className="mt-0.5 text-xs text-[#475569]">
              Klik untuk menyunting atau mengekspor ulang ke Word/PDF ber-kop sekolah.
            </p>

            {rplDocuments.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  icon={<FileText className="h-6 w-6" />}
                  title="Belum Ada RPL Tersimpan"
                  description="Gunakan formulir di samping untuk menyusun dan menyimpan RPL pertama Anda."
                />
              </div>
            ) : (
              <ul className="mt-4 space-y-2.5">
                {rplDocuments.map((doc) => (
                  <li
                    key={doc.id}
                    className={`rounded-xl border p-3 ${
                      editingId === doc.id
                        ? 'border-[#0F766E] bg-[#F0FDFA]'
                        : 'border-[#E2E8F0] bg-white'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => loadSavedRpl(doc)}
                        className="text-left focus:outline-none"
                      >
                        <p className="text-xs font-semibold text-[#0F766E]">
                          {doc.service_component} • {doc.service_domain} • {doc.target_class}
                        </p>
                        <p className="mt-0.5 text-sm font-semibold text-[#0F172A]">{doc.topic}</p>
                        <p className="text-[11px] text-[#64748B]">
                          {doc.academic_year} ({doc.semester})
                        </p>
                      </button>
                      <button
                        type="button"
                        aria-label={`Hapus RPL ${doc.topic}`}
                        onClick={async () => {
                          if (!window.confirm(`Hapus RPL "${doc.topic}"?`)) return;
                          await deleteRplDocument(db, doc.id);
                          if (editingId === doc.id) setEditingId(undefined);
                          await onReload();
                        }}
                        className={`${btnDanger} p-1.5`}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        onClick={() => handleExportRplDocx(doc)}
                        className={`${btnSecondary} px-2 py-1 text-[11px]`}
                      >
                        .DOCX
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExportRplPdf(doc)}
                        className={`${btnSecondary} px-2 py-1 text-[11px]`}
                      >
                        .PDF
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
