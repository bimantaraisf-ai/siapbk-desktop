import { useEffect, useMemo, useState } from 'react';
import { ClipboardCheck, FileDown, Pencil, Printer, Save, Trash2 } from 'lucide-react';
import {
  Card,
  EmptyState,
  Modal,
  StatusBadge,
  btnDanger,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from './ui';
import { PrintLetterhead } from './PrintLetterhead';
import type { SqlExecutor } from '../db/client';
import { deleteBkEvaluation, saveBkEvaluation } from '../db/queries';
import {
  SERVICE_REPORT_COMPONENTS,
  computeBkEvaluationMetrics,
  normalizeComponent4,
  normalizeDomain,
} from '../lib/bkLogic';
import { saveBinaryFile } from '../lib/files';
import type { ServiceDomain } from '../data/bkInstruments';
import type {
  BkEvaluationEntry,
  BkEvaluationSyntaxChecklist,
  RplDocument,
  SchoolSettings,
} from '../types/models';

const todayIso = () => new Date().toISOString().slice(0, 10);

const DEFAULT_SYNTAX: BkEvaluationSyntaxChecklist = {
  kegiatan_awal: true,
  inti_memahami: true,
  inti_mengaplikasi: true,
  inti_merefleksi: true,
  kegiatan_penutup: true,
};

const SYNTAX_LABELS: Array<{ key: keyof BkEvaluationSyntaxChecklist; label: string }> = [
  { key: 'kegiatan_awal', label: 'A. Awal (Berkesadaran & Bergembira)' },
  { key: 'inti_memahami', label: 'B1. Inti Memahami (Berkesadaran & Bermakna)' },
  { key: 'inti_mengaplikasi', label: 'B2. Inti Mengaplikasi (Kolaborasi & Komunikasi)' },
  { key: 'inti_merefleksi', label: 'B3. Inti Merefleksi (Pemodelan & Latihan)' },
  { key: 'kegiatan_penutup', label: 'C. Penutup (Berkesadaran & Komitmen)' },
];

export function BkEvaluationPanel({
  db,
  settings,
  evaluations,
  rplDocuments,
  prefillRplId,
  onClearPrefillRplId,
  onReload,
  notify,
}: {
  db: SqlExecutor;
  settings: SchoolSettings;
  evaluations: BkEvaluationEntry[];
  rplDocuments: RplDocument[];
  prefillRplId?: number | null;
  onClearPrefillRplId?: () => void;
  onReload: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [editingId, setEditingId] = useState<number | undefined>(undefined);
  const [rplId, setRplId] = useState<number | null>(null);
  const [judulProgram, setJudulProgram] = useState('');
  const [periode, setPeriode] = useState(() => new Date().toISOString().slice(0, 7));
  const [tanggalEvaluasi, setTanggalEvaluasi] = useState(todayIso());
  const [bidang, setBidang] = useState<ServiceDomain>('Pribadi');
  const [komponen, setKomponen] = useState<string>('Layanan Dasar');
  const [sasaran, setSasaran] = useState('');
  const [sintaks, setSintaks] = useState<BkEvaluationSyntaxChecklist>(DEFAULT_SYNTAX);
  const [waktuScore, setWaktuScore] = useState(4);
  const [mediaScore, setMediaScore] = useState(4);
  const [antusiasScore, setAntusiasScore] = useState(4);
  const [prosesCatatan, setProsesCatatan] = useState('');
  const [understandingPct, setUnderstandingPct] = useState(85);
  const [comfortablePct, setComfortablePct] = useState(85);
  const [actionPct, setActionPct] = useState(80);
  const [hasilCatatan, setHasilCatatan] = useState('');
  const [analisisHasil, setAnalisisHasil] = useState('');
  const [rekomendasi, setRekomendasi] = useState('');
  const [printOpen, setPrintOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  function applyLinkedRpl(selectedId: number | null) {
    setRplId(selectedId);
    if (!selectedId) return;
    const rpl = rplDocuments.find((d) => d.id === selectedId);
    if (!rpl) return;
    setJudulProgram(rpl.topic);
    setBidang(normalizeDomain(rpl.service_domain));
    setKomponen(normalizeComponent4((rpl.komponen_pop ?? '').trim() || rpl.service_component));
    setSasaran(rpl.target_class);
    setPeriode(`${rpl.semester} ${rpl.academic_year}`);
    setTanggalEvaluasi(
      (rpl.tanggal_realisasi ?? '').trim() || (rpl.tanggal_pelaksanaan ?? '').trim() || todayIso(),
    );
  }

  useEffect(() => {
    if (prefillRplId) {
      setEditingId(undefined);
      applyLinkedRpl(prefillRplId);
      onClearPrefillRplId?.();
    }
  }, [prefillRplId]);

  const liveMetrics = useMemo(
    () =>
      computeBkEvaluationMetrics({
        sintaksJson: JSON.stringify(sintaks),
        waktu: waktuScore,
        media: mediaScore,
        antusiasme: antusiasScore,
        understanding: understandingPct,
        comfortable: comfortablePct,
        action: actionPct,
      }),
    [sintaks, waktuScore, mediaScore, antusiasScore, understandingPct, comfortablePct, actionPct],
  );

  function loadEvaluation(ev: BkEvaluationEntry) {
    setEditingId(ev.id);
    setRplId(ev.rpl_id);
    setJudulProgram(ev.judul_program);
    setPeriode(ev.periode);
    setTanggalEvaluasi(ev.tanggal_evaluasi);
    setBidang(normalizeDomain(ev.bidang_layanan));
    setKomponen(normalizeComponent4(ev.komponen_layanan));
    setSasaran(ev.sasaran);
    try {
      setSintaks({ ...DEFAULT_SYNTAX, ...(JSON.parse(ev.proses_sintaks_json || '{}') as Partial<BkEvaluationSyntaxChecklist>) });
    } catch {
      setSintaks(DEFAULT_SYNTAX);
    }
    setWaktuScore(ev.proses_kesesuaian_waktu);
    setMediaScore(ev.proses_kesesuaian_media);
    setAntusiasScore(ev.proses_antusiasme_siswa);
    setProsesCatatan(ev.proses_catatan);
    setUnderstandingPct(ev.hasil_understanding_pct);
    setComfortablePct(ev.hasil_comfortable_pct);
    setActionPct(ev.hasil_action_pct);
    setHasilCatatan(ev.hasil_catatan);
    setAnalisisHasil(ev.analisis_hasil);
    setRekomendasi(ev.rekomendasi_tindak_lanjut);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!judulProgram.trim()) {
      notify('error', 'Judul program/layanan wajib diisi.');
      return;
    }
    setSaving(true);
    try {
      const saved = await saveBkEvaluation(db, {
        id: editingId,
        rpl_id: rplId,
        judul_program: judulProgram,
        periode,
        tanggal_evaluasi: tanggalEvaluasi,
        bidang_layanan: bidang,
        komponen_layanan: komponen,
        sasaran,
        proses_sintaks_json: JSON.stringify(sintaks),
        proses_kesesuaian_waktu: waktuScore,
        proses_kesesuaian_media: mediaScore,
        proses_antusiasme_siswa: antusiasScore,
        proses_catatan: prosesCatatan,
        hasil_understanding_pct: understandingPct,
        hasil_comfortable_pct: comfortablePct,
        hasil_action_pct: actionPct,
        hasil_catatan: hasilCatatan,
        analisis_hasil: analisisHasil,
        rekomendasi_tindak_lanjut: rekomendasi,
      });
      setEditingId(saved.id);
      await onReload();
      notify('success', 'Evaluasi Pelaksanaan BK berhasil disimpan.');
    } finally {
      setSaving(false);
    }
  }

  async function handleExport(format: 'docx' | 'pdf') {
    const { buildEvaluationDocxBytes, buildEvaluationPdfBytes } = await import('../lib/exporters');
    const periodLabel = periode || todayIso().slice(0, 7);
    if (format === 'docx') {
      const bytes = await buildEvaluationDocxBytes(evaluations, periodLabel, settings);
      const saved = await saveBinaryFile(`Evaluasi_Pelaksanaan_BK_${todayIso()}.docx`, bytes, {
        name: 'Microsoft Word Document',
        extensions: ['docx'],
      });
      if (saved) notify('success', 'Laporan Evaluasi BK (.docx) berhasil diekspor.');
    } else {
      const bytes = buildEvaluationPdfBytes(evaluations, periodLabel, settings);
      const saved = await saveBinaryFile(`Evaluasi_Pelaksanaan_BK_${todayIso()}.pdf`, bytes, {
        name: 'Dokumen PDF',
        extensions: ['pdf'],
      });
      if (saved) notify('success', 'Laporan Evaluasi BK (.pdf) berhasil diekspor.');
    }
  }

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
      <form onSubmit={handleSave} className="space-y-4 xl:col-span-2">
        <Card className="p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[#0F172A]">
                {editingId ? 'Edit Evaluasi Pelaksanaan BK' : 'Evaluasi Proses & Hasil Pelaksanaan BK'}
              </h2>
              <p className="text-xs text-[#475569]">
                Tautkan ke RPL Deep Learning atau catat evaluasi periodik mandiri (Understanding, Comfortable, Action).
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setPrintOpen(true)} className={btnSecondary}>
                <Printer className="h-4 w-4" aria-hidden="true" />
                <span>Pratinjau Cetak</span>
              </button>
              <button type="button" onClick={() => void handleExport('docx')} className={btnSecondary}>
                <FileDown className="h-4 w-4" aria-hidden="true" />
                <span>.DOCX</span>
              </button>
              <button type="button" onClick={() => void handleExport('pdf')} className={btnSecondary}>
                <FileDown className="h-4 w-4" aria-hidden="true" />
                <span>.PDF</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label htmlFor="ev-rpl" className={labelCls}>Tautkan Dokumen RPL Deep Learning (Opsional)</label>
              <select
                id="ev-rpl"
                className={inputCls}
                value={rplId ?? ''}
                onChange={(e) => applyLinkedRpl(e.target.value ? Number(e.target.value) : null)}
              >
                <option value="">-- Evaluasi Mandiri / Tanpa Tautan RPL --</option>
                {rplDocuments.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    [{doc.status_pelaksanaan || doc.status || 'Rencana'}] {doc.topic} — {doc.target_class}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="ev-judul" className={labelCls}>Judul Program / Layanan *</label>
              <input
                id="ev-judul"
                required
                className={inputCls}
                value={judulProgram}
                onChange={(e) => setJudulProgram(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="ev-periode" className={labelCls}>Periode</label>
              <input
                id="ev-periode"
                className={inputCls}
                value={periode}
                onChange={(e) => setPeriode(e.target.value)}
                placeholder="Ganjil 2026/2027 atau 2026-12"
              />
            </div>
            <div>
              <label htmlFor="ev-tgl" className={labelCls}>Tanggal Evaluasi</label>
              <input
                id="ev-tgl"
                type="date"
                className={inputCls}
                value={tanggalEvaluasi}
                onChange={(e) => setTanggalEvaluasi(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="ev-bidang" className={labelCls}>Bidang Layanan</label>
              <select
                id="ev-bidang"
                className={inputCls}
                value={bidang}
                onChange={(e) => setBidang(e.target.value as ServiceDomain)}
              >
                <option value="Pribadi">Pribadi</option>
                <option value="Sosial">Sosial</option>
                <option value="Belajar">Belajar</option>
                <option value="Karier">Karier</option>
              </select>
            </div>
            <div>
              <label htmlFor="ev-komp" className={labelCls}>Komponen Layanan</label>
              <select
                id="ev-komp"
                className={inputCls}
                value={komponen}
                onChange={(e) => setKomponen(e.target.value)}
              >
                {SERVICE_REPORT_COMPONENTS.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="ev-sasaran" className={labelCls}>Sasaran Kelas / Kelompok</label>
              <input
                id="ev-sasaran"
                className={inputCls}
                value={sasaran}
                onChange={(e) => setSasaran(e.target.value)}
              />
            </div>
          </div>

          {/* Evaluasi Proses */}
          <div className="mt-5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#0F172A]">1. Evaluasi Proses (Sintaks Deep Learning)</h3>
              <StatusBadge tone="teal">Skor Proses: {liveMetrics.prosesPersentase}%</StatusBadge>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {SYNTAX_LABELS.map((item) => (
                <label key={item.key} className="flex items-center gap-2 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs text-[#0F172A]">
                  <input
                    type="checkbox"
                    checked={sintaks[item.key]}
                    onChange={(e) =>
                      setSintaks((prev) => ({ ...prev, [item.key]: e.target.checked }))
                    }
                  />
                  <span>{item.label}</span>
                </label>
              ))}
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="ev-waktu" className={labelCls}>Kesesuaian Waktu (1–4)</label>
                <select id="ev-waktu" className={inputCls} value={waktuScore} onChange={(e) => setWaktuScore(Number(e.target.value))}>
                  <option value={4}>4 — Sangat Sesuai</option>
                  <option value={3}>3 — Sesuai</option>
                  <option value={2}>2 — Cukup</option>
                  <option value={1}>1 — Kurang</option>
                </select>
              </div>
              <div>
                <label htmlFor="ev-media" className={labelCls}>Kesesuaian Media (1–4)</label>
                <select id="ev-media" className={inputCls} value={mediaScore} onChange={(e) => setMediaScore(Number(e.target.value))}>
                  <option value={4}>4 — Sangat Sesuai</option>
                  <option value={3}>3 — Sesuai</option>
                  <option value={2}>2 — Cukup</option>
                  <option value={1}>1 — Kurang</option>
                </select>
              </div>
              <div>
                <label htmlFor="ev-antusias" className={labelCls}>Antusiasme Siswa (1–4)</label>
                <select id="ev-antusias" className={inputCls} value={antusiasScore} onChange={(e) => setAntusiasScore(Number(e.target.value))}>
                  <option value={4}>4 — Sangat Antusias</option>
                  <option value={3}>3 — Antusias</option>
                  <option value={2}>2 — Cukup</option>
                  <option value={1}>1 — Pasif</option>
                </select>
              </div>
            </div>
            <div className="mt-3">
              <label htmlFor="ev-p-cat" className={labelCls}>Catatan Proses Pelaksanaan</label>
              <textarea
                id="ev-p-cat"
                rows={2}
                className={inputCls}
                value={prosesCatatan}
                onChange={(e) => setProsesCatatan(e.target.value)}
              />
            </div>
          </div>

          {/* Evaluasi Hasil */}
          <div className="mt-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#0F172A]">2. Evaluasi Hasil (Understanding, Comfortable, Action)</h3>
              <StatusBadge
                tone={
                  liveMetrics.hasilKetuntasanPct >= 85
                    ? 'success'
                    : liveMetrics.hasilKetuntasanPct >= 70
                      ? 'teal'
                      : 'warning'
                }
              >
                Ketuntasan: {liveMetrics.hasilKetuntasanPct}% ({liveMetrics.hasilKategori})
              </StatusBadge>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="ev-u" className={labelCls}>Pemahaman Baru / U (%)</label>
                <input
                  id="ev-u"
                  type="number"
                  min={0}
                  max={100}
                  className={inputCls}
                  value={understandingPct}
                  onChange={(e) => setUnderstandingPct(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
                />
              </div>
              <div>
                <label htmlFor="ev-c" className={labelCls}>Perasaan Positif / C (%)</label>
                <input
                  id="ev-c"
                  type="number"
                  min={0}
                  max={100}
                  className={inputCls}
                  value={comfortablePct}
                  onChange={(e) => setComfortablePct(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
                />
              </div>
              <div>
                <label htmlFor="ev-a" className={labelCls}>Rencana Tindakan / A (%)</label>
                <input
                  id="ev-a"
                  type="number"
                  min={0}
                  max={100}
                  className={inputCls}
                  value={actionPct}
                  onChange={(e) => setActionPct(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
                />
              </div>
            </div>
            <div className="mt-3">
              <label htmlFor="ev-h-cat" className={labelCls}>Catatan Evaluasi Hasil</label>
              <textarea
                id="ev-h-cat"
                rows={2}
                className={inputCls}
                value={hasilCatatan}
                onChange={(e) => setHasilCatatan(e.target.value)}
              />
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="ev-analisis" className={labelCls}>Analisis Hasil</label>
              <textarea
                id="ev-analisis"
                rows={3}
                className={inputCls}
                value={analisisHasil}
                onChange={(e) => setAnalisisHasil(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="ev-rek" className={labelCls}>Rekomendasi Tindak Lanjut Program</label>
              <textarea
                id="ev-rek"
                rows={3}
                className={inputCls}
                value={rekomendasi}
                onChange={(e) => setRekomendasi(e.target.value)}
              />
            </div>
          </div>

          <div className="mt-4 flex justify-end gap-2">
            {editingId && (
              <button
                type="button"
                onClick={() => setEditingId(undefined)}
                className={btnSecondary}
              >
                Buat Evaluasi Baru
              </button>
            )}
            <button type="submit" disabled={saving} className={btnPrimary}>
              <Save className="h-4 w-4" aria-hidden="true" />
              <span>{saving ? 'Menyimpan...' : 'Simpan Evaluasi BK'}</span>
            </button>
          </div>
        </Card>
      </form>

      <Card className="p-5">
        <h2 className="text-base font-semibold text-[#0F172A]">
          Arsip Evaluasi BK ({evaluations.length})
        </h2>
        <p className="mt-0.5 text-xs text-[#475569]">
          Klik salah satu laporan evaluasi untuk meninjau atau memperbarui tindak lanjut.
        </p>

        {evaluations.length === 0 ? (
          <div className="mt-4">
            <EmptyState
              icon={<ClipboardCheck className="h-6 w-6" />}
              title="Belum Ada Evaluasi BK"
              description="Pilih RPL terlaksana atau isi formulir evaluasi proses & hasil di samping."
            />
          </div>
        ) : (
          <ul className="mt-4 max-h-[760px] space-y-2.5 overflow-y-auto pr-1">
            {evaluations.map((ev) => (
              <li
                key={ev.id}
                className={`rounded-xl border p-3 transition ${
                  editingId === ev.id ? 'border-[#0F766E] bg-[#F0FDFA]' : 'border-[#E2E8F0] bg-white'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => loadEvaluation(ev)}
                    className="flex-1 text-left focus:outline-none"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge
                        tone={
                          ev.hasil_ketuntasan_pct >= 85
                            ? 'success'
                            : ev.hasil_ketuntasan_pct >= 70
                              ? 'teal'
                              : 'warning'
                        }
                      >
                        {ev.hasil_kategori} ({ev.hasil_ketuntasan_pct}%)
                      </StatusBadge>
                      <span className="text-[11px] font-medium text-[#64748B]">
                        {ev.tanggal_evaluasi}
                      </span>
                    </div>
                    <p className="mt-1 text-sm font-semibold text-[#0F172A]">{ev.judul_program}</p>
                    <p className="text-[11px] text-[#475569]">
                      {ev.bidang_layanan} • {ev.komponen_layanan} • {ev.sasaran || '-'}
                    </p>
                    <p className="mt-1 text-[11px] text-[#0F766E] tabular-nums">
                      Proses: {ev.proses_persentase}% | U: {ev.hasil_understanding_pct}% • C: {ev.hasil_comfortable_pct}% • A: {ev.hasil_action_pct}%
                    </p>
                  </button>
                  <div className="flex flex-col gap-1">
                    <button
                      type="button"
                      onClick={() => loadEvaluation(ev)}
                      aria-label={`Edit evaluasi ${ev.judul_program}`}
                      className={`${btnSecondary} p-1.5`}
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await deleteBkEvaluation(db, ev.id);
                        if (editingId === ev.id) setEditingId(undefined);
                        await onReload();
                        notify('info', 'Evaluasi BK dihapus.');
                      }}
                      aria-label={`Hapus evaluasi ${ev.judul_program}`}
                      className={`${btnDanger} p-1.5`}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Modal
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        title="Pratinjau Cetak — Evaluasi Pelaksanaan BK"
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
              <h1 className="text-sm font-bold uppercase underline">LAPORAN EVALUASI PROSES &amp; HASIL LAYANAN BK</h1>
              <p className="text-[11px] text-[#475569]">Periode: {periode || todayIso().slice(0, 7)}</p>
            </div>
            <table className="w-full border-collapse border border-[#334155] text-[11px]">
              <thead className="bg-[#F8FAFC]">
                <tr>
                  <th className="border border-[#334155] p-1.5 text-left">Program / Topik</th>
                  <th className="border border-[#334155] p-1.5 text-left">Bidang / Sasaran</th>
                  <th className="border border-[#334155] p-1.5 text-right">Proses</th>
                  <th className="border border-[#334155] p-1.5 text-right">Hasil</th>
                  <th className="border border-[#334155] p-1.5 text-left">Kategori &amp; Rekomendasi</th>
                </tr>
              </thead>
              <tbody>
                {evaluations.map((ev) => (
                  <tr key={ev.id}>
                    <td className="border border-[#334155] p-1.5 align-top font-medium">{ev.judul_program}</td>
                    <td className="border border-[#334155] p-1.5 align-top">{ev.bidang_layanan} ({ev.sasaran || '-'})</td>
                    <td className="border border-[#334155] p-1.5 text-right align-top tabular-nums">{ev.proses_persentase}%</td>
                    <td className="border border-[#334155] p-1.5 text-right align-top tabular-nums">{ev.hasil_ketuntasan_pct}%</td>
                    <td className="border border-[#334155] p-1.5 align-top"><strong>{ev.hasil_kategori}</strong> — {ev.rekomendasi_tindak_lanjut || ev.analisis_hasil || '-'}</td>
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
