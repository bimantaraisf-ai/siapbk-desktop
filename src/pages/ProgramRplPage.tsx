import { useEffect, useMemo, useState } from 'react';
import {
  CalendarRange,
  CheckCircle2,
  ClipboardCheck,
  FileDown,
  FilePlus2,
  FileText,
  Pencil,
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
  Modal,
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
  inferCohortYear,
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

type RplPlanStatus = NonNullable<RplEvaluation['status']>;

function parseRplEval(rawJson: string): RplEvaluation {
  try {
    const parsed = JSON.parse(rawJson) as Partial<RplEvaluation>;
    return {
      proses: parsed.proses ?? '',
      hasil: parsed.hasil ?? '',
      status: parsed.status ?? 'Direncanakan',
      revisionNote: parsed.revisionNote ?? '',
    };
  } catch {
    return { proses: '', hasil: '', status: 'Direncanakan', revisionNote: '' };
  }
}

function getStudentCohort(s: Pick<Student, 'cohort_year' | 'grade_level' | 'class_name'>): string {
  const explicit = (s.cohort_year ?? '').trim();
  return explicit || inferCohortYear(s.grade_level, s.class_name);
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
  const [protaCohort, setProtaCohort] = useState('ALL');
  const [protaClass, setProtaClass] = useState('ALL');
  const [protaSemesterFilter, setProtaSemesterFilter] = useState<'ALL' | 'Ganjil' | 'Genap'>('ALL');
  const [customProta, setCustomProta] = useState<ProtaPromesEntry[] | null>(null);

  // Filter RPL per Angkatan, Kelas & Status
  const [rplCohortFilter, setRplCohortFilter] = useState('ALL');
  const [rplClassFilter, setRplClassFilter] = useState('ALL');
  const [rplStatusFilter, setRplStatusFilter] = useState<'ALL' | RplPlanStatus>('ALL');
  const [deleteTargetDoc, setDeleteTargetDoc] = useState<RplDocument | null>(null);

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
  const [evaluation, setEvaluation] = useState<RplEvaluation>({
    proses: '',
    hasil: '',
    status: 'Direncanakan',
    revisionNote: '',
  });
  const [savingRpl, setSavingRpl] = useState(false);

  const activeStudents = useMemo(() => students.filter((s) => s.status === 'Aktif'), [students]);

  const cohorts = useMemo(() => {
    return Array.from(new Set(activeStudents.map((s) => getStudentCohort(s)))).sort((a, b) =>
      b.localeCompare(a),
    );
  }, [activeStudents]);

  const classCohortMap = useMemo(() => {
    const counts = new Map<string, Map<string, number>>();
    for (const s of activeStudents) {
      const cYear = getStudentCohort(s);
      const inner = counts.get(s.class_name) ?? new Map<string, number>();
      inner.set(cYear, (inner.get(cYear) ?? 0) + 1);
      counts.set(s.class_name, inner);
    }
    const result = new Map<string, string>();
    for (const [cls, cohortCounts] of counts.entries()) {
      const top = Array.from(cohortCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
      result.set(cls, top);
    }
    return result;
  }, [activeStudents]);

  const classes = useMemo(
    () => Array.from(new Set(activeStudents.map((s) => s.class_name))).sort((a, b) => a.localeCompare(b)),
    [activeStudents],
  );

  const protaClassesInCohort = useMemo(() => {
    if (protaCohort === 'ALL') return classes;
    return classes.filter((cls) => classCohortMap.get(cls) === protaCohort);
  }, [classes, classCohortMap, protaCohort]);

  const rplClassesInCohort = useMemo(() => {
    if (rplCohortFilter === 'ALL') return classes;
    return classes.filter((cls) => classCohortMap.get(cls) === rplCohortFilter);
  }, [classes, classCohortMap, rplCohortFilter]);

  useEffect(() => {
    if (protaClass !== 'ALL' && !protaClassesInCohort.includes(protaClass)) {
      setProtaClass('ALL');
    }
  }, [protaCohort, protaClassesInCohort, protaClass]);

  useEffect(() => {
    if (rplClassFilter !== 'ALL' && !rplClassesInCohort.includes(rplClassFilter)) {
      setRplClassFilter('ALL');
    }
  }, [rplCohortFilter, rplClassesInCohort, rplClassFilter]);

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
      activeStudents
        .filter((s) => {
          if (protaCohort !== 'ALL' && getStudentCohort(s) !== protaCohort) return false;
          if (protaClass !== 'ALL' && s.class_name !== protaClass) return false;
          return true;
        })
        .map((s) => s.id),
    );
    return responses.filter((r) => r.academic_year === academicYear && allowedIds.has(r.student_id));
  }, [responses, academicYear, protaCohort, protaClass, activeStudents]);

  const akpdAnalysis = useMemo(
    () => analyzeAkpdClass(visibleQuestions, filteredAkpdResponses),
    [visibleQuestions, filteredAkpdResponses],
  );

  const generatedProta = useMemo(() => {
    const cohortTag = protaCohort === 'ALL' ? '' : ` • Angkatan ${protaCohort}`;
    const label =
      protaClass === 'ALL'
        ? `Semua Kelas ${settings.education_level}${cohortTag}`
        : `Kelas ${protaClass}${cohortTag}`;
    return customProta ?? generateProtaPromes(akpdAnalysis.rankedTopics, label);
  }, [customProta, akpdAnalysis.rankedTopics, protaClass, protaCohort, settings.education_level]);

  const displayedProta = useMemo(() => {
    if (protaSemesterFilter === 'ALL') return generatedProta;
    return generatedProta.filter((e) => e.semester === protaSemesterFilter);
  }, [generatedProta, protaSemesterFilter]);

  // RPL yang disaring per Angkatan, Kelas & Status + dikelompokkan per kelas
  const filteredRplDocs = useMemo(() => {
    return rplDocuments.filter((doc) => {
      if (rplCohortFilter !== 'ALL') {
        const clsCohort =
          classCohortMap.get(doc.target_class) || inferCohortYear('', doc.target_class);
        if (doc.target_class !== 'Semua Kelas' && clsCohort !== rplCohortFilter) {
          return false;
        }
      }
      if (rplClassFilter !== 'ALL' && doc.target_class !== rplClassFilter) return false;
      if (rplStatusFilter !== 'ALL') {
        const ev = parseRplEval(doc.evaluation_json);
        if ((ev.status ?? 'Direncanakan') !== rplStatusFilter) return false;
      }
      return true;
    });
  }, [rplDocuments, rplCohortFilter, rplClassFilter, rplStatusFilter, classCohortMap]);

  const rplGroupedByClass = useMemo(() => {
    const map = new Map<string, RplDocument[]>();
    for (const doc of filteredRplDocs) {
      const key = doc.target_class.trim() || 'Semua Kelas';
      const arr = map.get(key) ?? [];
      arr.push(doc);
      map.set(key, arr);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [filteredRplDocs]);

  const rplProgressSummary = useMemo(() => {
    let planned = 0;
    let done = 0;
    let needsRevision = 0;
    const countByClass = new Map<string, number>();
    for (const doc of rplDocuments) {
      const ev = parseRplEval(doc.evaluation_json);
      if (ev.status === 'Terlaksana') done += 1;
      else if (ev.status === 'Perlu Perbaikan') needsRevision += 1;
      else planned += 1;

      const cls = doc.target_class.trim() || 'Semua Kelas';
      countByClass.set(cls, (countByClass.get(cls) ?? 0) + 1);
    }
    return { total: rplDocuments.length, planned, done, needsRevision, countByClass };
  }, [rplDocuments]);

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
    setEvaluation({
      proses: draft.evaluation.proses,
      hasil: draft.evaluation.hasil,
      status: 'Direncanakan',
      revisionNote: '',
    });
    setTab('rpl');
  }

  useEffect(() => {
    if (prefillRpl) {
      applyRplTemplate(prefillRpl);
      onClearPrefill();
    }
  }, [prefillRpl]);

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
      setEvaluation({
        proses: draft.evaluation.proses,
        hasil: draft.evaluation.hasil,
        status: 'Direncanakan',
        revisionNote: '',
      });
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
    setEvaluation(parseRplEval(doc.evaluation_json));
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
      notify('success', 'RPL, LKPD, status & catatan perbaikan tersimpan ke SQLite.');
    } finally {
      setSavingRpl(false);
    }
  }

  async function handleQuickStatusUpdate(doc: RplDocument, nextStatus: RplPlanStatus) {
    const evalObj = parseRplEval(doc.evaluation_json);
    let parsedSteps: RplSteps = { durasi: '1 × 45 Menit', apersepsi: '', inti: '', penutup: '' };
    try {
      parsedSteps = JSON.parse(doc.steps_json) as RplSteps;
    } catch {
      // Gunakan default langkah bila JSON kosong.
    }
    await saveRplDocument(db, {
      id: doc.id,
      academic_year: doc.academic_year,
      semester: doc.semester,
      target_class: doc.target_class,
      service_component: doc.service_component,
      service_domain: doc.service_domain,
      topic: doc.topic,
      skkpd_goal: doc.skkpd_goal,
      purpose: doc.purpose,
      method: doc.method,
      media: doc.media,
      steps: parsedSteps,
      lkpd_text: doc.lkpd_text,
      evaluation: { ...evalObj, status: nextStatus },
    });
    if (editingId === doc.id) {
      setEvaluation((prev) => ({ ...prev, status: nextStatus }));
    }
    await onReload();
    notify('success', `Status RPL "${doc.topic}" diubah menjadi ${nextStatus}.`);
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
    const targetLabel =
      protaClass === 'ALL'
        ? protaCohort === 'ALL'
          ? 'Semua Kelas'
          : `Angkatan ${protaCohort}`
        : `Kelas ${protaClass}`;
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
        title="Perencanaan Program (Prota/Promes) & RPL Per Kelas"
        subtitle="Modul 4 — Susun Prota/Promes & RPL berdasarkan Angkatan dan Kelas, lengkap dengan progres evaluasi dan catatan perbaikan."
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
          <span>4.2 Rencana & Generator RPL Per Kelas ({rplDocuments.length})</span>
        </button>
      </nav>

      {/* ==================== TAB 4.1 PROTA & PROMES ==================== */}
      {tab === 'prota' && (
        <div className="space-y-5">
          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <select
                  aria-label="Filter angkatan Prota"
                  className={`${inputCls} w-auto`}
                  value={protaCohort}
                  onChange={(e) => {
                    setProtaCohort(e.target.value);
                    setCustomProta(null);
                  }}
                >
                  <option value="ALL">Semua Angkatan</option>
                  {cohorts.map((yr) => (
                    <option key={yr} value={yr}>
                      Angkatan {yr}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter sasaran kelas Prota"
                  className={`${inputCls} w-auto`}
                  value={protaClass}
                  onChange={(e) => {
                    setProtaClass(e.target.value);
                    setCustomProta(null);
                  }}
                >
                  <option value="ALL">Semua Kelas ({protaClassesInCohort.length})</option>
                  {protaClassesInCohort.map((c) => (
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
                              targetClass:
                                protaClass === 'ALL'
                                  ? (protaClassesInCohort[0] ?? classes[0] ?? 'Semua Kelas')
                                  : protaClass,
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

      {/* ==================== TAB 4.2 GENERATOR & EVALUASI RPL PER KELAS ==================== */}
      {tab === 'rpl' && (
        <div className="space-y-5">
          {/* Ringkasan Progres Layanan Per Kelas & Angkatan */}
          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone="teal">Total RPL: {rplProgressSummary.total}</StatusBadge>
                <StatusBadge tone="success">Terlaksana: {rplProgressSummary.done}</StatusBadge>
                <StatusBadge tone="neutral">Direncanakan: {rplProgressSummary.planned}</StatusBadge>
                <StatusBadge tone="warning">Perlu Perbaikan: {rplProgressSummary.needsRevision}</StatusBadge>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Filter angkatan RPL"
                  className={`${inputCls} w-auto`}
                  value={rplCohortFilter}
                  onChange={(e) => setRplCohortFilter(e.target.value)}
                >
                  <option value="ALL">Semua Angkatan</option>
                  {cohorts.map((yr) => (
                    <option key={yr} value={yr}>
                      Angkatan {yr}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter kelas RPL"
                  className={`${inputCls} w-auto`}
                  value={rplClassFilter}
                  onChange={(e) => setRplClassFilter(e.target.value)}
                >
                  <option value="ALL">Semua Kelas</option>
                  {rplClassesInCohort.map((cls) => (
                    <option key={cls} value={cls}>
                      Kelas {cls}
                    </option>
                  ))}
                  <option value="Semua Kelas">Semua Kelas (Umum)</option>
                </select>
                <select
                  aria-label="Filter status RPL"
                  className={`${inputCls} w-auto`}
                  value={rplStatusFilter}
                  onChange={(e) => setRplStatusFilter(e.target.value as 'ALL' | RplPlanStatus)}
                >
                  <option value="ALL">Semua Status</option>
                  <option value="Direncanakan">Direncanakan</option>
                  <option value="Terlaksana">Terlaksana</option>
                  <option value="Perlu Perbaikan">Perlu Perbaikan</option>
                </select>
              </div>
            </div>

            {rplClassesInCohort.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-[#E2E8F0] pt-3">
                <span className="mr-1 text-xs font-medium text-[#64748B]">Cakupan per kelas:</span>
                {rplClassesInCohort.map((cls) => {
                  const cnt = rplProgressSummary.countByClass.get(cls) ?? 0;
                  const active = rplClassFilter === cls;
                  return (
                    <button
                      key={cls}
                      type="button"
                      onClick={() => setRplClassFilter((cur) => (cur === cls ? 'ALL' : cls))}
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                        active
                          ? 'border-[#0F766E] bg-[#0F766E] text-white'
                          : cnt > 0
                            ? 'border-[#99F6E4] bg-[#F0FDFA] text-[#0F766E] hover:bg-teal-100'
                            : 'border-[#E2E8F0] bg-white text-[#64748B] hover:bg-slate-50'
                      }`}
                    >
                      {cls} ({cnt})
                    </button>
                  );
                })}
              </div>
            )}
          </Card>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
            {/* Arsip & Daftar Rencana Layanan Dikelompokkan Per Kelas */}
            <Card className="p-5 xl:order-2">
              <h2 className="text-base font-semibold text-[#0F172A]">Rencana Layanan Per Kelas</h2>
              <p className="mt-0.5 text-xs text-[#475569]">
                Dikelompokkan berdasarkan sasaran kelas. Klik judul untuk menyunting, menilai keterlaksanaan, atau menambah catatan perbaikan.
              </p>

              {rplGroupedByClass.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    icon={<FileText className="h-6 w-6" />}
                    title="Belum Ada RPL Sesuai Filter"
                    description="Susun rencana layanan pada formulir atau ubah filter Angkatan/Kelas/Status."
                  />
                </div>
              ) : (
                <div className="mt-4 max-h-[780px] space-y-4 overflow-y-auto pr-1">
                  {rplGroupedByClass.map(([clsName, docs]) => {
                    const clsCohort = classCohortMap.get(clsName);
                    return (
                      <div key={clsName} className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                        <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-2">
                          <div>
                            <h3 className="text-xs font-bold text-[#0F172A]">
                              Kelas {clsName}
                              {clsCohort ? ` • Angkatan ${clsCohort}` : ''}
                            </h3>
                            <p className="text-[11px] text-[#64748B]">{docs.length} rencana layanan</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(undefined);
                              setTargetClass(clsName);
                              notify('info', `Formulir diarahkan ke Kelas ${clsName}.`);
                            }}
                            className={`${btnSecondary} px-2 py-1 text-[11px]`}
                          >
                            <PlusIcon />
                            <span>Tambah</span>
                          </button>
                        </div>

                        <ul className="space-y-2.5">
                          {docs.map((doc) => {
                            const ev = parseRplEval(doc.evaluation_json);
                            const st = ev.status ?? 'Direncanakan';
                            const tone =
                              st === 'Terlaksana'
                                ? 'success'
                                : st === 'Perlu Perbaikan'
                                  ? 'warning'
                                  : 'neutral';
                            return (
                              <li
                                key={doc.id}
                                className={`rounded-xl border p-3 transition ${
                                  editingId === doc.id
                                    ? 'border-[#0F766E] bg-[#F0FDFA]'
                                    : 'border-[#E2E8F0] bg-white'
                                }`}
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={() => loadSavedRpl(doc)}
                                    className="flex-1 text-left focus:outline-none"
                                  >
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <StatusBadge tone={tone}>{st}</StatusBadge>
                                      <span className="text-[11px] font-semibold text-[#0F766E]">
                                        {doc.service_component} • {doc.service_domain}
                                      </span>
                                    </div>
                                    <p className="mt-1 text-sm font-semibold text-[#0F172A]">{doc.topic}</p>
                                    <p className="text-[11px] text-[#64748B]">
                                      {doc.academic_year} ({doc.semester})
                                    </p>
                                    {ev.revisionNote && (
                                      <p className="mt-1 rounded bg-[#FFFBEB] px-2 py-1 text-[11px] text-[#92400E]">
                                        Catatan perbaikan: {ev.revisionNote}
                                      </p>
                                    )}
                                  </button>
                                  <div className="flex flex-col gap-1">
                                    <button
                                      type="button"
                                      onClick={() => loadSavedRpl(doc)}
                                      aria-label={`Edit & Evaluasi ${doc.topic}`}
                                      title="Edit & Catatan Perbaikan"
                                      className={`${btnSecondary} p-1.5`}
                                    >
                                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                    <button
                                      type="button"
                                      aria-label={`Hapus RPL ${doc.topic}`}
                                      onClick={() => setDeleteTargetDoc(doc)}
                                      className={`${btnDanger} p-1.5`}
                                    >
                                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                  </div>
                                </div>

                                <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-100 pt-2">
                                  <div className="flex gap-1">
                                    <button
                                      type="button"
                                      onClick={() => void handleQuickStatusUpdate(doc, 'Terlaksana')}
                                      className="inline-flex items-center gap-1 rounded border border-[#A7F3D0] bg-[#ECFDF5] px-2 py-0.5 text-[11px] font-medium text-[#047857] hover:bg-emerald-100"
                                      title="Tandai Terlaksana"
                                    >
                                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                      <span>Terlaksana</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleQuickStatusUpdate(doc, 'Perlu Perbaikan')}
                                      className="inline-flex items-center gap-1 rounded border border-[#FDE68A] bg-[#FFFBEB] px-2 py-0.5 text-[11px] font-medium text-[#B45309] hover:bg-amber-100"
                                      title="Tandai Perlu Perbaikan"
                                    >
                                      <ClipboardCheck className="h-3 w-3" aria-hidden="true" />
                                      <span>Perbaiki</span>
                                    </button>
                                  </div>
                                  <div className="flex gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => handleExportRplDocx(doc)}
                                      className={`${btnSecondary} px-2 py-0.5 text-[11px]`}
                                    >
                                      .DOCX
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleExportRplPdf(doc)}
                                      className={`${btnSecondary} px-2 py-0.5 text-[11px]`}
                                    >
                                      .PDF
                                    </button>
                                  </div>
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>

            {/* Editor Generator RPL */}
            <form onSubmit={handleSaveRpl} className="space-y-4 xl:col-span-2 xl:order-1">
              <Card className="p-5">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-[#0F172A]">
                    {editingId ? 'Edit & Evaluasi Dokumen RPL Tersimpan' : 'Generator RPL 1-Klik (Kurikulum Merdeka)'}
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
                      list="rpl-class-datalist"
                      className={inputCls}
                      value={targetClass}
                      onChange={(e) => setTargetClass(e.target.value)}
                    />
                    <datalist id="rpl-class-datalist">
                      <option value="Semua Kelas" />
                      {classes.map((cls) => (
                        <option key={cls} value={cls} />
                      ))}
                    </datalist>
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
                  <div>
                    <label htmlFor="rpl-status" className={labelCls}>Status Keterlaksanaan</label>
                    <select
                      id="rpl-status"
                      className={inputCls}
                      value={evaluation.status ?? 'Direncanakan'}
                      onChange={(e) =>
                        setEvaluation({
                          ...evaluation,
                          status: e.target.value as RplPlanStatus,
                        })
                      }
                    >
                      <option value="Direncanakan">Direncanakan</option>
                      <option value="Terlaksana">Terlaksana</option>
                      <option value="Perlu Perbaikan">Perlu Perbaikan</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="rpl-rev" className={labelCls}>Catatan Evaluasi & Perbaikan Layanan</label>
                    <input
                      id="rpl-rev"
                      className={inputCls}
                      placeholder="Misal: Perlu tambahan studi kasus diskusi kelompok"
                      value={evaluation.revisionNote ?? ''}
                      onChange={(e) => setEvaluation({ ...evaluation, revisionNote: e.target.value })}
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
          </div>
        </div>
      )}

      {/* Dialog Konfirmasi Hapus RPL */}
      <Modal
        open={Boolean(deleteTargetDoc)}
        onClose={() => setDeleteTargetDoc(null)}
        title="Hapus Dokumen RPL"
        maxWidthClass="max-w-md"
      >
        {deleteTargetDoc && (
          <div className="space-y-4">
            <p className="text-sm text-[#334155]">
              Hapus rencana layanan <strong>{deleteTargetDoc.topic}</strong> untuk kelas{' '}
              <strong>{deleteTargetDoc.target_class}</strong>?
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDeleteTargetDoc(null)} className={btnSecondary}>
                Batal
              </button>
              <button
                type="button"
                onClick={async () => {
                  const id = deleteTargetDoc.id;
                  await deleteRplDocument(db, id);
                  if (editingId === id) setEditingId(undefined);
                  setDeleteTargetDoc(null);
                  await onReload();
                  notify('info', 'Dokumen RPL telah dihapus.');
                }}
                className={btnDanger}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                <span>Ya, Hapus</span>
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

function PlusIcon() {
  return <FilePlus2 className="h-3 w-3" aria-hidden="true" />;
}
