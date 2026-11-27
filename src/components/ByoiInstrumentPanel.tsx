import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Info,
  Plus,
  QrCode,
  Save,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  AUM_PTSDL_DEFAULT_OPEN_QUESTIONS,
  AUM_PTSDL_DOMAINS,
  BYOI_COPYRIGHT_NOTICE,
  DCM_DEFAULT_DOMAINS,
  type ByoiInstrumentType,
} from '../data/bkInstruments';
import type { SqlExecutor } from '../db/client';
import {
  activateCustomInstrument,
  deleteCustomInstrument,
  saveCustomInstrumentWithItems,
  saveOtherAssessment,
} from '../db/queries';
import {
  buildManualRecapDetail,
  scoreAumPtsdlAssessment,
  scoreDcmAssessment,
  scoreRiasecAssessment,
  scoreVakAssessment,
} from '../lib/bkLogic';
import { buildCustomInstrumentTemplateXlsxBytes, parseCustomInstrumentSpreadsheet } from '../lib/excel';
import { pickAndReadBinaryFile, saveBinaryFile } from '../lib/files';
import type {
  CustomInstrumentItemRow,
  CustomInstrumentRow,
  OtherAssessment,
  Student,
} from '../types/models';
import { Card, StatusBadge, btnDanger, btnPrimary, btnSecondary, inputCls, labelCls } from './ui';

type SubMode = 'bank' | 'ljd' | 'recap';

const TYPE_META: Record<
  ByoiInstrumentType,
  {
    title: string;
    subtitle: string;
    defaultScale: string;
    scaleOptions: { value: string; label: string }[];
    domainChoices: { code: string; label: string }[];
  }
> = {
  VAK: {
    title: 'Gaya Belajar (VAK)',
    subtitle: 'Visual, Auditori, Kinestetik — Bank Soal Sekolah, LJD A/B/C atau 0-2, QR E2EE, dan Rekap Manual.',
    defaultScale: 'ABC',
    scaleOptions: [
      { value: 'ABC', label: 'Pilihan Tunggal A / B / C (Visual / Auditori / Kinestetik)' },
      { value: 'LIKERT_3', label: 'Skala 0 – 2 per Butir Pernyataan (V / A / K)' },
    ],
    domainChoices: [
      { code: 'ABC', label: 'Pilihan Ganda A/B/C' },
      { code: 'Visual', label: 'Visual' },
      { code: 'Auditori', label: 'Auditori' },
      { code: 'Kinestetik', label: 'Kinestetik' },
    ],
  },
  RIASEC: {
    title: 'Minat Karier (RIASEC Holland)',
    subtitle: 'Realistic, Investigative, Artistic, Social, Enterprising, Conventional.',
    defaultScale: 'YN',
    scaleOptions: [
      { value: 'YN', label: 'Ya / Tidak (Skor 1 / 0)' },
      { value: 'LIKERT_5', label: 'Skala Likert 1 – 5' },
    ],
    domainChoices: [
      { code: 'R', label: 'R — Realistic' },
      { code: 'I', label: 'I — Investigative' },
      { code: 'A', label: 'A — Artistic' },
      { code: 'S', label: 'S — Social' },
      { code: 'E', label: 'E — Enterprising' },
      { code: 'C', label: 'C — Conventional' },
    ],
  },
  DCM: {
    title: 'Daftar Cek Masalah (DCM)',
    subtitle: 'Pemetaan masalah per bidang (11 Bidang / kustom) via Bank Soal atau LJD nomor cepat.',
    defaultScale: 'CHECK',
    scaleOptions: [{ value: 'CHECK', label: 'Centang Masalah (Ya / Tidak)' }],
    domainChoices: DCM_DEFAULT_DOMAINS.map((d) => ({ code: d, label: d })),
  },
  AUM_PTSDL: {
    title: 'AUM PTSDL (Alat Ungkap Masalah Belajar)',
    subtitle: 'Domain P, T, S, D, L dengan skala J / K / S / U / SL, arah skor (+/-), & 3 pertanyaan terbuka opsional.',
    defaultScale: 'AUM_5',
    scaleOptions: [{ value: 'AUM_5', label: 'Skala 5 Pilihan (J / K / S / U / SL)' }],
    domainChoices: AUM_PTSDL_DOMAINS.map((d) => ({ code: d.code, label: d.label })),
  },
};

function parseNegativeNumbers(raw: string): Set<number> {
  const out = new Set<number>();
  for (const part of raw.split(/[,;\s]+/)) {
    const n = Number(part.trim());
    if (Number.isFinite(n) && n > 0) out.add(Math.round(n));
  }
  return out;
}

