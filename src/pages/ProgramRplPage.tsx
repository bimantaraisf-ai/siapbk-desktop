import { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CalendarRange,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Eye,
  FileDown,
  FilePlus2,
  FileText,
  Layers,
  PauseCircle,
  Pencil,
  Printer,
  Save,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  SKKPD_ASPECTS,
  inferAkpdPackageKey,
  normalizeAkpdJenjang,
  type ServiceComponent,
  type ServiceDomain,
} from '../data/bkInstruments';
import { RplPrintPreviewModal } from '../components/RplPrintPreviewModal';
import { RplTrackerDialogs } from '../components/RplTrackerDialogs';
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
import { isTauriRuntime, type SqlExecutor } from '../db/client';
import {
  deleteRplDocument,
  markRplRealizedAndSyncJournal,
  saveRplDocument,
  toPopBkComponent,
} from '../db/queries';
import {
  analyzeAkpdClass,
  generateProtaPromes,
  generateRplDraft,
  inferCohortYear,
  isStudentActive,
  parseDimensiProfilLulusan,
  type ProtaPromesEntry,
} from '../lib/bkLogic';
import {
  POP_BK_COMPONENTS,
  RPL_STATUS_OPTIONS,
  computeRplTrackerStats,
  formatPercentId,
  getEffectivePopComponent,
  getEffectiveRplStatus,
  getRplStatusBadgeMeta,
  updateRplTrackerStatus,
} from '../lib/calendar';
import { saveBinaryFile } from '../lib/files';
import {
  DIMENSI_PROFIL_LULUSAN,
  type AkpdQuestionRow,
  type AkpdResponse,
  type DimensiProfilLulusan,
  type PopBkComponent,
  type RplDocument,
  type RplEvaluation,
  type RplSteps,
  type RplTrackerStatus,
  type SchoolSettings,
  type Student,
} from '../types/models';

export interface PrefillRplRequest {
  topic: string;
  domain: ServiceDomain;
  component: ServiceComponent;
  skkpdAspect: string;
  targetClass: string;
}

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

function toLegacyServiceComp(pop: PopBkComponent): ServiceComponent {
  return pop === 'Peminatan & Perencanaan Individual' ? 'Perencanaan Individual' : pop;
}

const todayIsoDate = () => new Date().toISOString().slice(0, 10);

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
  onOpenCalendar,
  onOpenJournals,
  onOpenEvaluation,
  activeCounselorId,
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
  onOpenCalendar?: () => void;
  onOpenJournals?: () => void;
  onOpenEvaluation?: (rplId: number) => void;
  activeCounselorId?: string | null;
  onReload: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [tab, setTab] = useState<'prota' | 'rpl'>(
    prefillRpl || rplDocuments.length > 0 ? 'rpl' : 'prota',
  );
  const [trackerExpanded, setTrackerExpanded] = useState(true);
  const [protaCohort, setProtaCohort] = useState('ALL');
  const [protaClass, setProtaClass] = useState('ALL');
  const [protaSemesterFilter, setProtaSemesterFilter] = useState<'ALL' | 'Ganjil' | 'Genap'>('ALL');
  const [customProta, setCustomProta] = useState<ProtaPromesEntry[] | null>(null);

  // Filter Terpadu Tracker Progres & RPL (Semester, Angkatan, Kelas, Bidang, Status)
  const [rplSemesterFilter, setRplSemesterFilter] = useState<'ALL' | 'Ganjil' | 'Genap'>('ALL');
  const [rplCohortFilter, setRplCohortFilter] = useState('ALL');
  const [rplClassFilter, setRplClassFilter] = useState('ALL');
  const [rplDomainFilter, setRplDomainFilter] = useState<'ALL' | ServiceDomain>('ALL');
  const [rplStatusFilter, setRplStatusFilter] = useState<'ALL' | RplTrackerStatus>('ALL');
  const [deleteTargetDoc, setDeleteTargetDoc] = useState<RplDocument | null>(null);

  // Dialog ringan untuk mengubah status menjadi Terjadwal atau Terlaksana
  const [scheduleDialogDoc, setScheduleDialogDoc] = useState<RplDocument | null>(null);
  const [realizeDialogDoc, setRealizeDialogDoc] = useState<RplDocument | null>(null);

  // Editor RPL Deep Learning
  const [editingId, setEditingId] = useState<number | undefined>(undefined);
  const [satuanPendidikan, setSatuanPendidikan] = useState(settings.school_name);
  const [semester, setSemester] = useState<'Ganjil' | 'Genap'>('Ganjil');
  const [targetClass, setTargetClass] = useState('X-A');
  const [component, setComponent] = useState<PopBkComponent>('Layanan Dasar');
  const [domain, setDomain] = useState<ServiceDomain>('Pribadi');
  const [jenisLayanan, setJenisLayanan] = useState('Bimbingan Klasikal');
  const [alokasiWaktu, setAlokasiWaktu] = useState('2 JP x @ 45 Menit');
  const [topic, setTopic] = useState('');
  const [skkpdGoal, setSkkpdGoal] = useState<string>(SKKPD_ASPECTS[2]);
  const [identifikasiLayanan, setIdentifikasiLayanan] = useState('');
  const [dimensiProfil, setDimensiProfil] = useState<DimensiProfilLulusan[]>([
    'Penalaran Kritis',
    'Kolaborasi',
    'Kemandirian',
    'Komunikasi',
  ]);
  const [purpose, setPurpose] = useState('');
  const [tujuanKhusus, setTujuanKhusus] = useState('');
  const [method, setMethod] = useState('');
  const [media, setMedia] = useState('');
  const [praktikPedagogis, setPraktikPedagogis] = useState('');
  const [mitraLayanan, setMitraLayanan] = useState('');
  const [lingkunganFisik, setLingkunganFisik] = useState('');
  const [lingkunganVirtual, setLingkunganVirtual] = useState('');
  const [lingkunganBudaya, setLingkunganBudaya] = useState('');
  const [pemanfaatanDigital, setPemanfaatanDigital] = useState('');
  const [kegiatanAwal, setKegiatanAwal] = useState('');
  const [intiMemahami, setIntiMemahami] = useState('');
  const [intiMengaplikasi, setIntiMengaplikasi] = useState('');
  const [intiMerefleksi, setIntiMerefleksi] = useState('');
  const [kegiatanPenutup, setKegiatanPenutup] = useState('');
  const [lkpdText, setLkpdText] = useState('');
  const [evaluation, setEvaluation] = useState<RplEvaluation>({
    proses: '',
    hasil: '',
    status: 'Direncanakan',
    revisionNote: '',
  });
  const [trackerStatus, setTrackerStatus] = useState<RplTrackerStatus>('draft');
  const [planDate, setPlanDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [realizationDate, setRealizationDate] = useState('');
  const [evaluationNote, setEvaluationNote] = useState('');
  const [savingRpl, setSavingRpl] = useState(false);
  const [syncingJournal, setSyncingJournal] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<RplDocument | null>(null);

  const activeStudents = useMemo(() => students.filter((s) => isStudentActive(s)), [students]);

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
    const fallbackLevel = normalizeAkpdJenjang(settings.education_level);
    return questions.filter((q) => q.level === 'ALL' || q.level === fallbackLevel);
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

  const matchesCohort = (doc: RplDocument) => {
    if (rplCohortFilter === 'ALL') return true;
    const clsCohort =
      classCohortMap.get(doc.target_class) || inferCohortYear('', doc.target_class);
    return doc.target_class === 'Semua Kelas' || clsCohort === rplCohortFilter;
  };

  // Basis dokumen untuk Tracker KPI/breakdown (disaring Semester, Kelas, Bidang, Angkatan — agar status pill di ringkasan tetap memperlihatkan distribusi status)
  const trackerBaseDocs = useMemo(() => {
    return rplDocuments.filter((doc) => {
      if (!matchesCohort(doc)) return false;
      if (rplSemesterFilter !== 'ALL' && doc.semester !== rplSemesterFilter) return false;
      if (rplClassFilter !== 'ALL' && doc.target_class !== rplClassFilter) return false;
      if (rplDomainFilter !== 'ALL' && doc.service_domain !== rplDomainFilter) return false;
      return true;
    });
  }, [rplDocuments, rplCohortFilter, rplSemesterFilter, rplClassFilter, rplDomainFilter, classCohortMap]);

  const trackerStats = useMemo(
    () => computeRplTrackerStats(trackerBaseDocs),
    [trackerBaseDocs],
  );

  // Daftar RPL yang disaring lengkap (termasuk filter Status) + dikelompokkan per kelas
  const filteredRplDocs = useMemo(() => {
    return trackerBaseDocs.filter((doc) => {
      if (rplStatusFilter !== 'ALL' && getEffectiveRplStatus(doc) !== rplStatusFilter) {
        return false;
      }
      return true;
    });
  }, [trackerBaseDocs, rplStatusFilter]);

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

  const rplCountByClass = useMemo(() => {
    const map = new Map<string, number>();
    for (const doc of rplDocuments) {
      const cls = doc.target_class.trim() || 'Semua Kelas';
      map.set(cls, (map.get(cls) ?? 0) + 1);
    }
    return map;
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
    setSatuanPendidikan(settings.school_name);
    setTargetClass(req.targetClass);
    setComponent(toPopBkComponent(req.component));
    setDomain(req.domain);
    setJenisLayanan(draft.jenisLayanan);
    setAlokasiWaktu(draft.alokasiWaktu);
    setTopic(req.topic);
    setSkkpdGoal(req.skkpdAspect);
    setIdentifikasiLayanan(draft.identifikasiLayanan);
    setDimensiProfil(draft.dimensiProfilLulusan);
    setPurpose(draft.purpose);
    setTujuanKhusus(draft.tujuanKhusus);
    setMethod(draft.method);
    setMedia(draft.media);
    setPraktikPedagogis(draft.praktikPedagogis);
    setMitraLayanan(draft.mitraLayanan);
    setLingkunganFisik(draft.lingkunganRuangFisik);
    setLingkunganVirtual(draft.lingkunganRuangVirtual);
    setLingkunganBudaya(draft.lingkunganBudayaBelajar);
    setPemanfaatanDigital(draft.pemanfaatanDigital);
    setKegiatanAwal(draft.kegiatanAwal);
    setIntiMemahami(draft.intiMemahami);
    setIntiMengaplikasi(draft.intiMengaplikasi);
    setIntiMerefleksi(draft.intiMerefleksi);
    setKegiatanPenutup(draft.kegiatanPenutup);
    setLkpdText(draft.lkpdText);
    setEvaluation({
      proses: draft.asesmenProses,
      hasil: draft.asesmenHasil,
      status: 'Direncanakan',
      revisionNote: draft.catatanTindakLanjut,
    });
    setTrackerStatus('draft');
    setPlanDate('');
    setStartTime('');
    setEndTime('');
    setRealizationDate('');
    setEvaluationNote(draft.catatanTindakLanjut);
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
      setSatuanPendidikan(settings.school_name);
      setTargetClass(classes[0] ?? 'Semua Kelas');
      setComponent(toPopBkComponent(top.recommendedComponent));
      setDomain(top.domain);
      setJenisLayanan(draft.jenisLayanan);
      setAlokasiWaktu(draft.alokasiWaktu);
      setTopic(top.topic);
      setSkkpdGoal(top.skkpdAspect);
      setIdentifikasiLayanan(draft.identifikasiLayanan);
      setDimensiProfil(draft.dimensiProfilLulusan);
      setPurpose(draft.purpose);
      setTujuanKhusus(draft.tujuanKhusus);
      setMethod(draft.method);
      setMedia(draft.media);
      setPraktikPedagogis(draft.praktikPedagogis);
      setMitraLayanan(draft.mitraLayanan);
      setLingkunganFisik(draft.lingkunganRuangFisik);
      setLingkunganVirtual(draft.lingkunganRuangVirtual);
      setLingkunganBudaya(draft.lingkunganBudayaBelajar);
      setPemanfaatanDigital(draft.pemanfaatanDigital);
      setKegiatanAwal(draft.kegiatanAwal);
      setIntiMemahami(draft.intiMemahami);
      setIntiMengaplikasi(draft.intiMengaplikasi);
      setIntiMerefleksi(draft.intiMerefleksi);
      setKegiatanPenutup(draft.kegiatanPenutup);
      setLkpdText(draft.lkpdText);
      setEvaluation({
        proses: draft.asesmenProses,
        hasil: draft.asesmenHasil,
        status: 'Direncanakan',
        revisionNote: draft.catatanTindakLanjut,
      });
      setEvaluationNote(draft.catatanTindakLanjut);
    }
  }, [akpdAnalysis.rankedTopics, classes]);

  function loadSavedRpl(doc: RplDocument) {
    setEditingId(doc.id);
    setSatuanPendidikan((doc.satuan_pendidikan ?? '').trim() || settings.school_name);
    setSemester(doc.semester);
    setTargetClass(doc.target_class);
    setComponent(getEffectivePopComponent(doc));
    setDomain(doc.service_domain);
    setJenisLayanan((doc.jenis_layanan ?? '').trim() || 'Bimbingan Klasikal');
    setAlokasiWaktu((doc.alokasi_waktu ?? '').trim() || '2 JP x @ 45 Menit');
    setTopic(doc.topic);
    setSkkpdGoal((doc.capaian_layanan ?? '').trim() || doc.skkpd_goal);
    setIdentifikasiLayanan((doc.identifikasi_layanan ?? '').trim());
    setDimensiProfil(parseDimensiProfilLulusan(doc.dimensi_profil_lulusan));
    setPurpose((doc.tujuan_umum ?? '').trim() || doc.purpose);
    setTujuanKhusus((doc.tujuan_khusus ?? '').trim());
    setMethod(doc.method);
    setMedia(doc.media);
    setPraktikPedagogis(
      (doc.praktik_pedagogis ?? '').trim() ||
        [doc.method, doc.media ? `Media: ${doc.media}` : ''].filter(Boolean).join('. '),
    );
    setMitraLayanan((doc.mitra_layanan ?? '').trim());
    setLingkunganFisik((doc.lingkungan_ruang_fisik ?? '').trim());
    setLingkunganVirtual((doc.lingkungan_ruang_virtual ?? '').trim());
    setLingkunganBudaya((doc.lingkungan_budaya_belajar ?? '').trim());
    setPemanfaatanDigital((doc.pemanfaatan_digital ?? '').trim());
    let parsedSteps: RplSteps = { durasi: '2 JP x @ 45 Menit', apersepsi: '', inti: '', penutup: '' };
    try {
      parsedSteps = JSON.parse(doc.steps_json) as RplSteps;
    } catch {
      // Gunakan nilai bawaan.
    }
    setKegiatanAwal((doc.kegiatan_awal ?? '').trim() || parsedSteps.apersepsi || '');
    setIntiMemahami((doc.inti_memahami ?? '').trim() || parsedSteps.inti || '');
    setIntiMengaplikasi((doc.inti_mengaplikasi ?? '').trim());
    setIntiMerefleksi((doc.inti_merefleksi ?? '').trim());
    setKegiatanPenutup((doc.kegiatan_penutup ?? '').trim() || parsedSteps.penutup || '');
    const parsedEval = parseRplEval(doc.evaluation_json);
    setEvaluation({
      ...parsedEval,
      proses: (doc.asesmen_proses ?? '').trim() || parsedEval.proses,
      hasil: (doc.asesmen_hasil ?? '').trim() || parsedEval.hasil,
    });
    setLkpdText(doc.lkpd_text);
    setTrackerStatus(getEffectiveRplStatus(doc));
    setPlanDate((doc.tanggal_rencana ?? '').trim());
    setStartTime((doc.waktu_mulai ?? '').trim());
    setEndTime((doc.waktu_selesai ?? '').trim());
    setRealizationDate((doc.tanggal_realisasi ?? '').trim() || (doc.tanggal_pelaksanaan ?? '').trim());
    setEvaluationNote(
      (doc.catatan_tindak_lanjut ?? doc.catatan_evaluasi ?? parsedEval.revisionNote ?? '').trim(),
    );
    setTab('rpl');
  }

  function currentRplAsModel(): RplDocument {
    return {
      id: editingId ?? 0,
      academic_year: academicYear,
      semester,
      target_class: targetClass,
      service_component: toLegacyServiceComp(component),
      komponen_pop: component,
      service_domain: domain,
      topic,
      skkpd_goal: skkpdGoal,
      purpose,
      method,
      media,
      steps_json: JSON.stringify({
        durasi: alokasiWaktu,
        apersepsi: kegiatanAwal,
        inti: [intiMemahami, intiMengaplikasi, intiMerefleksi].filter(Boolean).join('\n\n'),
        penutup: kegiatanPenutup,
      }),
      lkpd_text: lkpdText,
      evaluation_json: JSON.stringify(evaluation),
      status: trackerStatus,
      tanggal_rencana: planDate || null,
      waktu_mulai: startTime || null,
      waktu_selesai: endTime || null,
      tanggal_realisasi: realizationDate || null,
      catatan_evaluasi: evaluationNote || null,
      satuan_pendidikan: satuanPendidikan,
      kelas_semester: `${targetClass} / ${semester}`,
      jenis_layanan: jenisLayanan,
      alokasi_waktu: alokasiWaktu,
      tanggal_pelaksanaan: realizationDate || planDate || '',
      status_pelaksanaan: trackerStatus === 'terlaksana' ? 'Terlaksana' : 'Rencana',
      identifikasi_layanan: identifikasiLayanan,
      dimensi_profil_lulusan: JSON.stringify(dimensiProfil),
      capaian_layanan: skkpdGoal,
      tujuan_umum: purpose,
      tujuan_khusus: tujuanKhusus,
      praktik_pedagogis: praktikPedagogis,
      mitra_layanan: mitraLayanan,
      lingkungan_ruang_fisik: lingkunganFisik,
      lingkungan_ruang_virtual: lingkunganVirtual,
      lingkungan_budaya_belajar: lingkunganBudaya,
      pemanfaatan_digital: pemanfaatanDigital,
      kegiatan_awal: kegiatanAwal,
      inti_memahami: intiMemahami,
      inti_mengaplikasi: intiMengaplikasi,
      inti_merefleksi: intiMerefleksi,
      kegiatan_penutup: kegiatanPenutup,
      asesmen_proses: evaluation.proses,
      asesmen_hasil: evaluation.hasil,
      catatan_tindak_lanjut: evaluationNote,
      created_at: new Date().toISOString(),
    };
  }

  async function saveCurrentRpl(overrideStatus?: RplTrackerStatus): Promise<number> {
    const baseStatus = overrideStatus ?? trackerStatus;
    const effectiveStatus: RplTrackerStatus =
      baseStatus === 'draft' && planDate.trim() ? 'terjadwal' : baseStatus;
    const effectiveRealization =
      effectiveStatus === 'terlaksana'
        ? realizationDate.trim() || todayIsoDate()
        : realizationDate.trim() || null;

    const savedId = await saveRplDocument(db, {
      id: editingId,
      academic_year: academicYear,
      semester,
      target_class: targetClass.trim() || 'Semua Kelas',
      service_component: toLegacyServiceComp(component),
      komponen_pop: component,
      service_domain: domain,
      topic: topic.trim(),
      skkpd_goal: skkpdGoal,
      purpose,
      method,
      media,
      steps: {
        durasi: alokasiWaktu,
        apersepsi: kegiatanAwal,
        inti: intiMemahami,
        penutup: kegiatanPenutup,
      },
      lkpd_text: lkpdText,
      evaluation,
      status: effectiveStatus,
      tanggal_rencana: planDate.trim() || null,
      waktu_mulai: startTime.trim() || null,
      waktu_selesai: endTime.trim() || null,
      tanggal_realisasi: effectiveRealization,
      catatan_evaluasi: evaluationNote.trim() || null,
      satuan_pendidikan: satuanPendidikan.trim() || settings.school_name,
      kelas_semester: `${targetClass.trim() || 'Semua Kelas'} / ${semester}`,
      jenis_layanan: jenisLayanan,
      alokasi_waktu: alokasiWaktu,
      tanggal_pelaksanaan: effectiveRealization || planDate.trim() || '',
      status_pelaksanaan: effectiveStatus === 'terlaksana' ? 'Terlaksana' : 'Rencana',
      identifikasi_layanan: identifikasiLayanan,
      dimensi_profil_lulusan: dimensiProfil,
      capaian_layanan: skkpdGoal,
      tujuan_umum: purpose,
      tujuan_khusus: tujuanKhusus,
      praktik_pedagogis: praktikPedagogis,
      mitra_layanan: mitraLayanan,
      lingkungan_ruang_fisik: lingkunganFisik,
      lingkungan_ruang_virtual: lingkunganVirtual,
      lingkungan_budaya_belajar: lingkunganBudaya,
      pemanfaatan_digital: pemanfaatanDigital,
      kegiatan_awal: kegiatanAwal,
      inti_memahami: intiMemahami,
      inti_mengaplikasi: intiMengaplikasi,
      inti_merefleksi: intiMerefleksi,
      kegiatan_penutup: kegiatanPenutup,
      asesmen_proses: evaluation.proses,
      asesmen_hasil: evaluation.hasil,
      catatan_tindak_lanjut: evaluationNote,
      counselor_id: editingId ? undefined : (activeCounselorId ?? null),
    });
    setEditingId(savedId);
    setTrackerStatus(effectiveStatus);
    if (effectiveRealization) setRealizationDate(effectiveRealization);
    return savedId;
  }

  async function handleSaveRpl(e: React.FormEvent) {
    e.preventDefault();
    if (!topic.trim()) {
      notify('error', 'Topik layanan RPL wajib diisi.');
      return;
    }
    setSavingRpl(true);
    try {
      const savedId = await saveCurrentRpl();
      if (trackerStatus === 'terlaksana') {
        await markRplRealizedAndSyncJournal(db, { rplId: savedId });
      }
      await onReload();
      notify(
        'success',
        planDate.trim()
          ? 'RPL Deep Learning disimpan & jadwal otomatis disinkronkan ke Kalender.'
          : 'RPL Deep Learning berhasil disimpan.',
      );
    } finally {
      setSavingRpl(false);
    }
  }

  async function handleMarkRealizedAndSyncJournal() {
    if (!topic.trim()) {
      notify('error', 'Topik layanan RPL wajib diisi sebelum ditandai terlaksana.');
      return;
    }
    setSyncingJournal(true);
    try {
      const savedId = await saveCurrentRpl('terlaksana');
      const entry = await markRplRealizedAndSyncJournal(db, {
        rplId: savedId,
        tanggalRealisasi: realizationDate.trim() || todayIsoDate(),
        waktuJp: alokasiWaktu,
        hasilTindakLanjut: evaluationNote.trim() || null,
      });
      await onReload();
      notify(
        'success',
        `RPL "${topic}" ditandai Terlaksana & dicatat ke Jurnal BK (${entry.jumlah_peserta} siswa, anti-duplikat).`,
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal mencatat ke Jurnal BK.');
    } finally {
      setSyncingJournal(false);
    }
  }

  function requestTrackerStatusChange(doc: RplDocument, nextStatus: RplTrackerStatus) {
    if (nextStatus === 'terjadwal' && !(doc.tanggal_rencana ?? '').trim()) {
      setScheduleDialogDoc(doc);
      return;
    }
    if (nextStatus === 'terlaksana') {
      setRealizeDialogDoc(doc);
      return;
    }
    void applyTrackerUpdate(doc, { status: nextStatus });
  }

  async function applyTrackerUpdate(
    doc: RplDocument,
    patch: {
      status: RplTrackerStatus;
      tanggalRencana?: string | null;
      waktuMulai?: string | null;
      waktuSelesai?: string | null;
      tanggalRealisasi?: string | null;
      catatanEvaluasi?: string | null;
    },
  ) {
    await updateRplTrackerStatus(db, {
      id: doc.id,
      status: patch.status,
      tanggalRencana: patch.tanggalRencana,
      waktuMulai: patch.waktuMulai,
      waktuSelesai: patch.waktuSelesai,
      tanggalRealisasi: patch.tanggalRealisasi,
      catatanEvaluasi: patch.catatanEvaluasi,
      komponenPop: getEffectivePopComponent(doc),
    });
    if (patch.status === 'terlaksana' && !isTauriRuntime()) {
      await markRplRealizedAndSyncJournal(db, {
        rplId: doc.id,
        tanggalRealisasi: patch.tanggalRealisasi ?? null,
        hasilTindakLanjut: patch.catatanEvaluasi ?? null,
      });
    }
    if (editingId === doc.id) {
      setTrackerStatus(patch.status);
      if (patch.tanggalRencana !== undefined) setPlanDate(patch.tanggalRencana ?? '');
      if (patch.waktuMulai !== undefined) setStartTime(patch.waktuMulai ?? '');
      if (patch.waktuSelesai !== undefined) setEndTime(patch.waktuSelesai ?? '');
      if (patch.tanggalRealisasi !== undefined) setRealizationDate(patch.tanggalRealisasi ?? '');
      if (patch.catatanEvaluasi !== undefined) setEvaluationNote(patch.catatanEvaluasi ?? '');
    }
    await onReload();
    const label = getRplStatusBadgeMeta(patch.status).label;
    if (patch.status === 'terjadwal') {
      notify(
        'success',
        `RPL "${doc.topic}" dijadwalkan & otomatis ditambahkan ke Kalender Internal.`,
      );
    } else if (patch.status === 'terlaksana') {
      notify(
        'success',
        `RPL "${doc.topic}" ditandai Terlaksana & otomatis tercatat ke Jurnal BK.`,
      );
    } else {
      notify('success', `Status RPL "${doc.topic}" diubah menjadi ${label}.`);
    }
  }

  async function handleExportRplDocx(doc = currentRplAsModel()) {
    const safeName = (doc.topic || 'RPL_BK').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40);
    const { buildRplDocxBytes } = await import('../lib/exporters');
    const bytes = await buildRplDocxBytes(doc, settings);
    const saved = await saveBinaryFile(`RPL_${safeName}.docx`, bytes, {
      name: 'Microsoft Word Document',
      extensions: ['docx'],
    });
    if (saved) notify('success', 'Dokumen Word (.docx) RPL berhasil diekspor.');
  }

  async function handleExportRplPdf(doc = currentRplAsModel()) {
    const safeName = (doc.topic || 'RPL_BK').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40);
    const { buildRplPdfBytes } = await import('../lib/exporters');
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
    const { buildProtaDocxBytes, buildProtaPdfBytes } = await import('../lib/exporters');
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
        subtitle="Modul 4 — Susun Prota/Promes, lacak progres keterlaksanaan POP BK per kelas, dan sinkronkan jadwal RPL ke kalender."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {onOpenCalendar && (
              <button type="button" onClick={onOpenCalendar} className={btnSecondary}>
                <Calendar className="h-4 w-4" aria-hidden="true" />
                <span>Lihat Kalender BK</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setTrackerExpanded((v) => !v)}
              className={btnSecondary}
            >
              <Layers className="h-4 w-4" aria-hidden="true" />
              <span>{trackerExpanded ? 'Ringkas Tracker' : 'Tampilkan Detail Tracker'}</span>
            </button>
          </div>
        }
      />

      {/* ==================== TRACKER PROGRES TERINTEGRASI ==================== */}
      <Card className="p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-[260px] flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-[#0F766E]">
                Tracker Keterlaksanaan Program & RPL
              </span>
              {trackerStats.terjadwal > 0 && (
                <StatusBadge tone="teal" icon={<Calendar className="h-3 w-3" />}>
                  {trackerStats.terjadwal} terjadwal di kalender
                </StatusBadge>
              )}
            </div>
            <div className="mt-1.5 flex flex-wrap items-baseline gap-2.5">
              <p className="text-xl font-bold text-[#0F172A] tabular-nums">
                {trackerStats.terlaksana} / {trackerStats.total} RPL Terlaksana (
                {formatPercentId(trackerStats.completionPercent)})
              </p>
            </div>
            <div
              className="mt-2.5 h-2.5 w-full overflow-hidden rounded-full bg-slate-100"
              role="progressbar"
              aria-valuenow={Math.round(trackerStats.completionPercent)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Persentase keterlaksanaan RPL"
            >
              <div
                className="h-full rounded-full bg-[#0F766E] transition-all duration-300"
                style={{ width: `${Math.min(100, trackerStats.completionPercent)}%` }}
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5 sm:min-w-[330px]">
            {[
              {
                key: 'terjadwal' as RplTrackerStatus,
                label: 'Terjadwal',
                count: trackerStats.terjadwal,
                icon: Clock,
                toneCls: 'border-[#99F6E4] bg-[#F0FDFA] text-[#0F766E]',
              },
              {
                key: 'draft' as RplTrackerStatus,
                label: 'Draft',
                count: trackerStats.draft,
                icon: FileText,
                toneCls: 'border-[#CBD5E1] bg-[#F8FAFC] text-[#334155]',
              },
              {
                key: 'tertunda' as RplTrackerStatus,
                label: 'Tertunda',
                count: trackerStats.tertunda,
                icon: PauseCircle,
                toneCls: 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]',
              },
            ].map((item) => {
              const Icon = item.icon;
              const pct =
                trackerStats.total > 0
                  ? formatPercentId((item.count / trackerStats.total) * 100)
                  : '0%';
              const active = rplStatusFilter === item.key && tab === 'rpl';
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    setTab('rpl');
                    setRplStatusFilter((cur) => (cur === item.key ? 'ALL' : item.key));
                  }}
                  title={`Saring RPL berstatus ${item.label}`}
                  className={`rounded-xl border px-3 py-2 text-left transition ${item.toneCls} ${
                    active ? 'ring-2 ring-[#0F766E]' : 'hover:opacity-90'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 text-[11px] font-semibold">
                    <span>{item.label}</span>
                    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  </div>
                  <p className="mt-1 text-base font-bold tabular-nums">
                    {item.count}
                    <span className="ml-1 text-[11px] font-medium opacity-80">({pct})</span>
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Baris Filter Cepat Tracker */}
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#E2E8F0] pt-3">
          <span className="text-xs font-semibold text-[#475569]">Filter Tracker & RPL:</span>
          <select
            aria-label="Filter semester RPL"
            className={`${inputCls} w-auto py-1.5 text-xs`}
            value={rplSemesterFilter}
            onChange={(e) => setRplSemesterFilter(e.target.value as 'ALL' | 'Ganjil' | 'Genap')}
          >
            <option value="ALL">Semua Semester</option>
            <option value="Ganjil">Semester Ganjil</option>
            <option value="Genap">Semester Genap</option>
          </select>
          <select
            aria-label="Filter angkatan RPL"
            className={`${inputCls} w-auto py-1.5 text-xs`}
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
            className={`${inputCls} w-auto py-1.5 text-xs`}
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
            aria-label="Filter bidang layanan RPL"
            className={`${inputCls} w-auto py-1.5 text-xs`}
            value={rplDomainFilter}
            onChange={(e) => setRplDomainFilter(e.target.value as 'ALL' | ServiceDomain)}
          >
            <option value="ALL">Semua Bidang</option>
            <option value="Pribadi">Pribadi</option>
            <option value="Sosial">Sosial</option>
            <option value="Belajar">Belajar</option>
            <option value="Karier">Karier</option>
          </select>
          <select
            aria-label="Filter status RPL"
            className={`${inputCls} w-auto py-1.5 text-xs`}
            value={rplStatusFilter}
            onChange={(e) => setRplStatusFilter(e.target.value as 'ALL' | RplTrackerStatus)}
          >
            <option value="ALL">Semua Status</option>
            {RPL_STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          {(rplSemesterFilter !== 'ALL' ||
            rplCohortFilter !== 'ALL' ||
            rplClassFilter !== 'ALL' ||
            rplDomainFilter !== 'ALL' ||
            rplStatusFilter !== 'ALL') && (
            <button
              type="button"
              onClick={() => {
                setRplSemesterFilter('ALL');
                setRplCohortFilter('ALL');
                setRplClassFilter('ALL');
                setRplDomainFilter('ALL');
                setRplStatusFilter('ALL');
              }}
              className="text-xs font-semibold text-[#0F766E] hover:underline"
            >
              Reset Filter
            </button>
          )}
        </div>

        {/* Breakdown Progres per Komponen POP BK & 4 Bidang Layanan */}
        {trackerExpanded && (
          <div className="mt-4 grid grid-cols-1 gap-4 border-t border-[#E2E8F0] pt-4 lg:grid-cols-2">
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
              <h2 className="text-xs font-bold uppercase tracking-wide text-[#334155]">
                Progres per Komponen POP BK
              </h2>
              <div className="mt-3 space-y-2.5">
                {trackerStats.byComponent.map((bucket) => (
                  <div key={bucket.key}>
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[#0F172A]">{bucket.label}</span>
                      <span className="font-semibold text-[#0F766E] tabular-nums">
                        {bucket.terlaksana} / {bucket.total} terlaksana ({formatPercentId(bucket.percent)})
                      </span>
                    </div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-200/70">
                      <div
                        className="h-full rounded-full bg-[#0F766E] transition-all"
                        style={{ width: `${Math.min(100, bucket.percent)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
              <h2 className="text-xs font-bold uppercase tracking-wide text-[#334155]">
                Progres per 4 Bidang Layanan
              </h2>
              <div className="mt-3 space-y-2.5">
                {trackerStats.byDomain.map((bucket) => (
                  <div key={bucket.key}>
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[#0F172A]">Bidang {bucket.label}</span>
                      <span className="font-semibold text-[#0F766E] tabular-nums">
                        {bucket.terlaksana} / {bucket.total} terlaksana ({formatPercentId(bucket.percent)})
                      </span>
                    </div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-200/70">
                      <div
                        className="h-full rounded-full bg-emerald-600 transition-all"
                        style={{ width: `${Math.min(100, bucket.percent)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </Card>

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
          <span>4.2 Daftar, Tracker Status & Generator RPL ({rplDocuments.length})</span>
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
          {rplClassesInCohort.length > 0 && (
            <Card className="p-3.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-xs font-medium text-[#64748B]">Cakupan per kelas:</span>
                <button
                  type="button"
                  onClick={() => setRplClassFilter('ALL')}
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                    rplClassFilter === 'ALL'
                      ? 'border-[#0F766E] bg-[#0F766E] text-white'
                      : 'border-[#E2E8F0] bg-white text-[#64748B] hover:bg-slate-50'
                  }`}
                >
                  Semua ({rplDocuments.length})
                </button>
                {rplClassesInCohort.map((cls) => {
                  const cnt = rplCountByClass.get(cls) ?? 0;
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
            </Card>
          )}

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
            {/* Arsip & Daftar Rencana Layanan Dikelompokkan Per Kelas */}
            <Card className="p-5 xl:order-2">
              <h2 className="text-base font-semibold text-[#0F172A]">
                Daftar & Status Progres RPL ({filteredRplDocs.length})
              </h2>
              <p className="mt-0.5 text-xs text-[#475569]">
                Klik pill status untuk mengubah tahapan (`Draft` → `Terjadwal` → `Terlaksana` → `Tertunda`). RPL terjadwal otomatis tampil di Kalender BK.
              </p>

              {rplGroupedByClass.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    icon={<FileText className="h-6 w-6" />}
                    title="Belum Ada RPL Sesuai Filter"
                    description="Susun rencana layanan pada formulir atau ubah filter Semester/Kelas/Bidang/Status."
                  />
                </div>
              ) : (
                <div className="mt-4 max-h-[820px] space-y-4 overflow-y-auto pr-1">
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
                            const effectiveStatus = getEffectiveRplStatus(doc);
                            const badgeMeta = getRplStatusBadgeMeta(effectiveStatus);
                            const popComp = getEffectivePopComponent(doc);
                            const evalNote = (doc.catatan_evaluasi ?? ev.revisionNote ?? '').trim();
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
                                      <StatusBadge tone={badgeMeta.tone}>{badgeMeta.label}</StatusBadge>
                                      <span className="text-[11px] font-semibold text-[#0F766E]">
                                        {popComp} • {doc.service_domain}
                                      </span>
                                    </div>
                                    <p className="mt-1 text-sm font-semibold text-[#0F172A]">{doc.topic}</p>
                                    <p className="text-[11px] text-[#64748B]">
                                      {doc.academic_year} ({doc.semester})
                                    </p>
                                    {doc.tanggal_rencana && (
                                      <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-[#0F766E]">
                                        <Calendar className="h-3 w-3" aria-hidden="true" />
                                        <span>
                                          Rencana: {doc.tanggal_rencana}
                                          {doc.waktu_mulai
                                            ? ` (${doc.waktu_mulai}${doc.waktu_selesai ? `–${doc.waktu_selesai}` : ''})`
                                            : ''}
                                        </span>
                                      </p>
                                    )}
                                    {doc.tanggal_realisasi && (
                                      <p className="mt-0.5 text-[11px] font-medium text-[#047857]">
                                        Realisasi: {doc.tanggal_realisasi}
                                      </p>
                                    )}
                                    {evalNote && (
                                      <p className="mt-1 rounded bg-[#FFFBEB] px-2 py-1 text-[11px] text-[#92400E]">
                                        Catatan evaluasi: {evalNote}
                                      </p>
                                    )}
                                  </button>
                                  <div className="flex flex-col gap-1">
                                    <button
                                      type="button"
                                      onClick={() => loadSavedRpl(doc)}
                                      aria-label={`Edit & Evaluasi ${doc.topic}`}
                                      title="Edit & Jadwal RPL"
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

                                {/* Status Pill Interaktif */}
                                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-100 pt-2">
                                  <div
                                    role="group"
                                    aria-label={`Ubah status ${doc.topic}`}
                                    className="inline-flex flex-wrap gap-1"
                                  >
                                    {RPL_STATUS_OPTIONS.map((opt) => {
                                      const selected = effectiveStatus === opt.value;
                                      const pillActive =
                                        opt.value === 'terlaksana'
                                          ? 'border-[#047857] bg-[#047857] text-white'
                                          : opt.value === 'terjadwal'
                                            ? 'border-[#0F766E] bg-[#0F766E] text-white'
                                            : opt.value === 'tertunda'
                                              ? 'border-[#B45309] bg-[#B45309] text-white'
                                              : 'border-[#334155] bg-[#334155] text-white';
                                      return (
                                        <button
                                          key={opt.value}
                                          type="button"
                                          onClick={() => requestTrackerStatusChange(doc, opt.value)}
                                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
                                            selected
                                              ? pillActive
                                              : 'border-[#CBD5E1] bg-white text-[#475569] hover:bg-slate-50'
                                          }`}
                                        >
                                          {opt.label}
                                        </button>
                                      );
                                    })}
                                  </div>
                                  <div className="flex gap-1">
                                    <button
                                      type="button"
                                      onClick={() => setPreviewDoc(doc)}
                                      className={`${btnSecondary} px-2 py-0.5 text-[11px]`}
                                    >
                                      Cetak
                                    </button>
                                    {onOpenEvaluation && (
                                      <button
                                        type="button"
                                        onClick={() => onOpenEvaluation(doc.id)}
                                        className={`${btnSecondary} px-2 py-0.5 text-[11px]`}
                                      >
                                        Evaluasi
                                      </button>
                                    )}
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

            {/* Editor Generator RPL Deep Learning */}
            <form onSubmit={handleSaveRpl} className="space-y-4 xl:col-span-2 xl:order-1">
              <Card className="p-5">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-[#0F172A]">
                      {editingId ? 'Edit RPL Pendekatan Deep Learning' : 'Generator RPL Deep Learning'}
                    </h2>
                    <p className="text-xs text-[#475569]">
                      Format resmi 8 Dimensi Profil Lulusan & Sintaks Deep Learning (Memahami, Mengaplikasi, Merefleksi).
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setPreviewDoc(currentRplAsModel())}
                      className={btnSecondary}
                    >
                      <Eye className="h-4 w-4" aria-hidden="true" />
                      <span>Pratinjau Cetak</span>
                    </button>
                    <button type="button" onClick={() => handleExportRplDocx()} className={btnSecondary}>
                      <FileDown className="h-4 w-4" aria-hidden="true" />
                      <span>.DOCX</span>
                    </button>
                    <button type="button" onClick={() => handleExportRplPdf()} className={btnSecondary}>
                      <Printer className="h-4 w-4" aria-hidden="true" />
                      <span>.PDF</span>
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
                        notify('info', 'Struktur RPL Deep Learning, LKPD & Asesmen terisi otomatis.');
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

                {/* IDENTITAS */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="rpl-satuan" className={labelCls}>Nama Satuan Pendidikan</label>
                    <input
                      id="rpl-satuan"
                      className={inputCls}
                      value={satuanPendidikan}
                      onChange={(e) => setSatuanPendidikan(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="rpl-jenis" className={labelCls}>Jenis Layanan</label>
                    <select
                      id="rpl-jenis"
                      className={inputCls}
                      value={jenisLayanan}
                      onChange={(e) => setJenisLayanan(e.target.value)}
                    >
                      <option value="Bimbingan Klasikal">Bimbingan Klasikal</option>
                      <option value="Bimbingan Kelompok">Bimbingan Kelompok</option>
                      <option value="Konseling Individu">Konseling Individu</option>
                      <option value="Konseling Kelompok">Konseling Kelompok</option>
                      <option value="Konseling / Layanan Responsif">Konseling / Layanan Responsif</option>
                      <option value="Layanan Konsultasi">Layanan Konsultasi</option>
                      <option value="Layanan Mediasi">Layanan Mediasi</option>
                    </select>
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
                  <div className="grid grid-cols-2 gap-2">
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
                      <label htmlFor="rpl-alokasi" className={labelCls}>Alokasi Waktu</label>
                      <input
                        id="rpl-alokasi"
                        className={inputCls}
                        value={alokasiWaktu}
                        onChange={(e) => setAlokasiWaktu(e.target.value)}
                        placeholder="2 JP x @ 45 Menit"
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="rpl-comp" className={labelCls}>Komponen Layanan (POP BK)</label>
                    <select
                      id="rpl-comp"
                      className={inputCls}
                      value={component}
                      onChange={(e) => setComponent(e.target.value as PopBkComponent)}
                    >
                      {POP_BK_COMPONENTS.map((compOpt) => (
                        <option key={compOpt} value={compOpt}>
                          {compOpt}
                        </option>
                      ))}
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
                </div>

                {/* A. IDENTIFIKASI */}
                <div className="mt-5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4 space-y-3">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-[#0F766E]">
                    A. Identifikasi
                  </h3>
                  <div>
                    <label htmlFor="rpl-topic" className={labelCls}>Topik / Materi Layanan *</label>
                    <input
                      id="rpl-topic"
                      required
                      className={inputCls}
                      value={topic}
                      onChange={(e) => setTopic(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="rpl-identifikasi" className={labelCls}>Identifikasi Layanan (Kebutuhan & Kesiapan Peserta Didik)</label>
                    <textarea
                      id="rpl-identifikasi"
                      rows={2}
                      className={inputCls}
                      value={identifikasiLayanan}
                      onChange={(e) => setIdentifikasiLayanan(e.target.value)}
                    />
                  </div>
                  <div>
                    <span className={labelCls}>Dimensi Profil Lulusan (Pilih Multi-Dimensi)</span>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {DIMENSI_PROFIL_LULUSAN.map((dim) => {
                        const checked = dimensiProfil.includes(dim);
                        return (
                          <label
                            key={dim}
                            className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition ${
                              checked
                                ? 'border-[#0F766E] bg-[#F0FDFA] font-medium text-[#0F172A]'
                                : 'border-[#E2E8F0] bg-white text-[#475569]'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setDimensiProfil((prev) =>
                                  e.target.checked ? [...prev, dim] : prev.filter((x) => x !== dim),
                                )
                              }
                            />
                            <span>{dim}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <label htmlFor="rpl-skkpd" className={labelCls}>Capaian Layanan / Aspek SKKPD</label>
                    <input
                      id="rpl-skkpd"
                      list="rpl-skkpd-list"
                      className={inputCls}
                      value={skkpdGoal}
                      onChange={(e) => setSkkpdGoal(e.target.value)}
                    />
                    <datalist id="rpl-skkpd-list">
                      {SKKPD_ASPECTS.map((asp) => (
                        <option key={asp} value={asp} />
                      ))}
                    </datalist>
                  </div>
                </div>

                {/* B. DESAIN LAYANAN */}
                <div className="mt-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4 space-y-3">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-[#0F766E]">
                    B. Desain Layanan
                  </h3>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="rpl-purpose" className={labelCls}>Tujuan Umum</label>
                      <textarea
                        id="rpl-purpose"
                        rows={2}
                        className={inputCls}
                        value={purpose}
                        onChange={(e) => setPurpose(e.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="rpl-tujuan-khusus" className={labelCls}>Tujuan Khusus</label>
                      <textarea
                        id="rpl-tujuan-khusus"
                        rows={2}
                        className={inputCls}
                        value={tujuanKhusus}
                        onChange={(e) => setTujuanKhusus(e.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="rpl-praktik" className={labelCls}>Praktik Pedagogis (Model & Media)</label>
                      <input
                        id="rpl-praktik"
                        className={inputCls}
                        value={praktikPedagogis}
                        onChange={(e) => setPraktikPedagogis(e.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="rpl-mitra" className={labelCls}>Mitra Layanan</label>
                      <input
                        id="rpl-mitra"
                        className={inputCls}
                        value={mitraLayanan}
                        onChange={(e) => setMitraLayanan(e.target.value)}
                        placeholder="Guru produktif, wali kelas, rekan sejawat"
                      />
                    </div>
                    <div>
                      <label htmlFor="rpl-ling-fisik" className={labelCls}>Lingkungan — Ruang Fisik</label>
                      <input
                        id="rpl-ling-fisik"
                        className={inputCls}
                        value={lingkunganFisik}
                        onChange={(e) => setLingkunganFisik(e.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="rpl-ling-virtual" className={labelCls}>Lingkungan — Ruang Virtual</label>
                      <input
                        id="rpl-ling-virtual"
                        className={inputCls}
                        value={lingkunganVirtual}
                        onChange={(e) => setLingkunganVirtual(e.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="rpl-ling-budaya" className={labelCls}>Lingkungan — Budaya Belajar</label>
                      <input
                        id="rpl-ling-budaya"
                        className={inputCls}
                        value={lingkunganBudaya}
                        onChange={(e) => setLingkunganBudaya(e.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="rpl-digital" className={labelCls}>Pemanfaatan Digital</label>
                      <input
                        id="rpl-digital"
                        className={inputCls}
                        value={pemanfaatanDigital}
                        onChange={(e) => setPemanfaatanDigital(e.target.value)}
                      />
                    </div>
                  </div>
                </div>

                {/* C. LANGKAH LAYANAN (SINTAKS DEEP LEARNING) */}
                <div className="mt-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4 space-y-3">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-[#0F766E]">
                    C. Langkah Layanan (Sintaks Deep Learning)
                  </h3>
                  <div>
                    <label htmlFor="rpl-aper" className={labelCls}>1. Kegiatan Awal (Berkesadaran, Bergembira)</label>
                    <textarea
                      id="rpl-aper"
                      rows={3}
                      className={inputCls}
                      value={kegiatanAwal}
                      onChange={(e) => setKegiatanAwal(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="rpl-inti-memahami" className={labelCls}>2. Inti — Tahap Memahami (Berkesadaran, Bermakna)</label>
                    <textarea
                      id="rpl-inti-memahami"
                      rows={3}
                      className={inputCls}
                      value={intiMemahami}
                      onChange={(e) => setIntiMemahami(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="rpl-inti-mengaplikasi" className={labelCls}>3. Inti — Tahap Mengaplikasi (Bermakna, Bergembira: Mengkolaborasi & Mengkomunikasikan)</label>
                    <textarea
                      id="rpl-inti-mengaplikasi"
                      rows={3}
                      className={inputCls}
                      value={intiMengaplikasi}
                      onChange={(e) => setIntiMengaplikasi(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="rpl-inti-merefleksi" className={labelCls}>4. Inti — Tahap Merefleksi (Berkesadaran, Bermakna: Pemodelan & Latihan)</label>
                    <textarea
                      id="rpl-inti-merefleksi"
                      rows={3}
                      className={inputCls}
                      value={intiMerefleksi}
                      onChange={(e) => setIntiMerefleksi(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="rpl-tutup" className={labelCls}>5. Kegiatan Penutup (Berkesadaran)</label>
                    <textarea
                      id="rpl-tutup"
                      rows={3}
                      className={inputCls}
                      value={kegiatanPenutup}
                      onChange={(e) => setKegiatanPenutup(e.target.value)}
                    />
                  </div>
                </div>

                {/* D. ASESMEN & TINDAK LANJUT */}
                <div className="mt-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4 space-y-3">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-[#0F766E]">
                    D. Asesmen, Jadwal & Tindak Lanjut
                  </h3>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="rpl-ev-p" className={labelCls}>Asesmen Proses</label>
                      <textarea
                        id="rpl-ev-p"
                        rows={2}
                        className={inputCls}
                        value={evaluation.proses}
                        onChange={(e) => setEvaluation({ ...evaluation, proses: e.target.value })}
                      />
                    </div>
                    <div>
                      <label htmlFor="rpl-ev-h" className={labelCls}>Asesmen Hasil</label>
                      <textarea
                        id="rpl-ev-h"
                        rows={2}
                        className={inputCls}
                        value={evaluation.hasil}
                        onChange={(e) => setEvaluation({ ...evaluation, hasil: e.target.value })}
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label htmlFor="rpl-lkpd" className={labelCls}>Draf LKPD (Lampiran)</label>
                      <textarea
                        id="rpl-lkpd"
                        rows={3}
                        className={inputCls}
                        value={lkpdText}
                        onChange={(e) => setLkpdText(e.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="rpl-status" className={labelCls}>Status Pelaksanaan</label>
                      <select
                        id="rpl-status"
                        className={inputCls}
                        value={trackerStatus}
                        onChange={(e) => {
                          const next = e.target.value as RplTrackerStatus;
                          setTrackerStatus(next);
                          if (next === 'terjadwal' && !planDate) setPlanDate(todayIsoDate());
                          if (next === 'terlaksana' && !realizationDate) {
                            setRealizationDate(todayIsoDate());
                          }
                        }}
                      >
                        {RPL_STATUS_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="rpl-plan-date" className={labelCls}>
                        Tanggal Rencana (Sinkron Kalender)
                      </label>
                      <input
                        id="rpl-plan-date"
                        type="date"
                        className={inputCls}
                        value={planDate}
                        onChange={(e) => {
                          setPlanDate(e.target.value);
                          if (e.target.value && trackerStatus === 'draft') {
                            setTrackerStatus('terjadwal');
                          }
                        }}
                      />
                    </div>
                    <div>
                      <label htmlFor="rpl-start-time" className={labelCls}>Jam Mulai (Opsional)</label>
                      <input
                        id="rpl-start-time"
                        type="time"
                        className={inputCls}
                        value={startTime}
                        onChange={(e) => setStartTime(e.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="rpl-end-time" className={labelCls}>Jam Selesai (Opsional)</label>
                      <input
                        id="rpl-end-time"
                        type="time"
                        className={inputCls}
                        value={endTime}
                        onChange={(e) => setEndTime(e.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="rpl-realize-date" className={labelCls}>
                        Tanggal Pelaksanaan / Realisasi
                      </label>
                      <input
                        id="rpl-realize-date"
                        type="date"
                        className={inputCls}
                        value={realizationDate}
                        onChange={(e) => setRealizationDate(e.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="rpl-rev" className={labelCls}>Catatan Tindak Lanjut</label>
                      <input
                        id="rpl-rev"
                        className={inputCls}
                        placeholder="Misal: Siswa aktif, 2 siswa lanjut konseling individu"
                        value={evaluationNote}
                        onChange={(e) => setEvaluationNote(e.target.value)}
                      />
                    </div>
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={syncingJournal || savingRpl}
                      onClick={() => void handleMarkRealizedAndSyncJournal()}
                      className="inline-flex items-center gap-2 rounded-lg border border-[#A7F3D0] bg-[#ECFDF5] px-3.5 py-2 text-sm font-semibold text-[#047857] transition hover:bg-emerald-100 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {syncingJournal ? 'Mencatat...' : 'Tandai Terlaksana & Catat ke Jurnal BK'}
                      </span>
                    </button>
                    {editingId && onOpenEvaluation && (
                      <button
                        type="button"
                        onClick={() => onOpenEvaluation(editingId)}
                        className={btnSecondary}
                      >
                        <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
                        <span>Evaluasi Layanan Ini</span>
                      </button>
                    )}
                    {onOpenJournals && (
                      <button type="button" onClick={onOpenJournals} className={btnSecondary}>
                        <span>Lihat Jurnal BK</span>
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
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
                      <span>{savingRpl ? 'Menyimpan...' : 'Simpan RPL'}</span>
                    </button>
                  </div>
                </div>
              </Card>
            </form>
          </div>
        </div>
      )}

      <RplPrintPreviewModal
        open={Boolean(previewDoc)}
        rpl={previewDoc}
        settings={settings}
        onClose={() => setPreviewDoc(null)}
        onExportPdf={() => {
          if (previewDoc) void handleExportRplPdf(previewDoc);
        }}
      />

      <RplTrackerDialogs
        scheduleDialogDoc={scheduleDialogDoc}
        realizeDialogDoc={realizeDialogDoc}
        deleteTargetDoc={deleteTargetDoc}
        onCloseSchedule={() => setScheduleDialogDoc(null)}
        onCloseRealize={() => setRealizeDialogDoc(null)}
        onCloseDelete={() => setDeleteTargetDoc(null)}
        onApplyTrackerUpdate={applyTrackerUpdate}
        onConfirmDelete={async (doc) => {
          const id = doc.id;
          await deleteRplDocument(db, id);
          if (editingId === id) setEditingId(undefined);
          setDeleteTargetDoc(null);
          await onReload();
          notify('info', 'Dokumen RPL telah dihapus.');
        }}
      />
    </div>
  );
}

function PlusIcon() {
  return <FilePlus2 className="h-3 w-3" aria-hidden="true" />;
}