export function ByoiInstrumentPanel({
  db,
  instrumentType,
  students,
  customInstruments,
  customItems,
  otherAssessments,
  onOpenQr,
  onReload,
  notify,
}: {
  db: SqlExecutor;
  instrumentType: ByoiInstrumentType;
  students: Student[];
  customInstruments: CustomInstrumentRow[];
  customItems: CustomInstrumentItemRow[];
  otherAssessments: OtherAssessment[];
  onOpenQr: (type: ByoiInstrumentType) => void;
  onReload: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const meta = TYPE_META[instrumentType];
  const typeInstruments = useMemo(
    () => customInstruments.filter((c) => c.instrument_type === instrumentType),
    [customInstruments, instrumentType],
  );
  const activeConfig = useMemo(
    () => typeInstruments.find((c) => c.is_active === 1) ?? typeInstruments[0] ?? null,
    [typeInstruments],
  );

  const [subMode, setSubMode] = useState<SubMode>('ljd');

  // Bank Editor state
  const [bankTitle, setBankTitle] = useState(`${meta.title} Sekolah`);
  const [bankScale, setBankScale] = useState(meta.defaultScale);
  const [draftItems, setDraftItems] = useState<Omit<CustomInstrumentItemRow, 'instrument_id'>[]>([]);
  const [openQuestions, setOpenQuestions] = useState<string[]>([...AUM_PTSDL_DEFAULT_OPEN_QUESTIONS]);

  // LJD Quick Generator state
  const [ljdTitle, setLjdTitle] = useState(`LJD ${meta.title}`);
  const [ljdScale, setLjdScale] = useState(meta.defaultScale);
  const [ljdVakCount, setLjdVakCount] = useState(30);
  const [ljdRiasecPerCode, setLjdRiasecPerCode] = useState(6);
  const [ljdDomainCounts, setLjdDomainCounts] = useState<Record<string, number>>(() => {
    if (instrumentType === 'AUM_PTSDL') return { P: 10, T: 15, S: 10, D: 15, L: 15 };
    if (instrumentType === 'DCM') {
      return Object.fromEntries(DCM_DEFAULT_DOMAINS.map((d) => [d, 5]));
    }
    return {};
  });
  const [ljdNegNumbersRaw, setLjdNegNumbersRaw] = useState('');
  const [includeAumOpen, setIncludeAumOpen] = useState(true);

  // Recap & Local Test state
  const [studentId, setStudentId] = useState<number>(0);
  const [recapMode, setRecapMode] = useState<'scores' | 'fill'>('scores');
  const [manualDomainScores, setManualDomainScores] = useState<Record<string, number>>({});
  const [localScaleAnswers, setLocalScaleAnswers] = useState<Record<string, string | number>>({});
  const [localCheckedIds, setLocalCheckedIds] = useState<string[]>([]);
  const [localOpenAnswers, setLocalOpenAnswers] = useState<string[]>(['', '', '']);
  const [manualNote, setManualNote] = useState('');
  const [saving, setSaving] = useState(false);

  // Sync bank editor when switching instrument type or active config
  useEffect(() => {
    setLjdTitle(`LJD ${meta.title}`);
    setLjdScale(meta.defaultScale);
    if (instrumentType === 'AUM_PTSDL') {
      setLjdDomainCounts({ P: 10, T: 15, S: 10, D: 15, L: 15 });
    } else if (instrumentType === 'DCM') {
      setLjdDomainCounts(Object.fromEntries(DCM_DEFAULT_DOMAINS.map((d) => [d, 5])));
    }
    setManualDomainScores({});
    setManualNote('');
  }, [instrumentType, meta.defaultScale, meta.title]);

  useEffect(() => {
    if (activeConfig) {
      setBankTitle(activeConfig.title);
      setBankScale(activeConfig.scale_mode || meta.defaultScale);
      const rows = customItems
        .filter((it) => it.instrument_id === activeConfig.id)
        .sort((a, b) => a.item_number - b.item_number)
        .map(({ instrument_id: _omit, ...rest }) => rest);
      setDraftItems(rows);
      try {
        const parsedOpen = JSON.parse(activeConfig.open_questions_json || '[]') as string[];
        if (parsedOpen.length > 0) setOpenQuestions(parsedOpen);
      } catch {
        // biarkan default
      }
    } else {
      setBankTitle(`${meta.title} Sekolah`);
      setBankScale(meta.defaultScale);
      setDraftItems([]);
    }
  }, [activeConfig, customItems, meta.defaultScale, meta.title]);

  const activeItemsList = useMemo(() => {
    if (!activeConfig) return [];
    return customItems
      .filter((it) => it.instrument_id === activeConfig.id)
      .sort((a, b) => a.item_number - b.item_number);
  }, [activeConfig, customItems]);

  const studentNameMap = useMemo(() => new Map(students.map((s) => [s.id, s])), [students]);
  const historyRows = useMemo(
    () => otherAssessments.filter((a) => a.assessment_type === instrumentType),
    [otherAssessments, instrumentType],
  );

  async function handleGenerateLjd(e: React.FormEvent) {
    e.preventDefault();
    const id = activeConfig?.mode === 'LJD' ? activeConfig.id : `LJD-${instrumentType}-${Date.now()}`;
    const generated: Omit<CustomInstrumentItemRow, 'instrument_id'>[] = [];
    let num = 1;

    if (instrumentType === 'VAK') {
      const count = Math.max(3, Math.min(120, ljdVakCount));
      const vStyles = ['Visual', 'Auditori', 'Kinestetik'] as const;
      for (let i = 0; i < count; i += 1) {
        const domainCode = ljdScale === 'ABC' ? 'ABC' : vStyles[i % 3];
        generated.push({
          id: `${id}-I${String(num).padStart(3, '0')}`,
          item_number: num,
          domain_code: domainCode,
          domain_label: domainCode === 'ABC' ? 'Pilihan A/B/C' : domainCode,
          statement: '',
          scoring_direction: 'positif',
          option_a_label: ljdScale === 'ABC' ? 'Visual' : '',
          option_b_label: ljdScale === 'ABC' ? 'Auditori' : '',
          option_c_label: ljdScale === 'ABC' ? 'Kinestetik' : '',
        });
        num += 1;
      }
    } else if (instrumentType === 'RIASEC') {
      const perCode = Math.max(1, Math.min(30, ljdRiasecPerCode));
      for (let r = 0; r < perCode; r += 1) {
        for (const dom of meta.domainChoices) {
          generated.push({
            id: `${id}-I${String(num).padStart(3, '0')}`,
            item_number: num,
            domain_code: dom.code,
            domain_label: dom.label,
            statement: '',
            scoring_direction: 'positif',
            option_a_label: '',
            option_b_label: '',
            option_c_label: '',
          });
          num += 1;
        }
      }
    } else if (instrumentType === 'DCM') {
      for (const dom of DCM_DEFAULT_DOMAINS) {
        const cnt = Math.max(0, Math.min(40, Number(ljdDomainCounts[dom] ?? 0)));
        for (let i = 0; i < cnt; i += 1) {
          generated.push({
            id: `${id}-I${String(num).padStart(3, '0')}`,
            item_number: num,
            domain_code: dom,
            domain_label: dom,
            statement: '',
            scoring_direction: 'positif',
            option_a_label: '',
            option_b_label: '',
            option_c_label: '',
          });
          num += 1;
        }
      }
    } else {
      const negSet = parseNegativeNumbers(ljdNegNumbersRaw);
      for (const dom of AUM_PTSDL_DOMAINS) {
        const cnt = Math.max(0, Math.min(80, Number(ljdDomainCounts[dom.code] ?? 0)));
        for (let i = 0; i < cnt; i += 1) {
          generated.push({
            id: `${id}-I${String(num).padStart(3, '0')}`,
            item_number: num,
            domain_code: dom.code,
            domain_label: dom.label,
            statement: '',
            scoring_direction: negSet.has(num) ? 'negatif' : 'positif',
            option_a_label: '',
            option_b_label: '',
            option_c_label: '',
          });
          num += 1;
        }
      }
    }

    if (generated.length === 0) {
      notify('error', 'Jumlah butir LJD minimal 1 nomor.');
      return;
    }

    setSaving(true);
    try {
      await saveCustomInstrumentWithItems(
        db,
        {
          id,
          instrument_type: instrumentType,
          title: ljdTitle.trim() || `LJD ${meta.title}`,
          mode: 'LJD',
          scale_mode: ljdScale,
          open_questions: instrumentType === 'AUM_PTSDL' && includeAumOpen ? openQuestions : [],
        },
        generated,
      );
      await onReload();
      notify('success', `LJD ${instrumentType} (${generated.length} nomor) disimpan dan siap disebar via QR Wi-Fi.`);
    } finally {
      setSaving(false);
    }
  }

  function handleAddBankRow() {
    const num = draftItems.length > 0 ? draftItems[draftItems.length - 1].item_number + 1 : 1;
    const defaultDom = meta.domainChoices[0];
    setDraftItems((prev) => [
      ...prev,
      {
        id: `ITEM-${instrumentType}-${Date.now()}-${num}`,
        item_number: num,
        domain_code: bankScale === 'ABC' && instrumentType === 'VAK' ? 'ABC' : defaultDom.code,
        domain_label: bankScale === 'ABC' && instrumentType === 'VAK' ? 'Pilihan A/B/C' : defaultDom.label,
        statement: '',
        scoring_direction: 'positif',
        option_a_label: '',
        option_b_label: '',
        option_c_label: '',
      },
    ]);
  }

  async function handleSaveBank() {
    if (draftItems.length === 0) {
      notify('error', 'Tambahkan minimal 1 butir terlebih dahulu.');
      return;
    }
    const id = activeConfig?.mode === 'FULL' ? activeConfig.id : `BANK-${instrumentType}-${Date.now()}`;
    const hasStatements = draftItems.some((d) => d.statement.trim().length > 0);
    const normalized = draftItems.map((d, idx) => ({
      ...d,
      id: `${id}-I${String(idx + 1).padStart(3, '0')}`,
      item_number: idx + 1,
    }));

    setSaving(true);
    try {
      await saveCustomInstrumentWithItems(
        db,
        {
          id,
          instrument_type: instrumentType,
          title: bankTitle.trim() || `${meta.title} Sekolah`,
          mode: hasStatements ? 'FULL' : 'LJD',
          scale_mode: bankScale,
          open_questions: instrumentType === 'AUM_PTSDL' ? openQuestions : [],
        },
        normalized,
      );
      await onReload();
      notify('success', `Bank instrumen ${instrumentType} (${normalized.length} butir) berhasil disimpan.`);
    } finally {
      setSaving(false);
    }
  }

  async function handleDownloadTemplate() {
    const bytes = buildCustomInstrumentTemplateXlsxBytes(instrumentType);
    const ok = await saveBinaryFile(`Template_${instrumentType}_SI_Guru_BK.xlsx`, bytes, {
      name: 'Excel Workbook',
      extensions: ['xlsx'],
    });
    if (ok) notify('success', `Template Excel ${instrumentType} berhasil diunduh.`);
  }

  async function handleImportExcel() {
    const picked = await pickAndReadBinaryFile({
      name: `Excel Bank ${instrumentType}`,
      extensions: ['xlsx', 'xls', 'csv'],
    });
    if (!picked) return;
    const id = `BANK-${instrumentType}-${Date.now()}`;
    const items = parseCustomInstrumentSpreadsheet(picked.data, instrumentType, id);
    if (items.length === 0) {
      notify('error', 'Tidak ada baris valid yang terbaca dari file Excel.');
      return;
    }
    const hasStatements = items.some((it) => it.statement.trim().length > 0);
    await saveCustomInstrumentWithItems(
      db,
      {
        id,
        instrument_type: instrumentType,
        title: `${meta.title} (Impor Excel)`,
        mode: hasStatements ? 'FULL' : 'LJD',
        scale_mode: bankScale,
        open_questions: instrumentType === 'AUM_PTSDL' ? openQuestions : [],
      },
      items,
    );
    await onReload();
    notify('success', `Berhasil mengimpor ${items.length} butir ${instrumentType}.`);
  }

  async function handleSaveManualRecap(e: React.FormEvent) {
    e.preventDefault();
    if (!studentId) {
      notify('error', 'Pilih siswa terlebih dahulu.');
      return;
    }
    const recap = buildManualRecapDetail(instrumentType, manualDomainScores, manualNote);
    await saveOtherAssessment(db, {
      student_id: studentId,
      assessment_type: instrumentType,
      result_summary: recap.summary,
      detail: recap.detail,
    });
    await onReload();
    setManualDomainScores({});
    setManualNote('');
    notify('success', `Rekap manual ${instrumentType} tersimpan ke Profil 360 Siswa.`);
  }

  const recapFields: { key: string; label: string }[] = useMemo(() => {
    if (instrumentType === 'VAK') {
      return [
        { key: 'Visual', label: 'Skor Visual (V)' },
        { key: 'Auditori', label: 'Skor Auditori (A)' },
        { key: 'Kinestetik', label: 'Skor Kinestetik (K)' },
      ];
    }
    if (instrumentType === 'RIASEC') {
      return meta.domainChoices.map((d) => ({ key: d.code, label: d.label }));
    }
    if (instrumentType === 'AUM_PTSDL') {
      return AUM_PTSDL_DOMAINS.map((d) => ({ key: d.code, label: d.label }));
    }
    return DCM_DEFAULT_DOMAINS.map((d) => ({ key: d, label: d }));
  }, [instrumentType, meta.domainChoices]);

  const localPreview = useMemo(() => {
    if (activeItemsList.length === 0) return null;
    if (instrumentType === 'VAK') return scoreVakAssessment(activeItemsList, localScaleAnswers);
    if (instrumentType === 'RIASEC') {
      const numeric: Record<string, number> = {};
      for (const [k, v] of Object.entries(localScaleAnswers)) numeric[k] = Number(v) || 0;
      return scoreRiasecAssessment(activeItemsList, numeric);
    }
    if (instrumentType === 'DCM') return scoreDcmAssessment(activeItemsList, localCheckedIds);
    return scoreAumPtsdlAssessment(
      activeItemsList,
      localScaleAnswers as Record<string, 'J' | 'K' | 'S' | 'U' | 'SL' | number>,
      localOpenAnswers,
    );
  }, [activeItemsList, instrumentType, localScaleAnswers, localCheckedIds, localOpenAnswers]);

  async function handleSaveLocalFill(e: React.FormEvent) {
    e.preventDefault();
    if (!studentId || !localPreview) {
      notify('error', 'Pilih siswa dan siapkan instrumen aktif terlebih dahulu.');
      return;
    }
    await saveOtherAssessment(db, {
      student_id: studentId,
      assessment_type: instrumentType,
      result_summary: localPreview.summary,
      detail: localPreview,
    });
    await onReload();
    setLocalScaleAnswers({});
    setLocalCheckedIds([]);
    setLocalOpenAnswers(['', '', '']);
    notify('success', `Hasil ${instrumentType} berhasil dihitung dan disimpan ke SQLCipher.`);
  }

  return (
    <div className="space-y-5">
      {/* Catatan Hak Cipta / BYOI */}
      <div className="flex items-start gap-2.5 rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-4 text-xs text-[#334155]">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
        <div>
          <p className="font-semibold text-[#0F172A]">Kebijakan Instrumen Mandiri (BYOI & Mode LJD)</p>
          <p className="mt-0.5 leading-relaxed">{BYOI_COPYRIGHT_NOTICE}</p>
        </div>
      </div>

      {/* Header Status Aktif + Tombol QR Wi-Fi */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-[#0F172A]">{meta.title}</h2>
              {activeConfig ? (
                <StatusBadge tone="teal" icon={<CheckCircle2 className="h-3.5 w-3.5" />}>
                  Aktif: {activeConfig.title} ({activeConfig.mode === 'LJD' ? 'LJD' : 'Soal Lengkap'} • {activeItemsList.length} butir)
                </StatusBadge>
              ) : (
                <StatusBadge tone="warning">Belum ada bank / LJD aktif</StatusBadge>
              )}
            </div>
            <p className="text-xs text-[#475569]">{meta.subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {typeInstruments.length > 1 && (
              <select
                aria-label={`Pilih paket ${instrumentType} tersimpan`}
                className={`${inputCls} w-auto text-xs`}
                value={activeConfig?.id ?? ''}
                onChange={async (e) => {
                  await activateCustomInstrument(db, e.target.value, instrumentType);
                  await onReload();
                }}
              >
                {typeInstruments.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title} ({c.item_count} butir)
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              disabled={!activeConfig || activeItemsList.length === 0}
              onClick={() => onOpenQr(instrumentType)}
              className={btnPrimary}
            >
              <QrCode className="h-4 w-4" aria-hidden="true" />
              <span>Sebar via QR Wi-Fi E2EE</span>
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-2 border-t border-[#E2E8F0] pt-3">
          {[
            { key: 'ljd' as SubMode, label: '1. Generator LJD Cepat (Tanpa Teks Soal)' },
            { key: 'bank' as SubMode, label: '2. Bank Soal & Kunci Sekolah (Manual / Excel)' },
            { key: 'recap' as SubMode, label: '3. Input Rekap Skor Manual & Riwayat Siswa' },
          ].map((m) => (
            <button
              key={m.key}
              type="button"
              onClick={() => setSubMode(m.key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                subMode === m.key
                  ? 'bg-[#0F766E] text-white'
                  : 'border border-[#CBD5E1] bg-white text-[#334155] hover:bg-slate-50'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </Card>

      {/* SUBMODE 1: GENERATOR LJD CEPAT */}
      {subMode === 'ljd' && (
        <Card className="p-5">
          <form onSubmit={handleGenerateLjd} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className={labelCls}>Nama Konfigurasi LJD</label>
                <input
                  className={inputCls}
                  value={ljdTitle}
                  onChange={(e) => setLjdTitle(e.target.value)}
                  required
                />
              </div>
              <div>
                <label className={labelCls}>Format Skala / Pilihan HP Siswa</label>
                <select
                  className={inputCls}
                  value={ljdScale}
                  onChange={(e) => setLjdScale(e.target.value)}
                >
                  {meta.scaleOptions.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {instrumentType === 'VAK' && (
              <div className="max-w-xs">
                <label className={labelCls}>Jumlah Nomor Butir LJD (VAK)</label>
                <input
                  type="number"
                  min={3}
                  max={120}
                  className={inputCls}
                  value={ljdVakCount}
                  onChange={(e) => setLjdVakCount(Number(e.target.value) || 30)}
                />
                <p className="mt-1 text-[11px] text-[#64748B]">
                  {ljdScale === 'ABC'
                    ? 'Siswa memilih A (Visual), B (Auditori), atau C (Kinestetik) sesuai nomor soal cetak.'
                    : 'Butir otomatis didistribusikan merata ke Visual, Auditori, dan Kinestetik (atau edit kunci di tab Bank Soal).'}
                </p>
              </div>
            )}

            {instrumentType === 'RIASEC' && (
              <div className="max-w-xs">
                <label className={labelCls}>Jumlah Butir per Kode R-I-A-S-E-C</label>
                <input
                  type="number"
                  min={1}
                  max={30}
                  className={inputCls}
                  value={ljdRiasecPerCode}
                  onChange={(e) => setLjdRiasecPerCode(Number(e.target.value) || 6)}
                />
                <p className="mt-1 text-[11px] text-[#64748B]">
                  Total butir LJD: <strong>{ljdRiasecPerCode * 6} nomor</strong> (distribusi rotasi R, I, A, S, E, C; kunci tiap nomor tetap dapat diubah di tab Bank Soal).
                </p>
              </div>
            )}

            {(instrumentType === 'DCM' || instrumentType === 'AUM_PTSDL') && (
              <div className="space-y-3">
                <p className="text-xs font-semibold text-[#0F172A]">
                  Jumlah Nomor per Bidang (Otomatis Berurutan Mulai Nomor 1):
                </p>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {(instrumentType === 'AUM_PTSDL'
                    ? AUM_PTSDL_DOMAINS.map((d) => ({ key: d.code, label: d.label }))
                    : DCM_DEFAULT_DOMAINS.map((d) => ({ key: d, label: d }))
                  ).map((d) => (
                    <div key={d.key} className="flex items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2">
                      <span className="text-xs font-medium text-[#334155]">{d.label}</span>
                      <input
                        type="number"
                        min={0}
                        max={80}
                        aria-label={`Jumlah butir ${d.label}`}
                        className={`${inputCls} w-20 text-right tabular-nums`}
                        value={ljdDomainCounts[d.key] ?? 0}
                        onChange={(e) =>
                          setLjdDomainCounts((prev) => ({
                            ...prev,
                            [d.key]: Math.max(0, Number(e.target.value) || 0),
                          }))
                        }
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {instrumentType === 'AUM_PTSDL' && (
              <div className="space-y-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
                <div>
                  <label className={labelCls}>
                    Nomor Butir Arah Negatif / Unfavourable (opsional, pisahkan koma)
                  </label>
                  <input
                    className={inputCls}
                    value={ljdNegNumbersRaw}
                    onChange={(e) => setLjdNegNumbersRaw(e.target.value)}
                    placeholder="Contoh: 2, 5, 9, 14 (kosongkan jika semua item positif)"
                  />
                  <p className="mt-1 text-[11px] text-[#64748B]">
                    Aturan skor otomatis: <code>positif</code> (J=0..SL=4), sedangkan nomor <code>negatif</code> otomatis membalik skor (J=4..SL=0).
                  </p>
                </div>
                <label className="flex items-center gap-2 text-xs font-medium text-[#0F172A]">
                  <input
                    type="checkbox"
                    checked={includeAumOpen}
                    onChange={(e) => setIncludeAumOpen(e.target.checked)}
                    className="h-4 w-4 accent-[#0F766E]"
                  />
                  <span>Sertakan 3 Pertanyaan Terbuka Opsional di akhir form siswa</span>
                </label>
              </div>
            )}

            <div className="flex justify-end">
              <button type="submit" disabled={saving} className={btnPrimary}>
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                <span>{saving ? 'Menyimpan...' : 'Buat LJD Digital & Aktifkan untuk QR'}</span>
              </button>
            </div>
          </form>
        </Card>
      )}

      {/* SUBMODE 2: BANK SOAL & EXCEL */}
      {subMode === 'bank' && (
        <Card className="space-y-4 p-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="grid flex-1 grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className={labelCls}>Nama Paket Instrumen</label>
                <input
                  className={inputCls}
                  value={bankTitle}
                  onChange={(e) => setBankTitle(e.target.value)}
                />
              </div>
              <div>
                <label className={labelCls}>Skala Jawaban</label>
                <select
                  className={inputCls}
                  value={bankScale}
                  onChange={(e) => setBankScale(e.target.value)}
                >
                  {meta.scaleOptions.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={handleDownloadTemplate} className={btnSecondary}>
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>Template Excel</span>
              </button>
              <button type="button" onClick={handleImportExcel} className={btnSecondary}>
                <Upload className="h-4 w-4" aria-hidden="true" />
                <span>Impor Excel</span>
              </button>
              {activeConfig && (
                <button
                  type="button"
                  onClick={async () => {
                    if (!window.confirm('Hapus konfigurasi bank soal/LJD aktif ini?')) return;
                    await deleteCustomInstrument(db, activeConfig.id);
                    await onReload();
                  }}
                  className={btnDanger}
                  aria-label="Hapus paket aktif"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div className="max-h-96 overflow-auto rounded-lg border border-[#E2E8F0]">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]">
                <tr>
                  <th className="px-2.5 py-2 w-12">No</th>
                  <th className="px-2.5 py-2 w-44">Bidang / Kunci</th>
                  <th className="px-2.5 py-2">Teks Pernyataan (opsional untuk LJD)</th>
                  {instrumentType === 'AUM_PTSDL' && <th className="px-2.5 py-2 w-32">Arah Skor</th>}
                  <th className="px-2.5 py-2 w-12 text-right">Hapus</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {draftItems.length === 0 ? (
                  <tr>
                    <td colSpan={instrumentType === 'AUM_PTSDL' ? 5 : 4} className="px-4 py-6 text-center text-[#64748B]">
                      Belum ada butir. Klik &ldquo;Tambah Butir&rdquo; di bawah, Impor Excel, atau pakai Generator LJD Cepat.
                    </td>
                  </tr>
                ) : (
                  draftItems.map((item, idx) => (
                    <tr key={item.id}>
                      <td className="px-2.5 py-2 font-mono text-[#64748B]">{idx + 1}</td>
                      <td className="px-2.5 py-2">
                        <select
                          className={`${inputCls} py-1 text-xs`}
                          value={item.domain_code}
                          onChange={(e) => {
                            const nextCode = e.target.value;
                            const label =
                              meta.domainChoices.find((d) => d.code === nextCode)?.label ?? nextCode;
                            setDraftItems((prev) =>
                              prev.map((r, rIdx) =>
                                rIdx === idx ? { ...r, domain_code: nextCode, domain_label: label } : r,
                              ),
                            );
                          }}
                        >
                          {meta.domainChoices.map((d) => (
                            <option key={d.code} value={d.code}>
                              {d.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2.5 py-2">
                        <input
                          className={`${inputCls} py-1 text-xs`}
                          value={item.statement}
                          placeholder="Kosongkan jika memakai Mode LJD..."
                          onChange={(e) =>
                            setDraftItems((prev) =>
                              prev.map((r, rIdx) => (rIdx === idx ? { ...r, statement: e.target.value } : r)),
                            )
                          }
                        />
                      </td>
                      {instrumentType === 'AUM_PTSDL' && (
                        <td className="px-2.5 py-2">
                          <select
                            className={`${inputCls} py-1 text-xs`}
                            value={item.scoring_direction}
                            onChange={(e) =>
                              setDraftItems((prev) =>
                                prev.map((r, rIdx) =>
                                  rIdx === idx
                                    ? { ...r, scoring_direction: e.target.value as 'positif' | 'negatif' }
                                    : r,
                                ),
                              )
                            }
                          >
                            <option value="positif">Positif (+)</option>
                            <option value="negatif">Negatif (-)</option>
                          </select>
                        </td>
                      )}
                      <td className="px-2.5 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => setDraftItems((prev) => prev.filter((_, rIdx) => rIdx !== idx))}
                          className="rounded p-1 text-[#64748B] hover:bg-red-50 hover:text-[#DC2626]"
                          aria-label={`Hapus butir ${idx + 1}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" onClick={handleAddBankRow} className={btnSecondary}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Tambah Butir ({draftItems.length})</span>
            </button>
            <button type="button" disabled={saving || draftItems.length === 0} onClick={handleSaveBank} className={btnPrimary}>
              <Save className="h-4 w-4" aria-hidden="true" />
              <span>{saving ? 'Menyimpan...' : 'Simpan Bank Instrumen'}</span>
            </button>
          </div>
        </Card>
      )}

      {/* SUBMODE 3: REKAP SKOR MANUAL, PENGISIAN LOKAL & RIWAYAT */}
      {subMode === 'recap' && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <Card className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#0F172A]">Catat Hasil Siswa</h3>
              {activeItemsList.length > 0 && (
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setRecapMode('scores')}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium ${recapMode === 'scores' ? 'bg-[#0F766E] text-white' : 'border border-[#CBD5E1] text-[#334155]'}`}
                  >
                    Rekap Skor Bidang
                  </button>
                  <button
                    type="button"
                    onClick={() => setRecapMode('fill')}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium ${recapMode === 'fill' ? 'bg-[#0F766E] text-white' : 'border border-[#CBD5E1] text-[#334155]'}`}
                  >
                    Isi Butir Aktif ({activeItemsList.length})
                  </button>
                </div>
              )}
            </div>

            {recapMode === 'scores' || activeItemsList.length === 0 ? (
              <form onSubmit={handleSaveManualRecap} className="mt-4 space-y-3">
                <div>
                  <label className={labelCls}>Siswa *</label>
                  <select
                    required
                    className={inputCls}
                    value={studentId}
                    onChange={(e) => setStudentId(Number(e.target.value))}
                  >
                    <option value={0}>-- Pilih siswa --</option>
                    {students.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.full_name} ({s.class_name})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {recapFields.map((f) => (
                    <div key={f.key}>
                      <label className={labelCls}>{f.label}</label>
                      <input
                        type="number"
                        min={0}
                        className={`${inputCls} tabular-nums`}
                        value={manualDomainScores[f.key] ?? 0}
                        onChange={(e) =>
                          setManualDomainScores((prev) => ({
                            ...prev,
                            [f.key]: Math.max(0, Number(e.target.value) || 0),
                          }))
                        }
                      />
                    </div>
                  ))}
                </div>
                <div>
                  <label className={labelCls}>Catatan Interpretasi / Tindak Lanjut</label>
                  <input
                    className={inputCls}
                    value={manualNote}
                    onChange={(e) => setManualNote(e.target.value)}
                    placeholder="Contoh: Disarankan pendampingan strategi belajar"
                  />
                </div>
                <button type="submit" disabled={!studentId} className={`${btnPrimary} w-full`}>
                  <Save className="h-4 w-4" aria-hidden="true" />
                  <span>Simpan Rekap {instrumentType}</span>
                </button>
              </form>
            ) : (
              <form onSubmit={handleSaveLocalFill} className="mt-4 space-y-3">
                <div>
                  <label className={labelCls}>Siswa *</label>
                  <select
                    required
                    className={inputCls}
                    value={studentId}
                    onChange={(e) => setStudentId(Number(e.target.value))}
                  >
                    <option value={0}>-- Pilih siswa --</option>
                    {students.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.full_name} ({s.class_name})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="max-h-72 space-y-2 overflow-y-auto rounded-lg border border-[#E2E8F0] p-3 text-xs">
                  {activeItemsList.map((it) => {
                    const labelText = it.statement || `Nomor ${it.item_number} (${it.domain_code})`;
                    if (instrumentType === 'DCM') {
                      const checked = localCheckedIds.includes(it.id);
                      return (
                        <label key={it.id} className="flex cursor-pointer items-center gap-2 rounded p-1.5 hover:bg-slate-50">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setLocalCheckedIds((p) =>
                                p.includes(it.id) ? p.filter((x) => x !== it.id) : [...p, it.id],
                              )
                            }
                            className="h-4 w-4 accent-[#0F766E]"
                          />
                          <span>{it.item_number}. {labelText}</span>
                        </label>
                      );
                    }
                    const choices =
                      instrumentType === 'AUM_PTSDL'
                        ? ['J', 'K', 'S', 'U', 'SL']
                        : instrumentType === 'VAK' && (activeConfig?.scale_mode === 'ABC' || it.domain_code === 'ABC')
                          ? ['A', 'B', 'C']
                          : [0, 1, 2];
                    return (
                      <div key={it.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#E2E8F0] p-2">
                        <span>{it.item_number}. {labelText}</span>
                        <div className="flex gap-1">
                          {choices.map((c) => (
                            <button
                              key={String(c)}
                              type="button"
                              onClick={() => setLocalScaleAnswers((p) => ({ ...p, [it.id]: c }))}
                              className={`rounded border px-2 py-0.5 font-semibold ${
                                localScaleAnswers[it.id] === c
                                  ? 'border-[#0F766E] bg-[#0F766E] text-white'
                                  : 'border-[#CBD5E1] bg-white text-[#334155]'
                              }`}
                            >
                              {c}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
                {localPreview && (
                  <div className="rounded-lg bg-[#F0FDFA] p-2.5 text-xs font-medium text-[#0F766E]">
                    Pratinjau Skor: {localPreview.summary}
                  </div>
                )}
                <button type="submit" disabled={!studentId} className={`${btnPrimary} w-full`}>
                  <Save className="h-4 w-4" aria-hidden="true" />
                  <span>Hitung & Simpan Hasil {instrumentType}</span>
                </button>
              </form>
            )}
          </Card>

          <Card className="p-5">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-[#0F172A]">
              <FileSpreadsheet className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              <span>Riwayat Hasil {instrumentType} ({historyRows.length})</span>
            </h3>
            <div className="mt-3 max-h-[420px] space-y-2 overflow-y-auto">
              {historyRows.length === 0 ? (
                <p className="py-6 text-center text-xs text-[#64748B]">
                  Belum ada data hasil {instrumentType} yang tersimpan.
                </p>
              ) : (
                historyRows.slice(0, 30).map((a) => {
                  const st = studentNameMap.get(a.student_id);
                  return (
                    <div key={a.id} className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <strong className="text-[#0F172A]">
                          {st ? `${st.full_name} (${st.class_name})` : `Siswa #${a.student_id}`}
                        </strong>
                        <span className="font-mono text-[10px] text-[#64748B]">{a.taken_at.slice(0, 10)}</span>
                      </div>
                      <p className="mt-1 font-medium text-[#0F766E]">{a.result_summary}</p>
                    </div>
                  );
                })
              )}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
